import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../../app.js';
import { createInMemoryRlsStore } from '../../db/inMemoryRlsStore.js';
import { createSupabaseFoundationStore } from '../../db/supabaseFoundationStore.js';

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
  'Buyer Name'
].join(',');

const NOV_CSV_1 = [
  CSV_HEADER,
  `${SAMPLE_SELLER_WB},SAMPLE-A4-01,2026-11-05,Shipment,85183000,SKU-1,WEST BENGAL,KARNATAKA,1000.00,0,0,18,0,0,180.00,180.00,,SAMPLE Customer`
].join('\n');

const NOV_CSV_2 = [
  CSV_HEADER,
  `${SAMPLE_SELLER_WB},SAMPLE-A4-01,2026-11-05,Shipment,85183000,SKU-1,WEST BENGAL,KARNATAKA,1000.00,0,0,18,0,0,180.00,180.00,,SAMPLE Customer`,
  `${SAMPLE_SELLER_WB},SAMPLE-A4-02,2026-11-06,Shipment,85183000,SKU-2,WEST BENGAL,WEST BENGAL,500.00,9,9,0,45.00,45.00,0,90.00,,SAMPLE Customer 2`
].join('\n');

const USERS = {
  'token-owner': { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' },
  'token-staff': { id: '33333333-3333-4333-8333-333333333333', email: 'staff@sample.test' },
  'token-ca': { id: '44444444-4444-4444-8444-444444444444', email: 'ca@sample.test' }
};

describe('Task A4: DB immutability guards, reviewed run summary lock & period locks', () => {
  let server;
  let baseUrl;
  let store;
  let businessId;
  let runId;
  let txId;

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
        legalName: 'SAMPLE A4 Immutability Biz',
        gstins: [{ gstin: SAMPLE_SELLER_WB, isPrimary: true }]
      })
    });
    businessId = (await bizRes.json()).business.id;

    await store.inviteMember({ user: USERS['token-owner'] }, businessId, {
      email: USERS['token-staff'].email,
      role: 'staff',
      userId: USERS['token-staff'].id
    });
    await store.inviteMember({ user: USERS['token-owner'] }, businessId, {
      email: USERS['token-ca'].email,
      role: 'ca_readonly',
      userId: USERS['token-ca'].id
    });

    const upRes = await fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ csvText: NOV_CSV_1, fileName: 'nov-a4.csv', period: '2026-11' })
    });
    const upJson = await upRes.json();
    runId = upJson.results[0].run.id;

    const runRes = await fetch(`${baseUrl}/api/businesses/${businessId}/runs/${runId}`, {
      headers: { Authorization: 'Bearer token-owner' }
    });
    txId = (await runRes.json()).transactions[0].id;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('blocks rules_versions updates/deletes and preserves transaction source/computed immutability', async () => {
    await expect(store.updateRulesVersion()).rejects.toMatchObject({ code: 'RULES_IMMUTABLE' });
    await expect(store.deleteRulesVersion()).rejects.toMatchObject({ code: 'RULES_IMMUTABLE' });

    const supaStore = createSupabaseFoundationStore({ getUserClient: () => null });
    await expect(supaStore.updateRulesVersion()).rejects.toMatchObject({ code: 'RULES_IMMUTABLE' });
    await expect(supaStore.deleteRulesVersion()).rejects.toMatchObject({ code: 'RULES_IMMUTABLE' });

    await expect(
      store.updateTransactionImmutableFieldsForTest({ user: USERS['token-owner'] }, businessId, txId)
    ).rejects.toMatchObject({ code: 'SOURCE_IMMUTABLE' });
  });

  it('locks reviewed run summaries until explicitly reopened via audited reopen flow', async () => {
    const revRes = await fetch(`${baseUrl}/api/businesses/${businessId}/runs/${runId}/review`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-owner' }
    });
    expect(revRes.status).toBe(200);
    expect((await revRes.json()).run.approval_status).toBe('reviewed');

    // Direct summary alteration is blocked while approval_status === 'reviewed'
    await expect(
      store.updateReviewedRunSummaryForTest({ user: USERS['token-owner'] }, businessId, runId)
    ).rejects.toMatchObject({ code: 'REVIEWED_RUN_LOCKED' });

    // Staff cannot reopen explicitly (owner-only)
    const staffReopen = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/reopen`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-staff' },
        body: JSON.stringify({ reason: 'Need to recheck HSN' })
      }
    );
    expect(staffReopen.status).toBe(403);

    // Owner explicitly reopens with reason
    const ownerReopen = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/reopen`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({ reason: 'Need to adjust HSN before filing' })
      }
    );
    expect(ownerReopen.status).toBe(200);
    expect((await ownerReopen.json()).run.approval_status).toBe('reopened');
  });

  it('closes periods (owner-only), blocks uploads/edits/reverts/reruns until audited reopen', async () => {
    // Staff & CA cannot close period
    for (const token of ['token-staff', 'token-ca']) {
      const denied = await fetch(
        `${baseUrl}/api/businesses/${businessId}/periods/2026-11/close`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ reason: 'Unauthorized close' })
        }
      );
      expect(denied.status).toBe(403);
    }

    // Owner closes 2026-11
    const closeRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/periods/2026-11/close`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({ reason: 'November GST data frozen for filing' })
      }
    );
    expect(closeRes.status).toBe(200);
    expect((await closeRes.json()).lock.status).toBe('closed');

    // Closed period rejects new uploads (409 PERIOD_LOCKED)
    const blockedUpload = await fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ csvText: NOV_CSV_2, fileName: 'nov-v2-blocked.csv', period: '2026-11' })
    });
    expect(blockedUpload.status).toBe(409);
    expect((await blockedUpload.json()).error.code).toBe('PERIOD_LOCKED');

    // Closed period rejects edits & reruns
    const blockedEdit = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/transactions/${txId}/edit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({
          fieldName: 'hsnCode',
          afterValue: '85183090',
          reason: 'Should fail on closed period'
        })
      }
    );
    expect(blockedEdit.status).toBe(409);
    expect((await blockedEdit.json()).error.code).toBe('PERIOD_LOCKED');

    const blockedRerun = await fetch(`${baseUrl}/api/businesses/${businessId}/runs/${runId}/rerun`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({})
    });
    expect(blockedRerun.status).toBe(409);
    expect((await blockedRerun.json()).error.code).toBe('PERIOD_LOCKED');

    // Reopening requires reason (min 3 chars) and owner role
    const badReopen = await fetch(
      `${baseUrl}/api/businesses/${businessId}/periods/2026-11/reopen`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({ reason: '' })
      }
    );
    expect(badReopen.status).toBe(400);

    const reopenRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/periods/2026-11/reopen`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({ reason: 'CA requested credit note correction' })
      }
    );
    expect(reopenRes.status).toBe(200);
    expect((await reopenRes.json()).lock.status).toBe('reopened');

    // Edits & uploads succeed again once reopened
    const allowedEdit = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/transactions/${txId}/edit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({
          fieldName: 'hsnCode',
          afterValue: '85183090',
          reason: 'Reopened period correction'
        })
      }
    );
    expect(allowedEdit.status).toBe(200);

    // Period close & reopen events are in audit_log
    const auditRes = await fetch(`${baseUrl}/api/businesses/${businessId}/audit-log`, {
      headers: { Authorization: 'Bearer token-owner' }
    });
    const actions = (await auditRes.json()).entries.map((e) => e.action);
    expect(actions).toContain('run.reopened');
    expect(actions).toContain('period.closed');
    expect(actions).toContain('period.reopened');
  });
});
