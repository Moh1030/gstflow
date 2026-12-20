import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import ExcelJS from 'exceljs';
import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../../app.js';
import { createInMemoryRlsStore } from '../../db/inMemoryRlsStore.js';
import { exportBatchToBuffer } from '../../services/export/index.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER_WB = makeSampleGstin('19', 'AABCS1429B', '1');
const SAMPLE_VALID_BUYER_KA = makeSampleGstin('29', 'AAACP1234C', '1');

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

// Row 1: Valid B2CS 1000 @ 18%
// Row 2: Invalid buyer GSTIN -> ERROR / NEEDS_REVIEW (800 @ 18%)
const SAMPLE_CSV = [
  CSV_HEADER,
  `${SAMPLE_SELLER_WB},SAMPLE-OK-01,2026-11-05T10:00:00+00:00,Shipment,85183000,SKU-1,WEST BENGAL,WEST BENGAL,1000.00,9.00,9.00,0.00,90.00,90.00,0.00,180.00,,,`,
  `${SAMPLE_SELLER_WB},SAMPLE-FIX-02,2026-11-06T10:00:00+00:00,Shipment,85183000,SKU-2,WEST BENGAL,KARNATAKA,800.00,0.00,0.00,18.00,0.00,0.00,144.00,144.00,29BADGSTIN1,,`
].join('\n');

