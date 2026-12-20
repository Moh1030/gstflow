import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../../app.js';
import { createInMemoryRlsStore } from '../../db/inMemoryRlsStore.js';
import { buildTransactionInsertRows } from '../../services/history/uploadIngestionService.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_GSTIN_WB = makeSampleGstin('19', 'AABCS1429B', '1');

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
  'Credit Note No',
  'Credit Note Date'
].join(',');

const SAMPLE_NOV_V1 = [
  CSV_HEADER,
  `${SAMPLE_GSTIN_WB},SAMPLE-NOV-001,2026-11-05T10:00:00+00:00,Shipment,85183000,SKU-1,WEST BENGAL,WEST BENGAL,1000.00,9.00,9.00,0.00,90.00,90.00,0.00,180.00,,,`,
  `${SAMPLE_GSTIN_WB},SAMPLE-NOV-002,2026-11-06T10:00:00+00:00,Shipment,61091000,SKU-2,WEST BENGAL,KARNATAKA,2000.00,0.00,0.00,12.00,0.00,0.00,240.00,240.00,,,`
].join('\n');

// Edited Nov CSV: SAMPLE-NOV-001 changed 1000 -> 1500, SAMPLE-NOV-002 removed, SAMPLE-NOV-003 added
const SAMPLE_NOV_V2_EDITED = [
  CSV_HEADER,
  `${SAMPLE_GSTIN_WB},SAMPLE-NOV-001,2026-11-05T10:00:00+00:00,Shipment,85183000,SKU-1,WEST BENGAL,WEST BENGAL,1500.00,9.00,9.00,0.00,135.00,135.00,0.00,270.00,,,`,
  `${SAMPLE_GSTIN_WB},SAMPLE-NOV-003,2026-11-08T10:00:00+00:00,Shipment,33049990,SKU-3,WEST BENGAL,DELHI,500.00,0.00,0.00,18.00,0.00,0.00,90.00,90.00,,,`
].join('\n');

// Overlapping Nov + Dec CSV
const SAMPLE_OVERLAPPING_NOV_DEC = [
  CSV_HEADER,
  `${SAMPLE_GSTIN_WB},SAMPLE-NOV-001,2026-11-05T10:00:00+00:00,Shipment,85183000,SKU-1,WEST BENGAL,WEST BENGAL,1500.00,9.00,9.00,0.00,135.00,135.00,0.00,270.00,,,`,
  `${SAMPLE_GSTIN_WB},SAMPLE-DEC-001,2026-12-02T10:00:00+00:00,Shipment,85183000,SKU-1,WEST BENGAL,WEST BENGAL,2000.00,9.00,9.00,0.00,180.00,180.00,0.00,360.00,,,`
].join('\n');

