import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../app.js';
import { createInMemoryRlsStore } from '../db/inMemoryRlsStore.js';
import { createMailer } from '../services/notifications/mailer.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER = makeSampleGstin('19', 'AABCS1429B', '1');

const SAMPLE_CSV = [
  'Seller Gstin,Invoice Number,Invoice Date,Transaction Type,Hsn/sac,Sku,Ship From State,Ship To State,Tax Exclusive Gross,Cgst Rate,Sgst Rate,Igst Rate,Cgst Tax,Sgst Tax,Igst Tax,Total Tax Amount,Customer Bill To Gstid',
  `${SAMPLE_SELLER},SAMPLE-CONV-01,2026-11-05,Shipment,85183000,SKU-1,WEST BENGAL,KARNATAKA,1000.00,0,0,18,0,0,180.00,180.00,`
].join('\n');

const USERS = {
  owner: { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' },
  admin: { id: '99999999-9999-4999-8999-999999999999', email: 'admin@sample.test', isAdmin: true }
};

async function runDemo() {
  const store = createInMemoryRlsStore();
  const mailer = createMailer({ provider: 'demo-smtp' });
  const app = createApp({
    store,
    mailer,
    verifyToken: async (token) => USERS[token] || null,
    rateLimit: { apiLimit: 200, writeLimit: 200 }
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    console.log('=== GSTFlow Stage 9 Demo (Reminders, Mailer, WhatsApp Placeholder & Saved Filters) ===');

    const bizRes = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({
        legalName: 'SAMPLE Convenience Demo Co',
        gstins: [{ gstin: SAMPLE_SELLER, isPrimary: true }]
      })
    });
    const { business } = await bizRes.json();

    const remRes = await fetch(`${baseUrl}/api/reminders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin' },
      body: JSON.stringify({
        returnType: 'GSTR-1',
        period: '2026-11',
        dueDate: '2026-12-11',
        note: 'Monthly target'
      })
    });
    const remJson = await remRes.json();
    console.log(
      `1. Admin added reminder: ${remJson.reminder.return_type} (${remJson.reminder.due_date}) | note="${remJson.reminder.note}"`
    );

    const upRes = await fetch(`${baseUrl}/api/businesses/${business.id}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({ csvText: SAMPLE_CSV, fileName: 'nov.csv', period: '2026-11' })
    });
    const runId = (await upRes.json()).results[0].run.id;

    await fetch(`${baseUrl}/api/businesses/${business.id}/notifications/prefs`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({ emailOnReportReady: true, whatsappEnabled: true, preferredLocale: 'hi' })
    });

    const notifyRes = await fetch(
      `${baseUrl}/api/businesses/${business.id}/runs/${runId}/notify-ready`,
      { method: 'POST', headers: { Authorization: 'Bearer owner' } }
    );
    const notifyJson = await notifyRes.json();
    console.log(
      `2. Notifications dispatched: ${notifyJson.deliveries.map((d) => `${d.channel}=${d.status}`).join(', ')}`
    );

    const filterRes = await fetch(`${baseUrl}/api/businesses/${business.id}/saved-filters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({
        name: 'November B2CS Warnings',
        filterJson: { statusMode: 'warnings', categoryFilter: 'B2CS' }
      })
    });
    const filterJson = await filterRes.json();
    console.log(`3. Saved filter stored: "${filterJson.filter.name}" (id=${filterJson.filter.id})`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

runDemo().catch((err) => {
  console.error(err);
  process.exit(1);
});
