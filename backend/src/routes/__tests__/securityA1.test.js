import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../../app.js';
import { createInMemoryRlsStore } from '../../db/inMemoryRlsStore.js';
import { createSupabaseFoundationStore } from '../../db/supabaseFoundationStore.js';
import { createAuthMiddleware } from '../../middleware/auth.js';
import { retentionRunNowSchema } from '../../validation/schemas.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER_WB = makeSampleGstin('19', 'AABCS1429B', '1');

const USERS = {
  'token-owner': { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' },
  'token-staff': { id: '33333333-3333-4333-8333-333333333333', email: 'staff@sample.test' },
  'token-ca': { id: '44444444-4444-4444-8444-444444444444', email: 'ca@sample.test' }
};

describe('Task A1: Authorization & strict schema hardening', () => {
  let server;
  let baseUrl;
  let store;
  let businessId;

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
        legalName: 'SAMPLE A1 Hardening Biz',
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
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('denies POST /rules/versions to owner, staff, and ca_readonly in both stores', async () => {
    const rulePayload = {
      versionId: 'RULES_2027_UNAUTHORIZED',
      description: 'Unauthorized rule creation attempt',
      validFrom: '2027-01-01',
      allowedRates: [0, 5, 12, 18, 28],
      b2clThresholdInr: 250000
    };

    for (const token of ['token-owner', 'token-staff', 'token-ca']) {
      const res = await fetch(`${baseUrl}/api/rules/versions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(rulePayload)
      });
      expect(res.status).toBe(403);
      expect((await res.json()).error.code).toBe('FORBIDDEN');
    }

    const supaStore = createSupabaseFoundationStore({ getUserClient: () => null });
    await expect(
      supaStore.createRulesVersion({ user: USERS['token-owner'] }, rulePayload)
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      supaStore.createRulesVersion({ user: USERS['token-staff'] }, rulePayload)
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      supaStore.createRulesVersion({ user: USERS['token-ca'] }, rulePayload)
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
  });

  it('forbids asOfIso on POST /retention/run-now outside NODE_ENV=test', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'development';
      const rejectedDev = await fetch(
        `${baseUrl}/api/businesses/${businessId}/retention/run-now`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
          body: JSON.stringify({ asOfIso: '2099-01-01T00:00:00.000Z' })
        }
      );
      expect(rejectedDev.status).toBe(400);
      expect((await rejectedDev.json()).error.code).toBe('VALIDATION_ERROR');

      process.env.NODE_ENV = 'production';
      const prodSchemaCheck = retentionRunNowSchema.safeParse({
        asOfIso: '2099-01-01T00:00:00.000Z'
      });
      expect(prodSchemaCheck.success).toBe(false);

      // Auth middleware also ignores verifyToken dynamically if NODE_ENV switches to production
      const bypassedAttempt = await fetch(
        `${baseUrl}/api/businesses/${businessId}/retention/run-now`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
          body: JSON.stringify({})
        }
      );
      expect(bypassedAttempt.status).toBe(401);

      process.env.NODE_ENV = 'development';
      // Works cleanly with empty body in non-test environments
      const okNow = await fetch(
        `${baseUrl}/api/businesses/${businessId}/retention/run-now`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
          body: JSON.stringify({})
        }
      );
      expect(okNow.status).toBe(200);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it('fails startup if verifyToken is provided when NODE_ENV=production', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      expect(() =>
        createApp({
          store: createInMemoryRlsStore(),
          env: {
            nodeEnv: 'production',
            corsOrigin: 'https://app.gstflow.example',
            publicAppUrl: 'https://app.gstflow.example',
            logLevel: 'silent'
          },
          verifyToken: async () => USERS['token-owner']
        })
      ).toThrow(/SECURITY_MISCONFIGURATION.*verifyToken/);

      process.env.NODE_ENV = 'production';
      expect(() => createAuthMiddleware({ verifyToken: async () => null })).toThrow(
        /SECURITY_MISCONFIGURATION.*verifyToken/
      );
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it('rejects unknown extra fields across strict Zod schemas with 400 VALIDATION_ERROR', async () => {
    const strictCases = [
      {
        path: '/api/businesses',
        token: 'token-owner',
        body: {
          legalName: 'SAMPLE Extra Key Biz',
          gstins: [{ gstin: SAMPLE_SELLER_WB, isPrimary: true }],
          unexpectedAdminOverride: true
        }
      },
      {
        path: `/api/businesses/${businessId}/members`,
        token: 'token-owner',
        body: {
          email: 'member2@sample.test',
          role: 'staff',
          isAdmin: true
        }
      },
      {
        path: `/api/businesses/${businessId}/retention`,
        token: 'token-owner',
        method: 'PUT',
        body: {
          retentionDays: 30,
          autoDeleteEnabled: true,
          bypassAudit: true
        }
      },
      {
        path: '/api/check-columns',
        body: {
          useSample: true,
          extraSmuggledField: 'drop-table'
        }
      },
      {
        path: `/api/businesses/${businessId}/delete-my-data`,
        token: 'token-owner',
        body: {
          confirmationText: 'NOPE',
          extraFlag: 1
        }
      }
    ];

    for (const c of strictCases) {
      const headers = { 'Content-Type': 'application/json' };
      if (c.token) headers.Authorization = `Bearer ${c.token}`;
      const res = await fetch(`${baseUrl}${c.path}`, {
        method: c.method || 'POST',
        headers,
        body: JSON.stringify(c.body)
      });
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error.code).toBe('VALIDATION_ERROR');
    }
  });
});
