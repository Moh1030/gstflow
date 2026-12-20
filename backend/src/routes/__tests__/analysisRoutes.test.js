import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../../app.js';
import { createInMemoryRlsStore } from '../../db/inMemoryRlsStore.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER_WB = makeSampleGstin('19', 'AABCS1429B', '1');

const CSV_HEADER = [
  'Seller Gstin',
  'Invoice Number',
  'Invoice Date',
  'Transaction Type',
  'Hsn/sac',
  'Sku',
  'Ship From State',
  'Ship To State',
  'Tax Exclusive Gross',
  'Cgst Rate',
  'Sgst Rate',
  'Igst Rate',
  'Cgst Tax',
  'Sgst Tax',
  'Igst Tax',
  'Total Tax Amount',
  'Customer Bill To Gstid'
].join(',');

const NOV_CSV = [
  CSV_HEADER,
  `${SAMPLE_SELLER_WB},SAMPLE-NOV-01,2026-11-05,Shipment,85183000,SKU-ALPHA,WEST BENGAL,KARNATAKA,10000.00,0,0,18,0,0,1800.00,1800.00,`
].join('\n');

// Dec triggers: SKU-ALPHA rate change 18% -> 12%, seq gap SAMPLE-DEC-01 -> SAMPLE-DEC-04, large invoice 1,50,000, high return rate (30,000 / 1,52,000 = 19.74%)
const DEC_CSV = [
  CSV_HEADER,
  `${SAMPLE_SELLER_WB},SAMPLE-DEC-01,2026-12-01,Shipment,85183000,SKU-ALPHA,WEST BENGAL,WEST BENGAL,1000.00,6,6,0,60.00,60.00,0,120.00,`,
  `${SAMPLE_SELLER_WB},SAMPLE-DEC-02,2026-12-02,Shipment,85183000,SKU-BETA,WEST BENGAL,WEST BENGAL,1000.00,6,6,0,60.00,60.00,0,120.00,`,
  `${SAMPLE_SELLER_WB},SAMPLE-DEC-04,2026-12-04,Shipment,61091000,SKU-GAMMA,WEST BENGAL,KARNATAKA,150000.00,0,0,5,0,0,7500.00,7500.00,`,
  `${SAMPLE_SELLER_WB},SAMPLE-CN-DEC-01,2026-12-08,Refund,61091000,SKU-GAMMA,WEST BENGAL,KARNATAKA,-30000.00,0,0,5,0,0,-1500.00,-1500.00,`
].join('\n');

const USERS = {
  'token-owner': { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' },
  'token-other': { id: '22222222-2222-4222-8222-222222222222', email: 'other@sample.test' }
};

describe('Stage 6 routes: month-over-month comparison & anomaly detection', () => {
  let server;
  let baseUrl;
  let businessId;
  let novRunId;
  let decRunId;

  beforeAll(async () => {
    const store = createInMemoryRlsStore();
    const app = createApp({
      store,
      verifyToken: async (token) => USERS[token] || null,
      rateLimit: { apiLimit: 500, writeLimit: 300 }
    });
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });

    const bizRes = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({
        legalName: 'SAMPLE Stage 6 Analytics',
        gstins: [{ gstin: SAMPLE_SELLER_WB, isPrimary: true }]
      })
    });
    businessId = (await bizRes.json()).business.id;

    const upNov = await fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ csvText: NOV_CSV, fileName: 'sample-nov.csv', period: '2026-11' })
    });
    novRunId = (await upNov.json()).results[0].run.id;

    const upDec = await fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ csvText: DEC_CSV, fileName: 'sample-dec.csv', period: '2026-12' })
    });
    decRunId = (await upDec.json()).results[0].run.id;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('compares two monthly runs and returns category/state/rate breakdowns plus all 4 anomaly types', async () => {
    const res = await fetch(
      `${baseUrl}/api/businesses/${businessId}/compare-months?baseRunId=${novRunId}&targetRunId=${decRunId}`,
      { headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.comparison.previousPeriod).toBe('2026-11');
    expect(json.comparison.currentPeriod).toBe('2026-12');
    expect(json.comparison.overall.taxableValue.previous).toBe(10000);
    expect(json.comparison.overall.taxableValue.current).toBe(122000);
    expect(json.comparison.overall.taxableValue.delta).toBe(112000);
    expect(json.comparison.overall.creditNoteAmount.current).toBe(30000);

    const anomalyCodes = json.anomalies.anomalies.map((a) => a.code);
    expect(anomalyCodes).toContain('ANOMALY_RATE_CHANGE_ACROSS_PERIODS');
    expect(anomalyCodes).toContain('ANOMALY_INVOICE_SEQUENCE_GAP');
    expect(anomalyCodes).toContain('ANOMALY_LARGE_INVOICE');
    expect(anomalyCodes).toContain('ANOMALY_HIGH_RETURN_RATE');

    // Enforce tenant isolation
    const forbiddenRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/compare-months?baseRunId=${novRunId}&targetRunId=${decRunId}`,
      { headers: { Authorization: 'Bearer token-other' } }
    );
    expect(forbiddenRes.status).toBe(403);
  });

  it('auto-selects prior period for run anomaly check and honors configurable thresholds', async () => {
    const defaultAnomalies = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${decRunId}/anomalies`,
      { headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(defaultAnomalies.status).toBe(200);
    const defJson = await defaultAnomalies.json();
    expect(defJson.previousPeriod).toBe('2026-11');
    expect(defJson.anomalies.some((a) => a.code === 'ANOMALY_HIGH_RETURN_RATE')).toBe(true);

    // Override highReturnRatePercent=25 via query
    const customAnomalies = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${decRunId}/anomalies?highReturnRatePercent=25`,
      { headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(customAnomalies.status).toBe(200);
    const customJson = await customAnomalies.json();
    expect(customJson.config.highReturnRatePercent).toBe(25);
    expect(customJson.anomalies.some((a) => a.code === 'ANOMALY_HIGH_RETURN_RATE')).toBe(false);
  });
});
