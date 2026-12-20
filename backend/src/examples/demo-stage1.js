import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../app.js';
import { createInMemoryRlsStore } from '../db/inMemoryRlsStore.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_GSTIN_WB = makeSampleGstin('19', 'AABCS1429B', '1');
const SAMPLE_GSTIN_MH = makeSampleGstin('27', 'AAACB5678D', '1');

const USERS = {
  'token-owner-a': { id: '11111111-1111-4111-8111-111111111111', email: 'owner-a@sample.test' },
  'token-owner-b': { id: '22222222-2222-4222-8222-222222222222', email: 'owner-b@sample.test' },
  'token-ca-a': { id: '44444444-4444-4444-8444-444444444444', email: 'ca-a@sample.test' }
};

const store = createInMemoryRlsStore();
const app = createApp({
  store,
  verifyToken: async (token) => USERS[token] || null,
  rateLimit: { apiLimit: 200, writeLimit: 50 }
});

const server = await new Promise((resolve) => {
  const s = app.listen(0, () => resolve(s));
});
const url = `http://127.0.0.1:${server.address().port}`;

async function req(path, token, method = 'GET', body = null) {
  const res = await fetch(`${url}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  return { status: res.status, json: await res.json() };
}

try {
  const bad = await req('/api/businesses', 'token-owner-a', 'POST', {
    legalName: 'SAMPLE Invalid Checksum Co',
    gstins: [{ gstin: '19AABCS1429B1Z0' }]
  });
  console.log('1. Invalid GSTIN onboarding ->', bad.status, bad.json.error.code);

  const bizA = await req('/api/businesses', 'token-owner-a', 'POST', {
    legalName: 'SAMPLE Bengal Retailers Pvt Ltd',
    gstins: [{ gstin: SAMPLE_GSTIN_WB, label: 'WB Principal', isPrimary: true }]
  });
  const bizB = await req('/api/businesses', 'token-owner-b', 'POST', {
    legalName: 'SAMPLE Mumbai Traders Pvt Ltd',
    gstins: [{ gstin: SAMPLE_GSTIN_MH, label: 'MH Principal', isPrimary: true }]
  });
  console.log('2. Business A & B onboarded ->', bizA.status, bizB.status);

  await store.inviteMember(
    { user: USERS['token-owner-a'] },
    bizA.json.business.id,
    { email: USERS['token-ca-a'].email, role: 'ca_readonly', userId: USERS['token-ca-a'].id }
  );

  const crossTenant = await req(
    `/api/businesses/${bizB.json.business.id}`,
    'token-owner-a'
  );
  console.log('3. User A reading User B business ->', crossTenant.status, crossTenant.json.error.code);

  const caUpload = await req(
    `/api/businesses/${bizA.json.business.id}/storage/signed-upload`,
    'token-ca-a',
    'POST',
    { fileName: 'report.csv', period: '2026-11' }
  );
  console.log('4. ca_readonly signed upload attempt ->', caUpload.status, caUpload.json.error.code);

  const ownerUpload = await req(
    `/api/businesses/${bizA.json.business.id}/storage/signed-upload`,
    'token-owner-a',
    'POST',
    { fileName: 'report.csv', period: '2026-11' }
  );
  console.log('5. owner signed upload path ->', ownerUpload.status, ownerUpload.json.storagePath);

  const audit = await req(
    `/api/businesses/${bizA.json.business.id}/audit-log`,
    'token-ca-a'
  );
  console.log(
    '6. Audit log entries (append-only) ->',
    audit.json.entries.map((e) => `${e.action} (${e.actor_role})`).join(', ')
  );

  try {
    await store.deleteAuditLog();
  } catch (err) {
    console.log('7. Audit log delete attempt -> blocked:', err.message);
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
}
