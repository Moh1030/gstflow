import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import ExcelJS from 'exceljs';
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
  'Customer Bill To Gstid',
  'Credit Note No',
  'Credit Note Date'
].join(',');

// Row 1: ₹1,50,000 interstate unregistered -> B2CS under v2026_04 (threshold ₹2,50,000), B2CL under ₹1,00,000 rule!
// Row 2: Tax diff -> WARNING (₹2 mismatch triggers WARNING status)
const SAMPLE_STAGE4_CSV = [
  CSV_HEADER,
  `${SAMPLE_SELLER_WB},SAMPLE-B2CS-150K,2026-11-10T10:00:00+00:00,Shipment,85183000,SKU-HIGH,WEST BENGAL,KARNATAKA,150000.00,0.00,0.00,18.00,0.00,0.00,27000.00,27000.00,,,`,
  `${SAMPLE_SELLER_WB},SAMPLE-WARN-02,2026-11-12T10:00:00+00:00,Shipment,85183000,SKU-WARN,WEST BENGAL,WEST BENGAL,1000.00,9.00,9.00,0.00,91.00,91.00,0.00,182.00,,,`
].join('\n');

const USERS = {
  'token-owner': { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' },
  'token-staff': { id: '33333333-3333-4333-8333-333333333333', email: 'staff@sample.test' },
  'token-ca': { id: '44444444-4444-4444-8444-444444444444', email: 'ca@sample.test' },
  'token-admin': {
    id: '99999999-9999-4999-8999-999999999999',
    email: 'admin@gstflow.test',
    isAdmin: true
  }
};

describe('Stage 4: Approval gating, export metadata & rules versioning', () => {
  let server;
  let baseUrl;
  let store;
  let businessId;
  let runId;
  let warnTxId;
  let pinnedRulesVersion;
  let initialChecksum;

  beforeAll(async () => {
    store = createInMemoryRlsStore();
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
        legalName: 'SAMPLE Stage 4 Traders',
        gstins: [{ gstin: SAMPLE_SELLER_WB, isPrimary: true }]
      })
    });
    const bizJson = await bizRes.json();
    businessId = bizJson.business.id;

    for (const [tokenKey, role] of [
      ['token-staff', 'staff'],
      ['token-ca', 'ca_readonly']
    ]) {
      await store.inviteMember({ user: USERS['token-owner'] }, businessId, {
        email: USERS[tokenKey].email,
        role,
        userId: USERS[tokenKey].id
      });
    }

    const uploadRes = await fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({
        csvText: SAMPLE_STAGE4_CSV,
        fileName: 'sample-stage4.csv',
        period: '2026-11'
      })
    });
    const uploadJson = await uploadRes.json();
    expect(uploadRes.status).toBe(201);
    const createdRun = uploadJson.results[0].run;
    runId = createdRun.id;
    pinnedRulesVersion = createdRun.rules_version;
    expect(createdRun.counts_json.warning).toBeGreaterThan(0);

    const runDetailRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}`,
      { headers: { Authorization: 'Bearer token-owner' } }
    );
    const runDetailJson = await runDetailRes.json();
    const warnRow = runDetailJson.transactions.find(
      (t) => t.effective_json?.invoiceNumber === 'SAMPLE-WARN-02'
    );
    warnTxId = warnRow.id;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('blocks export when warnings exist and unapproved, and enforces owner-only approval', async () => {
    const blockedOwner = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/export`,
      { method: 'POST', headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(blockedOwner.status).toBe(409);
    const blockedJson = await blockedOwner.json();
    expect(blockedJson.error.code).toBe('APPROVAL_REQUIRED');

    const blockedCa = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/export`,
      { method: 'POST', headers: { Authorization: 'Bearer token-ca' } }
    );
    expect(blockedCa.status).toBe(403);
    const blockedCaJson = await blockedCa.json();
    expect(blockedCaJson.error.code).toBe('APPROVAL_REQUIRED');

    // Staff & CA cannot mark a run Reviewed
    const staffReview = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/review`,
      { method: 'POST', headers: { Authorization: 'Bearer token-staff' } }
    );
    expect(staffReview.status).toBe(403);

    const caReview = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/review`,
      { method: 'POST', headers: { Authorization: 'Bearer token-ca' } }
    );
    expect(caReview.status).toBe(403);

    // Owner marks Reviewed
    const ownerReview = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/review`,
      { method: 'POST', headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(ownerReview.status).toBe(200);
    const reviewJson = await ownerReview.json();
    expect(reviewJson.run.approval_status).toBe('reviewed');
    expect(reviewJson.run.reviewed_by).toBe(USERS['token-owner'].id);
  });

  it('exports Excel with Summary metadata block, records exports & audit rows, and allows CA download after approval', async () => {
    const res = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/export`,
      { method: 'POST', headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(res.status).toBe(200);
    initialChecksum = res.headers.get('X-Export-Checksum');
    expect(initialChecksum).toMatch(/^[a-f0-9]{64}$/);
    const exportId = res.headers.get('X-Export-Id');
    const storagePath = res.headers.get('X-Export-Storage-Path');
    expect(exportId).toBeTruthy();
    expect(storagePath).toMatch(new RegExp(`^${businessId}/2026-11/exports/${runId}-.+\\.xlsx$`));
    expect(res.headers.get('X-Rules-Version')).toBe(pinnedRulesVersion);
    expect(res.headers.get('X-Run-Id')).toBe(runId);

    const buf = Buffer.from(await res.arrayBuffer());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const summaryWs = wb.getWorksheet('Summary');
    expect(summaryWs).toBeTruthy();

    const metaMap = new Map();
    for (let r = 38; r <= 46; r += 1) {
      metaMap.set(summaryWs.getRow(r).getCell(1).value, summaryWs.getRow(r).getCell(2).value);
    }
    expect(metaMap.get('Business')).toBe('SAMPLE Stage 4 Traders');
    expect(metaMap.get('GSTIN')).toBe(SAMPLE_SELLER_WB);
    expect(metaMap.get('Period')).toBe('2026-11');
    expect(metaMap.get('Run ID')).toBe(runId);
    expect(metaMap.get('Rules Version')).toBe(pinnedRulesVersion);
    expect(metaMap.get('Exported By')).toBe('owner@sample.test');
    expect(metaMap.get('Checksum (SHA-256)')).toBe(initialChecksum);
    expect(metaMap.get('Engine Version')).toBeTruthy();
    expect(metaMap.get('Exported Timestamp')).toBeTruthy();

    // Re-download via signed URL for stored gstflow-exports object
    const signedRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/exports/${exportId}/download`,
      { headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(signedRes.status).toBe(200);
    const signedJson = await signedRes.json();
    expect(signedJson.bucket).toBe('gstflow-exports');
    expect(signedJson.storagePath).toBe(storagePath);
    expect(signedJson.signedUrl).toContain(storagePath);

    // CA download succeeds once reviewed (and signed re-download works for CA too)
    const caExport = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/export`,
      { method: 'POST', headers: { Authorization: 'Bearer token-ca' } }
    );
    expect(caExport.status).toBe(200);
    expect(caExport.headers.get('X-Export-Checksum')).toBe(initialChecksum);

    const caSigned = await fetch(
      `${baseUrl}/api/businesses/${businessId}/exports/${exportId}/download`,
      { headers: { Authorization: 'Bearer token-ca' } }
    );
    expect(caSigned.status).toBe(200);

    const exportsRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/exports`,
      { headers: { Authorization: 'Bearer token-owner' } }
    );
    const exportsJson = await exportsRes.json();
    expect(exportsRes.status).toBe(200);
    expect(exportsJson.exports.length).toBe(2);
    expect(exportsJson.exports[0].checksum).toBe(initialChecksum);
    expect(exportsJson.exports[0].storage_path).toMatch(new RegExp(`^${businessId}/2026-11/exports/`));
  });

  it('produces identical totals and checksum when re-running same input with pinned rules_version', async () => {
    const rerunRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/rerun`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({})
      }
    );
    expect(rerunRes.status).toBe(201);
    const rerunJson = await rerunRes.json();
    expect(rerunJson.run.rules_version).toBe(pinnedRulesVersion);

    // Approve rerun & export to compare deterministic checksum
    const rev = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${rerunJson.run.id}/review`,
      { method: 'POST', headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(rev.status).toBe(200);

    const exp = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${rerunJson.run.id}/export`,
      { method: 'POST', headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(exp.status).toBe(200);

    // Totals & row outcomes match identically; checksum differs only if runId changes (same run re-export gives exact same checksum)
    expect(rerunJson.run.summaries_json.reportableTotals).toEqual(
      (await (await fetch(`${baseUrl}/api/businesses/${businessId}/runs/${runId}`, {
        headers: { Authorization: 'Bearer token-owner' }
      })).json()).run.summaries_json.reportableTotals
    );

    // Re-exporting the exact same run gives bit-for-bit identical checksum
    const reExportSameRun = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/export`,
      { method: 'POST', headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(reExportSameRun.headers.get('X-Export-Checksum')).toBe(initialChecksum);
  });

  it('creates a new rules_version (platform admin only) without altering old runs, while new override applies new thresholds', async () => {
    const newRuleBody = {
      versionId: 'RULES_2026_12_B2CL_1L',
      description: 'SAMPLE B2CL threshold lowered to 1,00,000 for testing rule pinning',
      validFrom: '2026-12-01',
      allowedRates: [0, 5, 12, 18, 28],
      b2clThresholdInr: 100000,
      taxComparisonToleranceInr: 0.01,
      hsnRateTable: []
    };

    // Owner, staff, and CA are rejected with 403
    for (const token of ['token-owner', 'token-staff', 'token-ca']) {
      const deniedRes = await fetch(`${baseUrl}/api/rules/versions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(newRuleBody)
      });
      expect(deniedRes.status).toBe(403);
    }

    const newRuleRes = await fetch(`${baseUrl}/api/rules/versions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-admin' },
      body: JSON.stringify(newRuleBody)
    });
    expect(newRuleRes.status).toBe(201);

    // Old run remains pinned to original rules_version and B2CS classification for 1,50,000
    const oldRunRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}`,
      { headers: { Authorization: 'Bearer token-owner' } }
    );
    const oldRunJson = await oldRunRes.json();
    expect(oldRunJson.run.rules_version).toBe(pinnedRulesVersion);
    const oldHighRow = oldRunJson.transactions.find(
      (t) => t.effective_json?.invoiceNumber === 'SAMPLE-B2CS-150K'
    );
    expect(oldHighRow.effective_json.classification.gstCategory).toBe('B2CS');

    // Re-running with explicit new rule override classifies 1,50,000 interstate unregistered as B2CL
    const overrideRerun = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/rerun`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({ rulesVersionOverride: 'RULES_2026_12_B2CL_1L' })
      }
    );
    expect(overrideRerun.status).toBe(201);
    const overrideJson = await overrideRerun.json();
    expect(overrideJson.run.rules_version).toBe('RULES_2026_12_B2CL_1L');

    const newRunDetail = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${overrideJson.run.id}`,
      { headers: { Authorization: 'Bearer token-owner' } }
    );
    const newRunDetailJson = await newRunDetail.json();
    const newHighRow = newRunDetailJson.transactions.find(
      (t) => t.effective_json?.invoiceNumber === 'SAMPLE-B2CS-150K'
    );
    expect(newHighRow.effective_json.classification.gstCategory).toBe('B2CL');
  });

  it('re-opens approval when an edit occurs after the run was Reviewed', async () => {
    await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/transactions/${warnTxId}/edit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({
          fieldName: 'buyerGstin',
          afterValue: makeSampleGstin('29', 'AAACP1234C', '1'),
          reason: 'Added valid buyer GSTIN after review'
        })
      }
    ).then((r) => {
      expect(r.status).toBe(200);
    });

    const runAfterEdit = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}`,
      { headers: { Authorization: 'Bearer token-owner' } }
    );
    const runAfterEditJson = await runAfterEdit.json();
    expect(runAfterEditJson.run.approval_status).toBe('reopened');

    // Export is blocked again until re-reviewed
    const blockedAfterEdit = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/export`,
      { method: 'POST', headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(blockedAfterEdit.status).toBe(409);

    const auditRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/audit-log`,
      { headers: { Authorization: 'Bearer token-owner' } }
    );
    const auditJson = await auditRes.json();
    const actions = auditJson.entries.map((l) => l.action);
    expect(actions).toContain('run.reviewed');
    expect(actions).toContain('export.created');
    expect(actions).toContain('run.approval_reopened');
  });
});
