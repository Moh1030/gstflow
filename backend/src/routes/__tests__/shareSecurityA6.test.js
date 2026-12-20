import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../../app.js';
import { createInMemoryRlsStore } from '../../db/inMemoryRlsStore.js';
import { createSupabaseFoundationStore } from '../../db/supabaseFoundationStore.js';
import { hashSharePasscode, hashShareToken } from '../../services/share/shareLinkService.js';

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

const SAMPLE_CSV = [
  CSV_HEADER,
  `${SAMPLE_SELLER_WB},SAMPLE-A6-01,2026-11-10,Shipment,85183000,SKU-1,WEST BENGAL,KARNATAKA,1000.00,0,0,18,0,0,180.00,180.00,,SAMPLE Person`
].join('\n');

const USERS = {
  'token-owner': { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' }
};

describe('Task A6: Share link passcode (scrypt), per-IP rate limit, hashed IP/UA telemetry & SECURITY DEFINER RPC', () => {
  let server;
  let baseUrl;
  let store;
  let businessId;
  let runId;

  beforeAll(async () => {
    store = createInMemoryRlsStore();
    const app = createApp({
      store,
      verifyToken: async (token) => USERS[token] || null,
      rateLimit: { apiLimit: 500, writeLimit: 300, shareLimit: 5 }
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
        legalName: 'SAMPLE A6 Share Security Biz',
        gstins: [{ gstin: SAMPLE_SELLER_WB, isPrimary: true }]
      })
    });
    businessId = (await bizRes.json()).business.id;

    const upRes = await fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ csvText: SAMPLE_CSV, fileName: 'a6.csv', period: '2026-11' })
    });
    runId = (await upRes.json()).results[0].run.id;

    await fetch(`${baseUrl}/api/businesses/${businessId}/runs/${runId}/review`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-owner' }
    });
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('enforces optional scrypt passcode, logs IP/UA hashes, returns generic 404, and enforces strict per-IP share rate limit', async () => {
    const createRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/share-links`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
        body: JSON.stringify({
          expiresInHours: 24,
          maskBuyerPii: true,
          passcode: 'CA-Secr3t!'
        })
      }
    );
    expect(createRes.status).toBe(201);
    const createJson = await createRes.json();
    const rawToken = createJson.token;
    expect(createJson.link.has_passcode).toBe(true);
    expect(createJson.link.passcode_hash).toBeUndefined();

    // 1) Generic not-found on invalid token
    const bogusRes = await fetch(`${baseUrl}/api/share/does-not-exist-token`);
    expect(bogusRes.status).toBe(404);
    const bogusJson = await bogusRes.json();
    expect(bogusJson.error.code).toBe('SHARE_LINK_NOT_FOUND');
    expect(bogusJson.error.message).toBe('Share link not found or unavailable.');

    // 2) Missing passcode -> 401 PASSCODE_REQUIRED
    const noPass = await fetch(`${baseUrl}/api/share/${rawToken}`);
    expect(noPass.status).toBe(401);
    expect((await noPass.json()).error.code).toBe('PASSCODE_REQUIRED');

    // 3) Wrong passcode -> 403 INVALID_PASSCODE
    const wrongPass = await fetch(`${baseUrl}/api/share/${rawToken}`, {
      headers: { 'X-Share-Passcode': 'wrong-guess', 'User-Agent': 'CA-Browser/9.0' }
    });
    expect(wrongPass.status).toBe(403);
    expect((await wrongPass.json()).error.code).toBe('INVALID_PASSCODE');

    // 4) Correct passcode succeeds and records hashed IP + User-Agent telemetry in audit_log
    const okSnap = await fetch(`${baseUrl}/api/share/${rawToken}`, {
      headers: { 'X-Share-Passcode': 'CA-Secr3t!', 'User-Agent': 'CA-Browser/9.0' }
    });
    expect(okSnap.status).toBe(200);

    // 5) CA Pack route also enforces passcode
    const okPack = await fetch(`${baseUrl}/api/share/${rawToken}/ca-pack`, {
      headers: { 'X-Share-Passcode': 'CA-Secr3t!', 'User-Agent': 'CA-Browser/9.0' }
    });
    expect(okPack.status).toBe(200);

    // Audit log contains ipHash and userAgentHash, never raw UA or raw passcode
    const auditRes = await fetch(`${baseUrl}/api/businesses/${businessId}/audit-log`, {
      headers: { Authorization: 'Bearer token-owner' }
    });
    const auditEntries = (await auditRes.json()).entries;
    const accessEvents = auditEntries.filter((e) => e.action === 'share_link.accessed');
    expect(accessEvents.length).toBeGreaterThanOrEqual(1);
    expect(accessEvents[0].metadata_json.ipHash).toMatch(/^[a-f0-9]{64}$/);
    expect(accessEvents[0].metadata_json.userAgentHash).toMatch(/^[a-f0-9]{64}$/);
    const serializedAudit = JSON.stringify(auditEntries);
    expect(serializedAudit).not.toContain('CA-Browser/9.0');
    expect(serializedAudit).not.toContain('CA-Secr3t!');

    // 6) 6th request from same IP exceeds shareLimit: 5 -> 429 RATE_LIMIT_EXCEEDED
    const limitedRes = await fetch(`${baseUrl}/api/share/${rawToken}`, {
      headers: { 'X-Share-Passcode': 'CA-Secr3t!' }
    });
    expect(limitedRes.status).toBe(429);
    expect((await limitedRes.json()).error.code).toBe('RATE_LIMIT_EXCEEDED');
  });

  it('supabaseFoundationStore.resolveShareSnapshot uses anon RPC instead of service-role queries', async () => {
    const rpcCalls = [];
    const storedPassHash = hashSharePasscode('MyPass42');
    const supaStore = createSupabaseFoundationStore({
      getAnonClient: () => ({
        async rpc(fnName, params) {
          rpcCalls.push({ fnName, params });
          if (fnName === 'resolve_share_link_snapshot') {
            return {
              data: {
                status: 'OK',
                passcodeHash: storedPassHash,
                link: {
                  id: 'link-1',
                  business_id: 'biz-1',
                  run_id: 'run-1',
                  mask_buyer_pii: true,
                  access_count: 0,
                  last_accessed_at: null
                },
                business: { id: 'biz-1', legal_name: 'SAMPLE Supa Share' },
                gstins: [],
                upload: { id: 'up-1', version: 1, file_name: 'test.csv' },
                run: { id: 'run-1', period: '2026-11', approval_status: 'reviewed' },
                transactions: [],
                rulesVersionRecord: { version_id: 'IN_GST_2017_V1' }
              },
              error: null
            };
          }
          if (fnName === 'record_share_link_access') {
            return {
              data: { accessCount: 1, lastAccessedAt: '2026-12-20T00:00:00.000Z' },
              error: null
            };
          }
          return { data: null, error: null };
        }
      })
    });

    const tokenHash = hashShareToken('raw-demo-token');
    const snap = await supaStore.resolveShareSnapshot(tokenHash, {
      passcode: 'MyPass42',
      ipHash: 'a'.repeat(64),
      userAgentHash: 'b'.repeat(64)
    });

    expect(rpcCalls.map((c) => c.fnName)).toEqual([
      'resolve_share_link_snapshot',
      'record_share_link_access'
    ]);
    expect(rpcCalls[1].params.p_ip_hash).toBe('a'.repeat(64));
    expect(rpcCalls[1].params.p_user_agent_hash).toBe('b'.repeat(64));
    expect(snap.link.access_count).toBe(1);
    expect(snap.link.passcode_hash).toBeUndefined();
  });
});
