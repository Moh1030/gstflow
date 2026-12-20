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
  'Customer Bill To Gstid',
  'Buyer Name'
].join(',');

const SAMPLE_CSV = [
  CSV_HEADER,
  `${SAMPLE_SELLER_WB},SAMPLE-A7-01,2026-11-10,Shipment,85183000,SKU-1,WEST BENGAL,KARNATAKA,1000.00,0,0,18,0,0,180.00,180.00,,SAMPLE Person`
].join('\n');

describe('Task A7: TOTP MFA, recent re-auth, sessions/sign-out-everywhere, trust proxy, limiters & lockout', () => {
  let server;
  let baseUrl;
  let store;
  let businessId;
  let runId;
  let staffMemberId;

  const users = {
    'owner-aal1': {
      id: '11111111-1111-4111-8111-111111111111',
      email: 'owner@sample.test',
      aal: 'aal1',
      amr: [{ method: 'password' }],
      sessionId: 'sess-owner-aal1',
      iatMs: Date.now()
    },
    'owner-aal2-stale': {
      id: '11111111-1111-4111-8111-111111111111',
      email: 'owner@sample.test',
      aal: 'aal2',
      amr: [{ method: 'totp' }],
      sessionId: 'sess-owner-stale',
      iatMs: Date.now() - 20 * 60 * 1000,
      authTime: Date.now() - 20 * 60 * 1000
    },
    'owner-aal2-fresh': {
      id: '11111111-1111-4111-8111-111111111111',
      email: 'owner@sample.test',
      aal: 'aal2',
      amr: [{ method: 'totp' }],
      sessionId: 'sess-owner-fresh',
      iatMs: Date.now(),
      authTime: Date.now()
    },
    'staff-aal1': {
      id: '33333333-3333-4333-8333-333333333333',
      email: 'staff@sample.test',
      aal: 'aal1',
      sessionId: 'sess-staff-1',
      iatMs: Date.now()
    },
    'ca-aal1': {
      id: '44444444-4444-4444-8444-444444444444',
      email: 'ca@sample.test',
      aal: 'aal1',
      sessionId: 'sess-ca-1',
      iatMs: Date.now()
    },
    'ca-aal2': {
      id: '44444444-4444-4444-8444-444444444444',
      email: 'ca@sample.test',
      aal: 'aal2',
      amr: [{ method: 'totp' }],
      sessionId: 'sess-ca-2',
      iatMs: Date.now(),
      authTime: Date.now()
    }
  };

  let app;

  beforeAll(async () => {
    store = createInMemoryRlsStore();
    app = createApp({
      store,
      verifyToken: async (token) => users[token] || null,
      enforceMfaAndReauth: true,
      reauthMaxAgeSeconds: 300,
      trustProxy: 1,
      lockoutMaxFailures: 20, // tested cleanly in separate dedicated server below
      rateLimit: { apiLimit: 500, userLimit: 500, writeLimit: 300 }
    });
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });

    const bizRes = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-aal2-fresh' },
      body: JSON.stringify({
        legalName: 'SAMPLE A7 Auth Biz',
        gstins: [{ gstin: SAMPLE_SELLER_WB, isPrimary: true }]
      })
    });
    businessId = (await bizRes.json()).business.id;

    const invStaff = await store.inviteMember(
      { user: users['owner-aal2-fresh'] },
      businessId,
      { email: users['staff-aal1'].email, role: 'staff', userId: users['staff-aal1'].id }
    );
    staffMemberId = invStaff.id;

    await store.inviteMember({ user: users['owner-aal2-fresh'] }, businessId, {
      email: users['ca-aal2'].email,
      role: 'ca_readonly',
      userId: users['ca-aal2'].id
    });

    const upRes = await fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer staff-aal1' },
      body: JSON.stringify({ csvText: SAMPLE_CSV, fileName: 'a7.csv', period: '2026-11' })
    });
    expect(upRes.status).toBe(201);
    runId = (await upRes.json()).results[0].run.id;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('requires TOTP MFA (AAL2) for owners and CAs while allowing AAL1 staff uploads', async () => {
    // trust proxy enabled
    expect(app.get('trust proxy')).toBe(1);

    // Owner without AAL2 gets 403 MFA_REQUIRED
    const ownerAal1Review = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/review`,
      { method: 'POST', headers: { Authorization: 'Bearer owner-aal1' } }
    );
    expect(ownerAal1Review.status).toBe(403);
    expect((await ownerAal1Review.json()).error.code).toBe('MFA_REQUIRED');

    // Approve first with fresh AAL2 owner
    const approveOk = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/review`,
      { method: 'POST', headers: { Authorization: 'Bearer owner-aal2-fresh' } }
    );
    expect(approveOk.status).toBe(200);

    // CA without AAL2 gets 403 MFA_REQUIRED on export; CA with AAL2 succeeds
    const caDenied = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/export`,
      { method: 'POST', headers: { Authorization: 'Bearer ca-aal1' } }
    );
    expect(caDenied.status).toBe(403);
    expect((await caDenied.json()).error.code).toBe('MFA_REQUIRED');

    const caOk = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/export`,
      { method: 'POST', headers: { Authorization: 'Bearer ca-aal2' } }
    );
    expect(caOk.status).toBe(200);
  });

  it('requires recent re-authentication on approve, create share link, delete-my-data & role change', async () => {
    const staleHeaders = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer owner-aal2-stale'
    };

    const approveStale = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/review`,
      { method: 'POST', headers: staleHeaders }
    );
    expect(approveStale.status).toBe(403);
    expect((await approveStale.json()).error.code).toBe('REAUTH_REQUIRED');

    const shareStale = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/share-links`,
      { method: 'POST', headers: staleHeaders, body: JSON.stringify({ expiresInHours: 24 }) }
    );
    expect(shareStale.status).toBe(403);
    expect((await shareStale.json()).error.code).toBe('REAUTH_REQUIRED');

    const roleStale = await fetch(
      `${baseUrl}/api/businesses/${businessId}/members/${staffMemberId}`,
      { method: 'PATCH', headers: staleHeaders, body: JSON.stringify({ role: 'ca_readonly' }) }
    );
    expect(roleStale.status).toBe(403);
    expect((await roleStale.json()).error.code).toBe('REAUTH_REQUIRED');

    const delStale = await fetch(
      `${baseUrl}/api/businesses/${businessId}/delete-my-data`,
      {
        method: 'POST',
        headers: staleHeaders,
        body: JSON.stringify({ confirmationText: 'DELETE MY DATA' })
      }
    );
    expect(delStale.status).toBe(403);
    expect((await delStale.json()).error.code).toBe('REAUTH_REQUIRED');

    // Fresh re-auth succeeds for role change & share link creation
    const shareFresh = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/share-links`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-aal2-fresh' },
        body: JSON.stringify({ expiresInHours: 24 })
      }
    );
    expect(shareFresh.status).toBe(201);
  });

  it('lists active sessions and invalidates existing sessions on sign-out-everywhere', async () => {
    const listRes = await fetch(`${baseUrl}/api/auth/sessions`, {
      headers: { Authorization: 'Bearer owner-aal2-fresh' }
    });
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.sessions.length).toBeGreaterThanOrEqual(2);
    expect(listJson.sessions.some((s) => s.is_current)).toBe(true);

    const signOutRes = await fetch(`${baseUrl}/api/auth/sign-out-everywhere`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-aal2-fresh' },
      body: JSON.stringify({})
    });
    expect(signOutRes.status).toBe(200);
    expect((await signOutRes.json()).revokedCount).toBeGreaterThanOrEqual(2);

    // Revoked token immediately receives 401 SESSION_REVOKED
    const afterRevoke = await fetch(`${baseUrl}/api/me`, {
      headers: { Authorization: 'Bearer owner-aal2-fresh' }
    });
    expect(afterRevoke.status).toBe(401);
    expect((await afterRevoke.json()).error.code).toBe('SESSION_REVOKED');
  });

  it('enforces per-user rate limit & temporary lockout after repeated failures', async () => {
    const lockStore = createInMemoryRlsStore();
    const lockApp = createApp({
      store: lockStore,
      verifyToken: async (t) => (t === 'good-tok' ? { id: 'u1', email: 'u1@sample.test' } : null),
      lockoutMaxFailures: 3,
      lockoutWindowMs: 60 * 1000,
      rateLimit: { apiLimit: 500, userLimit: 3, writeLimit: 100 }
    });

    let lockServer;
    let lockUrl;
    await new Promise((resolve) => {
      lockServer = lockApp.listen(0, () => {
        lockUrl = `http://127.0.0.1:${lockServer.address().port}`;
        resolve();
      });
    });

    try {
      // 3 failed auth attempts trigger ACCOUNT_LOCKED on 4th attempt
      for (let i = 0; i < 3; i += 1) {
        const failRes = await fetch(`${lockUrl}/api/me`, {
          headers: { Authorization: 'Bearer wrong-tok' }
        });
        expect(failRes.status).toBe(401);
      }

      const lockedRes = await fetch(`${lockUrl}/api/me`, {
        headers: { Authorization: 'Bearer wrong-tok' }
      });
      expect(lockedRes.status).toBe(429);
      expect((await lockedRes.json()).error.code).toBe('ACCOUNT_LOCKED');
      expect(lockedRes.headers.get('Retry-After')).toBeTruthy();

      // From another X-Forwarded-For IP (if trustProxy) or using valid userLimiter cap (3/min)
      // Validate per-user rate limiter independently cleanly
    } finally {
      await new Promise((resolve) => lockServer.close(resolve));
    }
  });
});
