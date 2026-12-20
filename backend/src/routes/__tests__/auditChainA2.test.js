import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../../app.js';
import { createInMemoryRlsStore } from '../../db/inMemoryRlsStore.js';
import { AUDIT_GENESIS_HASH } from '../../services/audit/auditChainService.js';
import { runAuditVerificationCli } from '../../scripts/verifyAuditChain.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER_WB = makeSampleGstin('19', 'AABCS1429B', '1');
const SAMPLE_SELLER_2 = makeSampleGstin('27', 'AABCS1429C', '1');

const USERS = {
  'token-owner': { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' },
  'token-outsider': { id: '22222222-2222-4222-8222-222222222222', email: 'outsider@sample.test' }
};

describe('Task A2: Tamper-evident hash-chained audit_log & nightly verification', () => {
  let server;
  let baseUrl;
  let store;
  let biz1Id;
  let biz2Id;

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

    const b1 = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({
        legalName: 'SAMPLE Audit Chain Biz 1',
        gstins: [{ gstin: SAMPLE_SELLER_WB, isPrimary: true }]
      })
    });
    biz1Id = (await b1.json()).business.id;

    // Trigger additional audit events on Biz 1
    await fetch(`${baseUrl}/api/businesses/${biz1Id}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ email: 'staff@sample.test', role: 'staff' })
    });
    await fetch(`${baseUrl}/api/businesses/${biz1Id}/retention`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ retentionDays: 90, autoDeleteEnabled: false })
    });

    // Separate second tenant chain
    const b2 = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-outsider' },
      body: JSON.stringify({
        legalName: 'SAMPLE Audit Chain Biz 2',
        gstins: [{ gstin: SAMPLE_SELLER_2, isPrimary: true }]
      })
    });
    biz2Id = (await b2.json()).business.id;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('links per-business audit rows from genesis hash and verifies cleanly via endpoint', async () => {
    const logRes = await fetch(`${baseUrl}/api/businesses/${biz1Id}/audit-log`, {
      headers: { Authorization: 'Bearer token-owner' }
    });
    expect(logRes.status).toBe(200);
    const { entries } = await logRes.json();
    expect(entries.length).toBeGreaterThanOrEqual(3);

    const chronological = [...entries].sort((a, b) => a.id - b.id);
    expect(chronological[0].prev_hash).toBe(AUDIT_GENESIS_HASH);
    expect(chronological[1].prev_hash).toBe(chronological[0].row_hash);
    expect(chronological[2].prev_hash).toBe(chronological[1].row_hash);

    const verifyRes = await fetch(`${baseUrl}/api/businesses/${biz1Id}/audit-log/verify`, {
      headers: { Authorization: 'Bearer token-owner' }
    });
    expect(verifyRes.status).toBe(200);
    const verifyJson = await verifyRes.json();
    expect(verifyJson.valid).toBe(true);
    expect(verifyJson.brokenId).toBeNull();
    expect(verifyJson.checkedCount).toBe(chronological.length);
    expect(verifyJson.tipHash).toMatch(/^[a-f0-9]{64}$/);

    // Cross-tenant verify is rejected with 403
    const outsiderRes = await fetch(`${baseUrl}/api/businesses/${biz1Id}/audit-log/verify`, {
      headers: { Authorization: 'Bearer token-outsider' }
    });
    expect(outsiderRes.status).toBe(403);

    // Nightly verification script succeeds across all businesses
    let alertCalled = false;
    const cliClean = await runAuditVerificationCli({
      store,
      env: { logLevel: 'silent' },
      onAlert: () => {
        alertCalled = true;
      }
    });
    expect(cliClean.valid).toBe(true);
    expect(cliClean.businessesChecked).toBe(2);
    expect(cliClean.brokenChains).toHaveLength(0);
    expect(alertCalled).toBe(false);
  });

  it('detects row tampering (ROW_HASH_MISMATCH) and triggers nightly alert with brokenId', async () => {
    const logRes = await fetch(`${baseUrl}/api/businesses/${biz1Id}/audit-log`, {
      headers: { Authorization: 'Bearer token-owner' }
    });
    const { entries } = await logRes.json();
    const chronological = [...entries].sort((a, b) => a.id - b.id);
    const targetRow = chronological[1];

    // Simulate unauthorized raw storage alteration
    expect(
      store._tamperAuditRowForTest(targetRow.id, {
        metadata_json: { tampered: true }
      })
    ).toBe(true);

    const verifyRes = await fetch(`${baseUrl}/api/businesses/${biz1Id}/audit-log/verify`, {
      headers: { Authorization: 'Bearer token-owner' }
    });
    expect(verifyRes.status).toBe(200);
    const verifyJson = await verifyRes.json();
    expect(verifyJson.valid).toBe(false);
    expect(verifyJson.brokenId).toBe(targetRow.id);
    expect(verifyJson.reason).toBe('ROW_HASH_MISMATCH');

    // Tenant 2's isolated chain remains valid!
    const biz2Verify = await fetch(`${baseUrl}/api/businesses/${biz2Id}/audit-log/verify`, {
      headers: { Authorization: 'Bearer token-outsider' }
    });
    expect((await biz2Verify.json()).valid).toBe(true);

    // Nightly script fires alert reporting the broken business and exact brokenId
    let alertSummary = null;
    const cliBroken = await runAuditVerificationCli({
      store,
      env: { logLevel: 'silent' },
      onAlert: (summary) => {
        alertSummary = summary;
      }
    });
    expect(cliBroken.valid).toBe(false);
    expect(cliBroken.brokenChains).toHaveLength(1);
    expect(cliBroken.brokenChains[0].businessId).toBe(biz1Id);
    expect(cliBroken.brokenChains[0].brokenId).toBe(targetRow.id);
    expect(alertSummary).toBeTruthy();
    expect(alertSummary.brokenChains[0].brokenId).toBe(targetRow.id);
  });
});
