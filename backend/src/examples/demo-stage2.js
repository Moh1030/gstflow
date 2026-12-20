import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../app.js';
import { createInMemoryRlsStore } from '../db/inMemoryRlsStore.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_GSTIN_WB = makeSampleGstin('19', 'AABCS1429B', '1');
const USERS = {
  'token-owner': { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' }
};

const CSV_HEADER =
  'Seller Gstin,Invoice Number,Invoice Date,Transaction Type,Hsn/sac,Sku,Ship From State,Ship To State,Tax Exclusive Gross,Cgst Rate,Sgst Rate,Igst Rate,Cgst Tax,Sgst Tax,Igst Tax,Total Tax Amount,Customer Bill To Gstid,Credit Note No,Credit Note Date';

const V1_CSV = [
  CSV_HEADER,
  `${SAMPLE_GSTIN_WB},SAMPLE-INV-1,2026-11-05T10:00:00+00:00,Shipment,85183000,SKU-1,WEST BENGAL,WEST BENGAL,1000.00,9.00,9.00,0.00,90.00,90.00,0.00,180.00,,,`,
  `${SAMPLE_GSTIN_WB},SAMPLE-INV-2,2026-11-06T10:00:00+00:00,Shipment,61091000,SKU-2,WEST BENGAL,KARNATAKA,2000.00,0.00,0.00,12.00,0.00,0.00,240.00,240.00,,,`
].join('\n');

const V2_CSV = [
  CSV_HEADER,
  `${SAMPLE_GSTIN_WB},SAMPLE-INV-1,2026-11-05T10:00:00+00:00,Shipment,85183000,SKU-1,WEST BENGAL,WEST BENGAL,1500.00,9.00,9.00,0.00,135.00,135.00,0.00,270.00,,,`,
  `${SAMPLE_GSTIN_WB},SAMPLE-INV-3,2026-11-08T10:00:00+00:00,Shipment,33049990,SKU-3,WEST BENGAL,DELHI,500.00,0.00,0.00,18.00,0.00,0.00,90.00,90.00,,,`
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

async function req(path, method = 'GET', body = null) {
  const res = await fetch(`${url}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer token-owner'
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  return { status: res.status, json: await res.json() };
}

try {
  const biz = await req('/api/businesses', 'POST', {
    legalName: 'SAMPLE History Demo Co',
    gstins: [{ gstin: SAMPLE_GSTIN_WB, isPrimary: true }]
  });
  const bizId = biz.json.business.id;

  const v1 = await req(`/api/businesses/${bizId}/uploads`, 'POST', {
    fileName: 'nov-v1.csv',
    csvText: V1_CSV
  });
  console.log('1. Upload v1 ->', v1.status, 'version:', v1.json.results[0].upload.version);

  const dup = await req(`/api/businesses/${bizId}/uploads`, 'POST', {
    fileName: 'nov-v1-again.csv',
    csvText: V1_CSV
  });
  console.log('2. Re-upload identical file ->', dup.status, dup.json.error.code);

  const v2 = await req(`/api/businesses/${bizId}/uploads`, 'POST', {
    fileName: 'nov-v2.csv',
    csvText: V2_CSV
  });
  console.log(
    '3. Upload edited file ->',
    v2.status,
    'version:',
    v2.json.results[0].upload.version,
    'supersedes v1:',
    v2.json.results[0].upload.supersedes_id === v1.json.results[0].upload.id
  );

  const hist = await req(`/api/businesses/${bizId}/history`);
  console.log(
    '4. History ->',
    hist.json.history.map((h) => `${h.upload.period} v${h.upload.version} (${h.upload.status})`).join(', ')
  );

  const cmp = await req(
    `/api/businesses/${bizId}/versions/compare?baseRunId=${v1.json.results[0].run.id}&targetRunId=${v2.json.results[0].run.id}`
  );
  console.log('5. Compare v1 vs v2 ->', JSON.stringify(cmp.json.diff.counts), 'taxableDeltaPaise:', cmp.json.diff.deltas.taxableDeltaPaise);
} finally {
  await new Promise((resolve) => server.close(resolve));
}
