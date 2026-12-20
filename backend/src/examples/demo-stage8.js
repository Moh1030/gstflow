import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../app.js';
import { createInMemoryRlsStore } from '../db/inMemoryRlsStore.js';
import { runScheduledRetentionSweep } from '../services/retention/retentionService.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER = makeSampleGstin('19', 'AABCS1429B', '1');

const SAMPLE_CSV = [
  'Seller Gstin,Invoice Number,Invoice Date,Transaction Type,Hsn/sac,Sku,Ship From State,Ship To State,Tax Exclusive Gross,Cgst Rate,Sgst Rate,Igst Rate,Cgst Tax,Sgst Tax,Igst Tax,Total Tax Amount,Customer Bill To Gstid,Buyer Name',
  `${SAMPLE_SELLER},SAMPLE-RET-01,2026-11-05,Shipment,85183000,SKU-1,WEST BENGAL,KARNATAKA,1000.00,0,0,18,0,0,180.00,180.00,,SAMPLE Hidden Name`
].join('\n');

const OWNER = { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' };

async function runDemo() {
  const store = createInMemoryRlsStore();
  const app = createApp({
    store,
    verifyToken: async (token) => (token === 'owner' ? OWNER : null),
    rateLimit: { apiLimit: 200, writeLimit: 200 }
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    console.log('=== GSTFlow Stage 8 Demo (Data Retention & Delete My Data) ===');

    const bizRes = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({
        legalName: 'SAMPLE Retention Demo Co',
        gstins: [{ gstin: SAMPLE_SELLER, isPrimary: true }]
      })
    });
    const { business } = await bizRes.json();

    await fetch(`${baseUrl}/api/businesses/${business.id}/retention`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({ retentionDays: 30, autoDeleteEnabled: true })
    });

    const up1 = await fetch(`${baseUrl}/api/businesses/${business.id}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({ csvText: SAMPLE_CSV, fileName: 'nov.csv', period: '2026-11' })
    });
    const run1Id = (await up1.json()).results[0].run.id;
    await fetch(`${baseUrl}/api/businesses/${business.id}/runs/${run1Id}/review`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner' }
    });
    await fetch(`${baseUrl}/api/businesses/${business.id}/runs/${run1Id}/export`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner' }
    });

    const futureSweep = await runScheduledRetentionSweep(store, {
      asOfDate: new Date(Date.now() + 40 * 24 * 60 * 60 * 1000)
    });
    console.log(
      `1. Scheduled 30-day retention sweep (+40d): uploadsDeleted=${futureSweep.results[0].uploadsDeleted}, filesDeleted=${futureSweep.results[0].filesDeleted}, exportsDeleted=${futureSweep.results[0].exportsDeleted}`
    );

    const exportCheck = await fetch(
      `${baseUrl}/api/businesses/${business.id}/runs/${run1Id}/export`,
      { method: 'POST', headers: { Authorization: 'Bearer owner' } }
    );
    console.log(`2. Deleted run export reachability -> HTTP ${exportCheck.status} (RUN_NOT_FOUND)`);

    // Upload fresh data and trigger typed-confirmation "Delete my data"
    await fetch(`${baseUrl}/api/businesses/${business.id}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({ csvText: SAMPLE_CSV, fileName: 'nov2.csv', period: '2026-11' })
    });
    const delRes = await fetch(`${baseUrl}/api/businesses/${business.id}/delete-my-data`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({ confirmationText: 'DELETE MY DATA' })
    });
    const delJson = await delRes.json();
    console.log(
      `3. Typed "DELETE MY DATA" wipe -> uploadsDeleted=${delJson.deleted.uploadsDeleted}, transactionsDeleted=${delJson.deleted.transactionsDeleted}, nonPersonalAuditAction=${delJson.deleted.auditRecord.action}`
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

runDemo().catch((err) => {
  console.error(err);
  process.exit(1);
});