const USERS = {
  'token-owner': { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' },
  'token-ca': { id: '44444444-4444-4444-8444-444444444444', email: 'ca@sample.test' },
  'token-other': { id: '22222222-2222-4222-8222-222222222222', email: 'other@sample.test' }
};

describe('Stage 2: History, Version Superseding, Re-upload Rules, Overlapping Periods & Diff', () => {
  let server;
  let baseUrl;
  let store;
  let businessId;

  beforeAll(async () => {
    store = createInMemoryRlsStore();
    const app = createApp({
      store,
      verifyToken: async (token) => USERS[token] || null,
      rateLimit: { apiLimit: 300, writeLimit: 100 }
    });
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });

    const createRes = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-owner'
      },
      body: JSON.stringify({
        legalName: 'SAMPLE Stage 2 Seller',
        gstins: [{ gstin: SAMPLE_GSTIN_WB, isPrimary: true }]
      })
    });
    businessId = (await createRes.json()).business.id;

    await store.inviteMember(
      { user: USERS['token-owner'] },
      businessId,
      { email: USERS['token-ca'].email, role: 'ca_readonly', userId: USERS['token-ca'].id }
    );
  });

  afterAll(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  function postUpload(token, body) {
    return fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify(body)
    });
  }

  it('blocks identical file_hash re-upload, versions edited re-upload, and compares v1 vs v2', async () => {
    // 1. Upload v1
    const resV1 = await postUpload('token-owner', {
      fileName: 'sample-nov-v1.csv',
      csvText: SAMPLE_NOV_V1
    });
    expect(resV1.status).toBe(201);
    const jsonV1 = await resV1.json();
    expect(jsonV1.results).toHaveLength(1);
    expect(jsonV1.results[0].upload.version).toBe(1);
    expect(jsonV1.results[0].upload.is_current).toBe(true);
    const runV1Id = jsonV1.results[0].run.id;

    // 2. Re-upload exact same file -> blocked with 409 DUPLICATE_FILE_UPLOAD
    const dupRes = await postUpload('token-owner', {
      fileName: 'sample-nov-v1-copy.csv',
      csvText: SAMPLE_NOV_V1
    });
    expect(dupRes.status).toBe(409);
    const dupJson = await dupRes.json();
    expect(dupJson.error.code).toBe('DUPLICATE_FILE_UPLOAD');

    // 3. Upload edited Nov file -> creates v2, supersedes v1 (v1 kept read-only)
    const resV2 = await postUpload('token-owner', {
      fileName: 'sample-nov-v2.csv',
      csvText: SAMPLE_NOV_V2_EDITED
    });
    expect(resV2.status).toBe(201);
    const jsonV2 = await resV2.json();
    expect(jsonV2.results[0].upload.version).toBe(2);
    expect(jsonV2.results[0].upload.is_current).toBe(true);
    expect(jsonV2.results[0].upload.supersedes_id).toBe(jsonV1.results[0].upload.id);
    const runV2Id = jsonV2.results[0].run.id;

    // Check history (as ca_readonly) shows both v2 (Current) and v1 (Superseded)
    const histRes = await fetch(`${baseUrl}/api/businesses/${businessId}/history`, {
      headers: { Authorization: 'Bearer token-ca' }
    });
    expect(histRes.status).toBe(200);
    const { history } = await histRes.json();
    const novEntries = history.filter((h) => h.upload.period === '2026-11');
    expect(novEntries).toHaveLength(2);
    expect(novEntries[0].upload.version).toBe(2);
    expect(novEntries[0].upload.is_current).toBe(true);
    expect(novEntries[1].upload.version).toBe(1);
    expect(novEntries[1].upload.is_current).toBe(false);
    expect(novEntries[1].upload.status).toBe('superseded');

    // Old v1 run remains readable
    const v1RunRes = await fetch(`${baseUrl}/api/businesses/${businessId}/runs/${runV1Id}`, {
      headers: { Authorization: 'Bearer token-ca' }
    });
    expect(v1RunRes.status).toBe(200);
    const v1Bundle = await v1RunRes.json();
    expect(v1Bundle.transactions).toHaveLength(2);

    // Compare v1 vs v2
    const cmpRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/versions/compare?baseRunId=${runV1Id}&targetRunId=${runV2Id}`,
      { headers: { Authorization: 'Bearer token-ca' } }
    );
    expect(cmpRes.status).toBe(200);
    const { diff } = await cmpRes.json();
    expect(diff.counts).toEqual({ added: 1, removed: 1, changed: 1, unchanged: 0 });
    expect(diff.added[0].invoiceNumber).toBe('SAMPLE-NOV-003');
    expect(diff.removed[0].invoiceNumber).toBe('SAMPLE-NOV-002');
    expect(diff.changed[0].invoiceNumber).toBe('SAMPLE-NOV-001');
    // v1 taxable = 1000+2000 = 3000 (300000 paise); v2 taxable = 1500+500 = 2000 (200000 paise) -> delta = -100000 paise
    expect(diff.deltas.taxableDeltaPaise).toBe(-100000);
  });

  it('handles overlapping multi-period uploads cleanly without double-counting', async () => {
    const resOverlap = await postUpload('token-owner', {
      fileName: 'sample-nov-dec-overlap.csv',
      csvText: SAMPLE_OVERLAPPING_NOV_DEC
    });
    expect(resOverlap.status).toBe(201);
    const overlapJson = await resOverlap.json();
    expect(overlapJson.periods).toEqual(['2026-11', '2026-12']);

    // 2026-11 advances to v3; 2026-12 starts at v1
    const novRes = overlapJson.results.find((r) => r.period === '2026-11');
    const decRes = overlapJson.results.find((r) => r.period === '2026-12');
    expect(novRes.upload.version).toBe(3);
    expect(novRes.run.reportable_taxable_paise).toBe(150000);
    expect(decRes.upload.version).toBe(1);
    expect(decRes.run.reportable_taxable_paise).toBe(200000);

    // Only one active current upload per period -> zero double counting
    const histRes = await fetch(`${baseUrl}/api/businesses/${businessId}/history`, {
      headers: { Authorization: 'Bearer token-owner' }
    });
    const { history } = await histRes.json();
    const activeEntries = history.filter((h) => h.upload.is_current);
    expect(activeEntries.map((e) => `${e.upload.period}:v${e.upload.version}`)).toEqual([
      '2026-12:v1',
      '2026-11:v3'
    ]);
  });

  it('enforces role limits (ca_readonly cannot upload) and cross-tenant isolation on history/compare', async () => {
    const caUpload = await postUpload('token-ca', {
      fileName: 'ca-attempt.csv',
      csvText: SAMPLE_NOV_V1
    });
    expect(caUpload.status).toBe(403);

    const otherHist = await fetch(`${baseUrl}/api/businesses/${businessId}/history`, {
      headers: { Authorization: 'Bearer token-other' }
    });
    expect(otherHist.status).toBe(403);
  });

  it('enforces unique active invoice line constraint per business+GSTIN+period+version', async () => {
    const fakeTx = {
      rowIndex: 1,
      sourceMarketplace: 'AMAZON_IN',
      rawTransactionType: 'Shipment',
      transactionType: 'SALE',
      invoiceNumber: 'SAMPLE-DUP-CHECK',
      invoiceDate: '2026-11-10',
      hsnCode: '85183000',
      sku: 'SKU-DUP',
      gstRate: 18,
      taxableValue: 1000,
      calculatedTax: {
        taxableValue: 1000,
        igst: 0,
        cgst: 90,
        sgst: 90,
        utgst: 0,
        cess: 0,
        totalTax: 180,
        invoiceTotal: 1180
      },
      validation: { status: 'VALID', issues: [] },
      classification: { gstCategory: 'B2CS', supplyType: 'INTRASTATE', needsReview: false }
    };

    const rows = buildTransactionInsertRows([fakeTx, { ...fakeTx, rowIndex: 2 }], {
      businessId,
      gstinRegistrationId: null,
      period: '2026-10'
    });

    await expect(
      store.persistUploadAndRun(
        { user: USERS['token-owner'] },
        {
          businessId,
          gstinRegistrationId: null,
          marketplace: 'AMAZON_IN',
          period: '2026-10',
          fileName: 'dup-active.csv',
          fileHash: 'a'.repeat(64),
          fileSizeBytes: 100,
          storagePath: `${businessId}/2026-10/dup-active.csv`,
          engineVersion: 'gst-engine@0.1.0',
          rulesVersion: 'IN_GST_2025_V2',
          mappingTemplateVersion: 1,
          countsJson: {},
          reportablePaise: {
            taxable: 200000,
            igst: 0,
            cgst: 18000,
            sgst: 18000,
            utgst: 0,
            cess: 0,
            totalTax: 36000,
            invoiceTotal: 236000
          },
          isReconciled: true,
          summariesJson: {},
          transactions: rows
        }
      )
    ).rejects.toMatchObject({ code: 'DUPLICATE_ACTIVE_INVOICE_LINE' });
  });
});
