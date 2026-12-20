import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../app.js';
import { createInMemoryRlsStore } from '../db/inMemoryRlsStore.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER_WB = makeSampleGstin('19', 'AABCS1429B', '1');
const SAMPLE_VALID_BUYER_KA = makeSampleGstin('29', 'AAACP1234C', '1');

const USERS = {
  'token-owner': { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' },
  'token-ca': { id: '44444444-4444-4444-8444-444444444444', email: 'ca@sample.test' }
};

const CSV_HEADER =
  'Seller Gstin,Invoice Number,Invoice Date,Transaction Type,Hsn/sac,Sku,Ship From State,Ship To State,Tax Exclusive Gross,Cgst Rate,Sgst Rate,Igst Rate,Cgst Tax,Sgst Tax,Igst Tax,Total Tax Amount,Customer Bill To Gstid,Credit Note No,Credit Note Date';

const SAMPLE_CSV = [
  CSV_HEADER,
  `${SAMPLE_SELLER_WB},SAMPLE-OK-01,2026-11-05T10:00:00+00:00,Shipment,85183000,SKU-1,WEST BENGAL,WEST BENGAL,1000.00,9.00,9.00,0.00,90.00,90.00,0.00,180.00,,,`,
  `${SAMPLE_SELLER_WB},SAMPLE-FIX-02,2026-11-06T10:00:00+00:00,Shipment,85183000,SKU-2,WEST BENGAL,KARNATAKA,800.00,0.00,0.00,18.00,0.00,0.00,144.00,144.00,29BADGSTIN1,,`
].join('\n');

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
      Authorization: `Bearer ${token}`
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  return { status: res.status, json: await res.json() };
}

try {
  const biz = await req('/api/businesses', 'token-owner', 'POST', {
    legalName: 'SAMPLE Stage 3 Demo Co',
    gstins: [{ gstin: SAMPLE_SELLER_WB, isPrimary: true }]
  });
  const bizId = biz.json.business.id;

  await store.inviteMember(
    { user: USERS['token-owner'] },
    bizId,
    { email: USERS['token-ca'].email, role: 'ca_readonly', userId: USERS['token-ca'].id }
  );

  const up = await req(`/api/businesses/${bizId}/uploads`, 'token-owner', 'POST', {
    fileName: 'sample.csv',
    csvText: SAMPLE_CSV
  });
  const runId = up.json.results[0].run.id;
  const runBundle = await req(`/api/businesses/${bizId}/runs/${runId}`, 'token-owner');
  const badTx = runBundle.json.transactions.find((t) => t.invoice_number === 'SAMPLE-FIX-02');
  console.log(
    '1. Initial bad row ->',
    badTx.effective_status,
    badTx.effective_category,
    'run reportablePaise:',
    runBundle.json.run.reportable_taxable_paise
  );

  const caAttempt = await req(
    `/api/businesses/${bizId}/runs/${runId}/transactions/${badTx.id}/edit`,
    'token-ca',
    'POST',
    { fieldName: 'buyerGstin', afterValue: SAMPLE_VALID_BUYER_KA, reason: 'CA try' }
  );
  console.log('2. ca_readonly edit attempt ->', caAttempt.status, caAttempt.json.error.code);

  const edited = await req(
    `/api/businesses/${bizId}/runs/${runId}/transactions/${badTx.id}/edit`,
    'token-owner',
    'POST',
    {
      fieldName: 'buyerGstin',
      afterValue: SAMPLE_VALID_BUYER_KA,
      reason: 'Fixed buyer GSTIN typo from invoice PDF'
    }
  );
  console.log(
    '3. After edit & re-validate ->',
    `${edited.json.before.status}->${edited.json.after.validation.status}`,
    `${edited.json.before.category}->${edited.json.after.classification.gstCategory}`,
    'isEdited:',
    edited.json.after.isEdited,
    'reportablePaise:',
    edited.json.run.reportable_taxable_paise,
    'reconciled:',
    edited.json.run.is_reconciled
  );

  const reverted = await req(
    `/api/businesses/${bizId}/runs/${runId}/transactions/${badTx.id}/revert`,
    'token-owner',
    'POST',
    { reason: 'Revert back to source file' }
  );
  console.log(
    '4. After revert to source ->',
    reverted.json.after.validation.status,
    'isEdited:',
    reverted.json.after.isEdited,
    'reportablePaise:',
    reverted.json.run.reportable_taxable_paise
  );

  const audit = await req(`/api/businesses/${bizId}/audit-log`, 'token-owner');
  console.log(
    '5. Audit log ->',
    audit.json.entries
      .filter((e) => e.action.startsWith('tx.'))
      .map((e) => e.action)
      .join(', ')
  );
} finally {
  await new Promise((resolve) => server.close(resolve));
}