const USERS = {
  'token-owner': { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' },
  'token-staff': { id: '33333333-3333-4333-8333-333333333333', email: 'staff@sample.test' },
  'token-ca': { id: '44444444-4444-4444-8444-444444444444', email: 'ca@sample.test' },
  'token-other': { id: '22222222-2222-4222-8222-222222222222', email: 'other@sample.test' }
};

describe('Stage 3: Inline edit, re-validation, revert, permissions & reconciliation', () => {
  let server;
  let baseUrl;
  let store;
  let businessId;
  let runId;
  let badTxId;

  beforeAll(async () => {
    store = createInMemoryRlsStore();
    const app = createApp({
      store,
      verifyToken: async (token) => USERS[token] || null,
      rateLimit: { apiLimit: 400, writeLimit: 200 }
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
        legalName: 'SAMPLE Stage 3 Seller',
        gstins: [{ gstin: SAMPLE_SELLER_WB, isPrimary: true }]
      })
    });
    businessId = (await bizRes.json()).business.id;

    await store.inviteMember(
      { user: USERS['token-owner'] },
      businessId,
      { email: USERS['token-staff'].email, role: 'staff', userId: USERS['token-staff'].id }
    );
    await store.inviteMember(
      { user: USERS['token-owner'] },
      businessId,
      { email: USERS['token-ca'].email, role: 'ca_readonly', userId: USERS['token-ca'].id }
    );

    const upRes = await fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ fileName: 'stage3-sample.csv', csvText: SAMPLE_CSV })
    });
    const upJson = await upRes.json();
    runId = upJson.results[0].run.id;

    const runRes = await fetch(`${baseUrl}/api/businesses/${businessId}/runs/${runId}`, {
      headers: { Authorization: 'Bearer token-owner' }
    });
    const runBundle = await runRes.json();
    const badRow = runBundle.transactions.find((t) => t.invoice_number === 'SAMPLE-FIX-02');
    badTxId = badRow.id;
  });

  afterAll(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('rejects edits to disallowed computed fields, missing reason, ca_readonly, and other tenants', async () => {
    // Disallowed field (computed tax / taxableValue)
    const badField = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/transactions/${badTxId}/edit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({
          fieldName: 'calculatedTax',
          afterValue: '0',
          reason: 'Should be blocked'
        })
      }
    );
    expect(badField.status).toBe(400);

    // Missing/short reason
    const badReason = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/transactions/${badTxId}/edit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({
          fieldName: 'buyerGstin',
          afterValue: SAMPLE_VALID_BUYER_KA,
          reason: 'ok'
        })
      }
    );
    expect(badReason.status).toBe(400);

    // ca_readonly cannot edit
    const caAttempt = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/transactions/${badTxId}/edit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-ca' },
        body: JSON.stringify({
          fieldName: 'buyerGstin',
          afterValue: SAMPLE_VALID_BUYER_KA,
          reason: 'CA attempting write'
        })
      }
    );
    expect(caAttempt.status).toBe(403);

    // Other tenant cannot edit
    const otherAttempt = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/transactions/${badTxId}/edit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-other' },
        body: JSON.stringify({
          fieldName: 'buyerGstin',
          afterValue: SAMPLE_VALID_BUYER_KA,
          reason: 'Cross tenant write'
        })
      }
    );
    expect(otherAttempt.status).toBe(403);
  });

  it('edits allowed field -> re-validates via gst-engine -> updates totals -> marks Edited in Excel -> reverts to source', async () => {
    // Staff edits invalid buyerGstin to valid KA GSTIN
    const editRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/transactions/${badTxId}/edit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-staff' },
        body: JSON.stringify({
          fieldName: 'buyerGstin',
          afterValue: SAMPLE_VALID_BUYER_KA,
          reason: 'Corrected buyer GSTIN from B2B tax invoice PDF'
        })
      }
    );
    expect(editRes.status).toBe(200);
    const editJson = await editRes.json();

    expect(editJson.before.status).toBe('ERROR');
    expect(editJson.before.category).toBe('NEEDS_REVIEW');
    expect(editJson.after.validation.status).toBe('VALID');
    expect(editJson.after.classification.gstCategory).toBe('B2B');
    expect(editJson.after.isEdited).toBe(true);

    // Reportable totals updated cleanly and reconciliation still balances: 1000 + 800 = 1800 (180000 paise)
    expect(editJson.run.reportable_taxable_paise).toBe(180000);
    expect(editJson.run.reportable_total_tax_paise).toBe(32400);
    expect(editJson.run.is_reconciled).toBe(true);
    expect(editJson.summaries.reconciliation.isReconciled).toBe(true);

    // Immutable source_row_json & computed_result_json remained untouched in DB
    const afterBundle = await (
      await fetch(`${baseUrl}/api/businesses/${businessId}/runs/${runId}`, {
        headers: { Authorization: 'Bearer token-owner' }
      })
    ).json();
    const persistedRow = afterBundle.transactions.find((t) => t.id === badTxId);
    expect(persistedRow.source_row_json.buyerGstin).toBe('29BADGSTIN1');
    expect(persistedRow.computed_result_json.validation.status).toBe('ERROR');
    expect(persistedRow.effective_status).toBe('VALID');
    expect(persistedRow.is_edited).toBe(true);

    // Excel export marks Edited row in Transactions and B2B
    const effectiveBatch = {
      ok: true,
      transactions: afterBundle.transactions.map((t) => t.effective_json),
      summaries: afterBundle.run.summaries_json
    };
    const xlsxBuf = await exportBatchToBuffer(effectiveBatch);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxBuf);
    const txSheet = wb.getWorksheet('Transactions');
    expect(txSheet.getRow(3).getCell(34).value).toBe('Edited');
    const b2bSheet = wb.getWorksheet('B2B');
    expect(b2bSheet.getRow(3).getCell(20).value).toBe('Edited');

    // Revert to source
    const revertRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/transactions/${badTxId}/revert`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({
          reason: 'Reverting to inspect raw source error'
        })
      }
    );
    expect(revertRes.status).toBe(200);
    const revertJson = await revertRes.json();
    expect(revertJson.after.validation.status).toBe('ERROR');
    expect(revertJson.after.classification.gstCategory).toBe('NEEDS_REVIEW');
    expect(revertJson.after.isEdited).toBe(false);
    expect(revertJson.run.reportable_taxable_paise).toBe(100000);
    expect(revertJson.run.is_reconciled).toBe(true);

    // Check audit_log recorded tx.edited and tx.reverted
    const auditRes = await fetch(`${baseUrl}/api/businesses/${businessId}/audit-log`, {
      headers: { Authorization: 'Bearer token-owner' }
    });
    const { entries } = await auditRes.json();
    const actions = entries.map((e) => e.action);
    expect(actions).toContain('tx.edited');
    expect(actions).toContain('tx.reverted');
  });
});
