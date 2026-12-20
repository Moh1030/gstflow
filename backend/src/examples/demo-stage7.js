import zlib from 'node:zlib';
import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../app.js';
import { createInMemoryRlsStore } from '../db/inMemoryRlsStore.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER = makeSampleGstin('19', 'AABCS1429B', '1');
const SAMPLE_BUYER_KA = makeSampleGstin('29', 'AAACP1234C', '1');

const SAMPLE_CSV = [
  'Seller Gstin,Invoice Number,Invoice Date,Transaction Type,Hsn/sac,Sku,Ship From State,Ship To State,Tax Exclusive Gross,Cgst Rate,Sgst Rate,Igst Rate,Cgst Tax,Sgst Tax,Igst Tax,Total Tax Amount,Customer Bill To Gstid,Buyer Name',
  `${SAMPLE_SELLER},SAMPLE-B2C-01,2026-11-05,Shipment,85183000,SKU-1,WEST BENGAL,KARNATAKA,1000.00,0,0,18,0,0,180.00,180.00,,SAMPLE Customer`,
  `${SAMPLE_SELLER},SAMPLE-B2B-02,2026-11-06,Shipment,85183000,SKU-2,WEST BENGAL,KARNATAKA,5000.00,0,0,18,0,0,900.00,900.00,${SAMPLE_BUYER_KA},SAMPLE Corp Pvt Ltd`,
  `${SAMPLE_SELLER},SAMPLE-WARN-03,2026-11-07,Shipment,85183000,SKU-3,WEST BENGAL,WEST BENGAL,1000.00,9,9,0,91.00,91.00,0,182.00,,SAMPLE Second Buyer`
].join('\n');

const USERS = {
  owner: { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' },
  ca: { id: '44444444-4444-4444-8444-444444444444', email: 'ca@sample.test' }
};

function listZipNames(zipBuffer) {
  const names = [];
  let pos = 0;
  while (pos + 30 <= zipBuffer.length && zipBuffer.readUInt32LE(pos) === 0x04034b50) {
    const compSize = zipBuffer.readUInt32LE(pos + 18);
    const nameLen = zipBuffer.readUInt16LE(pos + 26);
    const extraLen = zipBuffer.readUInt16LE(pos + 28);
    names.push(zipBuffer.toString('utf8', pos + 30, pos + 30 + nameLen));
    pos += 30 + nameLen + extraLen + compSize;
  }
  return names;
}

async function runDemo() {
  const store = createInMemoryRlsStore();
  const app = createApp({
    store,
    verifyToken: async (token) => USERS[token] || null,
    rateLimit: { apiLimit: 200, writeLimit: 200 }
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    console.log('=== GSTFlow Stage 7 Demo (CA Access, Masked Share Links & CA Pack) ===');

    const bizRes = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({
        legalName: 'SAMPLE Stage 7 Demo Co',
        gstins: [{ gstin: SAMPLE_SELLER, isPrimary: true }]
      })
    });
    const { business } = await bizRes.json();

    await fetch(`${baseUrl}/api/businesses/${business.id}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({ email: 'ca@sample.test', role: 'ca_readonly' })
    });
    await fetch(`${baseUrl}/api/invites/accept`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ca' }
    });

    const upRes = await fetch(`${baseUrl}/api/businesses/${business.id}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({ csvText: SAMPLE_CSV, fileName: 'nov-sample.csv', period: '2026-11' })
    });
    const runId = (await upRes.json()).results[0].run.id;

    const caBlocked = await fetch(
      `${baseUrl}/api/businesses/${business.id}/runs/${runId}/ca-pack`,
      { method: 'POST', headers: { Authorization: 'Bearer ca' } }
    );
    console.log(`1. CA download before owner approval -> HTTP ${caBlocked.status} (APPROVAL_REQUIRED)`);

    await fetch(`${baseUrl}/api/businesses/${business.id}/runs/${runId}/review`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner' }
    });

    const caPackRes = await fetch(
      `${baseUrl}/api/businesses/${business.id}/runs/${runId}/ca-pack`,
      { method: 'POST', headers: { Authorization: 'Bearer ca' } }
    );
    const zipNames = listZipNames(Buffer.from(await caPackRes.arrayBuffer()));
    console.log(`2. CA Pack after approval -> HTTP ${caPackRes.status} | files: ${zipNames.join(', ')}`);

    const linkRes = await fetch(
      `${baseUrl}/api/businesses/${business.id}/runs/${runId}/share-links`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
        body: JSON.stringify({ expiresInHours: 48, maskBuyerPii: true })
      }
    );
    const linkJson = await linkRes.json();

    const snapRes = await fetch(`${baseUrl}/api/share/${linkJson.token}`);
    const snapJson = await snapRes.json();
    const b2cRow = snapJson.transactions.find((t) => t.invoiceNumber === 'SAMPLE-B2C-01');
    const b2bRow = snapJson.transactions.find((t) => t.invoiceNumber === 'SAMPLE-B2B-02');
    console.log(
      `3. Share snapshot (accessCount=${snapJson.shareLink.accessCount}) | B2C buyerName="${b2cRow.buyerName}" | B2B buyerName="${b2bRow.buyerName}"`
    );

    await fetch(
      `${baseUrl}/api/businesses/${business.id}/share-links/${linkJson.link.id}/revoke`,
      { method: 'POST', headers: { Authorization: 'Bearer owner' } }
    );
    const afterRevoke = await fetch(`${baseUrl}/api/share/${linkJson.token}`);
    console.log(`4. Share link after revoke -> HTTP ${afterRevoke.status} (${(await afterRevoke.json()).error.code})`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

runDemo().catch((err) => {
  console.error(err);
  process.exit(1);
});
