import zlib from 'node:zlib';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import ExcelJS from 'exceljs';
import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../../app.js';
import { createInMemoryRlsStore } from '../../db/inMemoryRlsStore.js';
import { getFeatureFlags } from '../../config/featureFlags.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER_WB = makeSampleGstin('19', 'AABCS1429B', '1');
const SAMPLE_BUYER_KA = makeSampleGstin('29', 'AAACP1234C', '1');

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
  'Customer Bill To Gstid',
  'Buyer Name',
  'Credit Note No',
  'Credit Note Date'
].join(',');

const SAMPLE_CSV = [
  CSV_HEADER,
  `${SAMPLE_SELLER_WB},SAMPLE-B2B-01,2026-11-05,Shipment,85183000,SKU-1,WEST BENGAL,KARNATAKA,5000.00,0,0,18,0,0,900.00,900.00,${SAMPLE_BUYER_KA},SAMPLE Buyer & Co,,`,
  `${SAMPLE_SELLER_WB},SAMPLE-B2B-01,2026-11-10,Refund,85183000,SKU-1,WEST BENGAL,KARNATAKA,-1000.00,0,0,18,0,0,-180.00,-180.00,${SAMPLE_BUYER_KA},SAMPLE Buyer & Co,SAMPLE-CN-01,2026-11-10`,
  `${SAMPLE_SELLER_WB},SAMPLE-WARN-02,2026-11-12,Shipment,85183000,SKU-2,WEST BENGAL,WEST BENGAL,1000.00,9,9,0,91.00,91.00,0,182.00,,,`
].join('\n');

function readZipEntries(zipBuffer) {
  const entries = new Map();
  let pos = 0;
  while (pos + 30 <= zipBuffer.length && zipBuffer.readUInt32LE(pos) === 0x04034b50) {
    const method = zipBuffer.readUInt16LE(pos + 8);
    const compSize = zipBuffer.readUInt32LE(pos + 18);
    const nameLen = zipBuffer.readUInt16LE(pos + 26);
    const extraLen = zipBuffer.readUInt16LE(pos + 28);
    const name = zipBuffer.toString('utf8', pos + 30, pos + 30 + nameLen);
    const dataStart = pos + 30 + nameLen + extraLen;
    const compData = zipBuffer.subarray(dataStart, dataStart + compSize);
    const content = method === 8 ? zlib.inflateRawSync(compData) : Buffer.from(compData);
    entries.set(name, content);
    pos = dataStart + compSize;
  }
  return entries;
}

