import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../../app.js';
import { createInMemoryRlsStore } from '../../db/inMemoryRlsStore.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_GSTIN_WB = makeSampleGstin('19', 'AABCS1429B', '1');
const SAMPLE_GSTIN_KA = makeSampleGstin('29', 'AAACP1234C', '1');
const SAMPLE_GSTIN_MH = makeSampleGstin('27', 'AAACB5678D', '1');

const USERS = {
  'token-user-a': { id: '11111111-1111-4111-8111-111111111111', email: 'owner-a@sample.test' },
  'token-user-b': { id: '22222222-2222-4222-8222-222222222222', email: 'owner-b@sample.test' },
  'token-staff-a': { id: '33333333-3333-4333-8333-333333333333', email: 'staff-a@sample.test' },
  'token-ca-a': { id: '44444444-4444-4444-8444-444444444444', email: 'ca-a@sample.test' }
};

describe('Stage 1 Foundation: Auth, Onboarding, Tenant Isolation, Role Matrix, Audit & Rate Limit', () => {
  let server;
  let baseUrl;
  let store;

  beforeAll(async () => {
    store = createInMemoryRlsStore();
    const app = createApp({
      store,
      verifyToken: async (token) => USERS[token] || null,
      rateLimit: { apiLimit: 200, writeLimit: 25, windowMs: 60_000 }
    });

    await new Promise((resolve) => {
      server = app.listen(0, () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  function authHeaders(token) {
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    };
  }

  it('rejects unauthenticated requests with 401', async () => {
    const res = await fetch(`${baseUrl}/api/me`);
    expect(res.status).toBe(401);
  });

  it('validates onboarding input with Zod and GSTIN Mod-36 checksum', async () => {
    const badRes = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: authHeaders('token-user-a'),
      body: JSON.stringify({
        legalName: 'Sample Seller Pvt Ltd',
        gstins: [{ gstin: '19AABCS1429B1Z0', isPrimary: true }] // invalid checksum
      })
    });
    expect(badRes.status).toBe(400);
    const badJson = await badRes.json();
    expect(badJson.error.code).toBe('VALIDATION_ERROR');
    expect(badJson.error.message).toContain('not valid');
  });

  it('enforces strict tenant isolation: User A cannot read or write User B data or storage paths', async () => {
    // User A creates Business A
    const createA = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: authHeaders('token-user-a'),
      body: JSON.stringify({
        legalName: 'SAMPLE Business A',
        gstins: [{ gstin: SAMPLE_GSTIN_WB, label: 'WB Main', isPrimary: true }]
      })
    });
    expect(createA.status).toBe(201);
    const bizA = await createA.json();
    const bizAId = bizA.business.id;

    // User B creates Business B
    const createB = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: authHeaders('token-user-b'),
      body: JSON.stringify({
        legalName: 'SAMPLE Business B',
        gstins: [{ gstin: SAMPLE_GSTIN_MH, label: 'MH Main', isPrimary: true }]
      })
    });
    expect(createB.status).toBe(201);
    const bizB = await createB.json();
    const bizBId = bizB.business.id;

    // User B issues a signed upload path under Business B
    const signB = await fetch(`${baseUrl}/api/businesses/${bizBId}/storage/signed-upload`, {
      method: 'POST',
      headers: authHeaders('token-user-b'),
      body: JSON.stringify({ fileName: 'sample-b.csv', period: '2026-11' })
    });
    expect(signB.status).toBe(201);
    const signBJson = await signB.json();
    expect(signBJson.storagePath.startsWith(`${bizBId}/`)).toBe(true);

    // User A CANNOT read Business B
    const readB = await fetch(`${baseUrl}/api/businesses/${bizBId}`, {
      headers: authHeaders('token-user-a')
    });
    expect(readB.status).toBe(403);

    // User A CANNOT add a GSTIN to Business B
    const addGstinB = await fetch(`${baseUrl}/api/businesses/${bizBId}/gstins`, {
      method: 'POST',
      headers: authHeaders('token-user-a'),
      body: JSON.stringify({ gstin: SAMPLE_GSTIN_KA })
    });
    expect(addGstinB.status).toBe(403);

    // User A CANNOT read Business B audit log
    const auditB = await fetch(`${baseUrl}/api/businesses/${bizBId}/audit-log`, {
      headers: authHeaders('token-user-a')
    });
    expect(auditB.status).toBe(403);

    // User A CANNOT request a signed upload URL for Business B
    const uploadB = await fetch(`${baseUrl}/api/businesses/${bizBId}/storage/signed-upload`, {
      method: 'POST',
      headers: authHeaders('token-user-a'),
      body: JSON.stringify({ fileName: 'evil.csv', period: '2026-11' })
    });
    expect(uploadB.status).toBe(403);

    // User A CANNOT download Business B's storage path even by calling Business A's endpoint
    const crossDownload = await fetch(`${baseUrl}/api/businesses/${bizAId}/storage/signed-download`, {
      method: 'POST',
      headers: authHeaders('token-user-a'),
      body: JSON.stringify({
        bucket: 'gstflow-uploads',
        storagePath: signBJson.storagePath
      })
    });
    expect(crossDownload.status).toBe(403);
    const crossJson = await crossDownload.json();
    expect(crossJson.error.code).toBe('FORBIDDEN_STORAGE_PATH');
  });

  it('enforces role matrix (ca_readonly cannot write; staff cannot manage members/GSTINs; last owner protected)', async () => {
    const createA = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: authHeaders('token-user-a'),
      body: JSON.stringify({
        legalName: 'SAMPLE Role Matrix Business',
        gstins: [{ gstin: SAMPLE_GSTIN_WB, isPrimary: true }]
      })
    });
    const bizData = await createA.json();
    const bizId = bizData.business.id;
    const ownerMemberId = bizData.membership.id;

    // Directly activate staff & ca_readonly memberships in store (simulating accepted invites)
    await store.inviteMember(
      { user: USERS['token-user-a'] },
      bizId,
      { email: USERS['token-staff-a'].email, role: 'staff', userId: USERS['token-staff-a'].id }
    );
    await store.inviteMember(
      { user: USERS['token-user-a'] },
      bizId,
      { email: USERS['token-ca-a'].email, role: 'ca_readonly', userId: USERS['token-ca-a'].id }
    );

    // CA can read business & audit log
    const caRead = await fetch(`${baseUrl}/api/businesses/${bizId}`, {
      headers: authHeaders('token-ca-a')
    });
    expect(caRead.status).toBe(200);

    // CA CANNOT add GSTIN, invite member, or request signed upload URL
    const caAddGstin = await fetch(`${baseUrl}/api/businesses/${bizId}/gstins`, {
      method: 'POST',
      headers: authHeaders('token-ca-a'),
      body: JSON.stringify({ gstin: SAMPLE_GSTIN_KA })
    });
    expect(caAddGstin.status).toBe(403);

    const caInvite = await fetch(`${baseUrl}/api/businesses/${bizId}/members`, {
      method: 'POST',
      headers: authHeaders('token-ca-a'),
      body: JSON.stringify({ email: 'other@sample.test', role: 'staff' })
    });
    expect(caInvite.status).toBe(403);

    const caUpload = await fetch(`${baseUrl}/api/businesses/${bizId}/storage/signed-upload`, {
      method: 'POST',
      headers: authHeaders('token-ca-a'),
      body: JSON.stringify({ fileName: 'ca.csv', period: '2026-11' })
    });
    expect(caUpload.status).toBe(403);

    // Staff CAN request signed upload URL, CANNOT add GSTIN or invite members
    const staffUpload = await fetch(`${baseUrl}/api/businesses/${bizId}/storage/signed-upload`, {
      method: 'POST',
      headers: authHeaders('token-staff-a'),
      body: JSON.stringify({ fileName: 'staff-report.csv', period: '2026-11' })
    });
    expect(staffUpload.status).toBe(201);

    const staffAddGstin = await fetch(`${baseUrl}/api/businesses/${bizId}/gstins`, {
      method: 'POST',
      headers: authHeaders('token-staff-a'),
      body: JSON.stringify({ gstin: SAMPLE_GSTIN_KA })
    });
    expect(staffAddGstin.status).toBe(403);

    // Owner cannot demote the last active owner
    const demoteLastOwner = await fetch(
      `${baseUrl}/api/businesses/${bizId}/members/${ownerMemberId}`,
      {
        method: 'PATCH',
        headers: authHeaders('token-user-a'),
        body: JSON.stringify({ role: 'staff' })
      }
    );
    expect(demoteLastOwner.status).toBe(400);
    expect((await demoteLastOwner.json()).error.code).toBe('LAST_OWNER_PROTECTED');
  });

  it('keeps audit_log append-only (no UPDATE or DELETE allowed) and records actions', async () => {
    const createRes = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: authHeaders('token-user-a'),
      body: JSON.stringify({
        legalName: 'SAMPLE Audit Business',
        gstins: [{ gstin: SAMPLE_GSTIN_WB, isPrimary: true }]
      })
    });
    const { business } = await createRes.json();

    const auditRes = await fetch(`${baseUrl}/api/businesses/${business.id}/audit-log`, {
      headers: authHeaders('token-user-a')
    });
    expect(auditRes.status).toBe(200);
    const { entries } = await auditRes.json();
    expect(entries.length).toBeGreaterThanOrEqual(1);
    expect(entries[0].action).toBe('business.created');
    // Ensure no raw GSTIN/PII leaks into audit metadata
    expect(entries[0].metadata_json).not.toHaveProperty('gstin');

    // No HTTP DELETE or PATCH on audit_log
    const delRes = await fetch(`${baseUrl}/api/businesses/${business.id}/audit-log`, {
      method: 'DELETE',
      headers: authHeaders('token-user-a')
    });
    expect(delRes.status).toBe(404);

    // Store-level immutability check
    await expect(store.updateAuditLog()).rejects.toThrow(/append-only/i);
    await expect(store.deleteAuditLog()).rejects.toThrow(/append-only/i);
  });

  it('enforces rate limiting on write endpoints (429)', async () => {
    const tightStore = createInMemoryRlsStore();
    const tightApp = createApp({
      store: tightStore,
      verifyToken: async (token) => USERS[token] || null,
      rateLimit: { apiLimit: 50, writeLimit: 2, windowMs: 60_000 }
    });

    const tightServer = await new Promise((resolve) => {
      const s = tightApp.listen(0, () => resolve(s));
    });
    const url = `http://127.0.0.1:${tightServer.address().port}`;

    try {
      const makeReq = () =>
        fetch(`${url}/api/businesses`, {
          method: 'POST',
          headers: authHeaders('token-user-a'),
          body: JSON.stringify({
            legalName: 'Rate Limit Test Co',
            gstins: [{ gstin: SAMPLE_GSTIN_WB }]
          })
        });

      expect((await makeReq()).status).toBe(201);
      expect((await makeReq()).status).toBe(201);
      const third = await makeReq();
      expect(third.status).toBe(429);
      expect((await third.json()).error.code).toBe('RATE_LIMIT_EXCEEDED');
    } finally {
      await new Promise((resolve) => tightServer.close(resolve));
    }
  });
});