const OWNER = { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' };

describe('Stage 10e: Feature-flagged Tally XML, Zoho Books CSV & Busy Excel exports', () => {
  let offServer;
  let offBaseUrl;
  let onServer;
  let onBaseUrl;
  let businessId;
  let runId;

  beforeAll(async () => {
    // 1. Default app (FEATURE_ACCOUNTING_EXPORT off by default)
    const offApp = createApp({
      store: createInMemoryRlsStore(),
      verifyToken: async (t) => (t === 'owner' ? OWNER : null),
      rateLimit: { apiLimit: 200, writeLimit: 200 }
    });
    await new Promise((resolve) => {
      offServer = offApp.listen(0, () => {
        offBaseUrl = `http://127.0.0.1:${offServer.address().port}`;
        resolve();
      });
    });

    // 2. Enabled Stage 10e app
    const onApp = createApp({
      store: createInMemoryRlsStore(),
      featureFlags: { accountingExport: true },
      verifyToken: async (t) => (t === 'owner' ? OWNER : null),
      rateLimit: { apiLimit: 200, writeLimit: 200 }
    });
    await new Promise((resolve) => {
      onServer = onApp.listen(0, () => {
        onBaseUrl = `http://127.0.0.1:${onServer.address().port}`;
        resolve();
      });
    });

    const bizRes = await fetch(`${onBaseUrl}/api/businesses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({
        legalName: 'SAMPLE Stage 10e Company',
        gstins: [{ gstin: SAMPLE_SELLER_WB, isPrimary: true }]
      })
    });
    businessId = (await bizRes.json()).business.id;

    const upRes = await fetch(`${onBaseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({ csvText: SAMPLE_CSV, fileName: 'nov.csv', period: '2026-11' })
    });
    runId = (await upRes.json()).results[0].run.id;
  });

  afterAll(async () => {
    await Promise.all([
      new Promise((resolve) => offServer.close(resolve)),
      new Promise((resolve) => onServer.close(resolve))
    ]);
  });

  it('keeps all Stage 10 feature flags OFF by default and rejects accounting export with 403', async () => {
    const defaults = getFeatureFlags();
    expect(defaults).toEqual({
      settlementRecon: false,
      feesSummary: false,
      tcsCheck: false,
      multiGstinReports: false,
      accountingExport: false
    });

    const rulesRes = await fetch(`${offBaseUrl}/api/rules`);
    const rulesJson = await rulesRes.json();
    expect(rulesJson.featureFlags.accountingExport).toBe(false);

    const disabledRes = await fetch(`${offBaseUrl}/api/accounting-export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        format: 'tally_xml',
        batch: { ok: true, transactions: [{ dummy: true }], summaries: {} }
      })
    });
    expect(disabledRes.status).toBe(403);
    expect((await disabledRes.json()).error.code).toBe('FEATURE_DISABLED');
  });

  it('respects Stage 4 approval gate and exports Tally XML, Zoho Books CSV zip, and Busy Excel when enabled', async () => {
    // Blocked until owner marks run Reviewed because SAMPLE-WARN-02 has WARNING
    const blockedRes = await fetch(
      `${onBaseUrl}/api/businesses/${businessId}/runs/${runId}/accounting-export`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
        body: JSON.stringify({ format: 'tally_xml' })
      }
    );
    expect(blockedRes.status).toBe(409);

    await fetch(`${onBaseUrl}/api/businesses/${businessId}/runs/${runId}/review`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner' }
    });

    // 1. TallyPrime XML
    const tallyRes = await fetch(
      `${onBaseUrl}/api/businesses/${businessId}/runs/${runId}/accounting-export`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
        body: JSON.stringify({
          format: 'tally_xml',
          ledgerConfig: { salesLedger: 'Custom Amazon Sales' }
        })
      }
    );
    expect(tallyRes.status).toBe(200);
    const tallyXml = await tallyRes.text();
    expect(tallyXml).toContain('<TALLYREQUEST>Import</TALLYREQUEST>');
    expect(tallyXml).toContain('VCHTYPE="Sales"');
    expect(tallyXml).toContain('VCHTYPE="Credit Note"');
    expect(tallyXml).toContain('SAMPLE Buyer &amp; Co');
    expect(tallyXml).toContain('Custom Amazon Sales');
    expect(tallyXml).toContain('<REFERENCE>SAMPLE-B2B-01</REFERENCE>');

    // 2. Zoho Books India CSV ZIP
    const zohoRes = await fetch(
      `${onBaseUrl}/api/businesses/${businessId}/runs/${runId}/accounting-export`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
        body: JSON.stringify({ format: 'zoho_csv' })
      }
    );
    expect(zohoRes.status).toBe(200);
    const zohoEntries = readZipEntries(Buffer.from(await zohoRes.arrayBuffer()));
    const invCsv = zohoEntries.get('zoho-invoices.csv').toString('utf8');
    const cnCsv = zohoEntries.get('zoho-credit-notes.csv').toString('utf8');
    expect(invCsv).toContain('GST Treatment');
    expect(invCsv).toContain('business_registered_regular');
    expect(invCsv).toContain('consumer');
    expect(invCsv).toContain(',KA,');
    expect(invCsv).toContain(',WB,');
    expect(invCsv).toContain('IGST18');
    expect(cnCsv).toContain('SAMPLE-CN-01');
    expect(cnCsv).toContain('SAMPLE-B2B-01');

    // 3. Busy Accounting Excel
    const busyRes = await fetch(
      `${onBaseUrl}/api/businesses/${businessId}/runs/${runId}/accounting-export`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
        body: JSON.stringify({ format: 'busy_xlsx' })
      }
    );
    expect(busyRes.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await busyRes.arrayBuffer()));
    const ws = wb.getWorksheet('Busy Vouchers');
    expect(ws).toBeTruthy();
    expect(ws.rowCount).toBe(4); // Header + 3 reportable rows
    expect(ws.getRow(2).getCell(4).value).toBe('I/GST-18%');

    const auditRes = await fetch(`${onBaseUrl}/api/businesses/${businessId}/audit-log`, {
      headers: { Authorization: 'Bearer owner' }
    });
    const actions = (await auditRes.json()).entries.map((e) => e.action);
    expect(actions.filter((a) => a === 'accounting_export.created')).toHaveLength(3);
  });
});
