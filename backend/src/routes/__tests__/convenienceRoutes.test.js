import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../../app.js';
import { createInMemoryRlsStore } from '../../db/inMemoryRlsStore.js';
import { createMailer } from '../../services/notifications/mailer.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER_WB = makeSampleGstin('19', 'AABCS1429B', '1');

const SAMPLE_CSV = [
  'Seller Gstin,Invoice Number,Invoice Date,Transaction Type,Hsn/sac,Sku,Ship From State,Ship To State,Tax Exclusive Gross,Cgst Rate,Sgst Rate,Igst Rate,Cgst Tax,Sgst Tax,Igst Tax,Total Tax Amount,Customer Bill To Gstid,Buyer Name',
  `${SAMPLE_SELLER_WB},SAMPLE-ST9-01,2026-11-05,Shipment,85183000,SKU-1,WEST BENGAL,KARNATAKA,1000.00,0,0,18,0,0,180.00,180.00,,SAMPLE Hidden Buyer`
].join('\n');

const USERS = {
  'token-owner': { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' },
  'token-staff': { id: '33333333-3333-4333-8333-333333333333', email: 'staff@sample.test' },
  'token-admin': { id: '99999999-9999-4999-8999-999999999999', email: 'admin@sample.test', isAdmin: true }
};

describe('Stage 9: Reminders calendar, provider-agnostic mailer, WhatsApp placeholder & saved filters', () => {
  let server;
  let baseUrl;
  let store;
  let mailer;
  let businessId;
  let runId;

  beforeAll(async () => {
    store = createInMemoryRlsStore();
    mailer = createMailer({
      provider: 'custom-test-transport',
      transport: {
        async send(envelope) {
          return { messageId: `msg-${envelope.to}` };
        }
      }
    });

    const app = createApp({
      store,
      mailer,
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
        legalName: 'SAMPLE Stage 9 Convenience',
        gstins: [{ gstin: SAMPLE_SELLER_WB, isPrimary: true }]
      })
    });
    businessId = (await bizRes.json()).business.id;

    await store.inviteMember({ user: USERS['token-owner'] }, businessId, {
      email: USERS['token-staff'].email,
      role: 'staff',
      userId: USERS['token-staff'].id
    });

    const upRes = await fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ csvText: SAMPLE_CSV, fileName: 'nov.csv', period: '2026-11' })
    });
    runId = (await upRes.json()).results[0].run.id;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('starts reminder_calendar empty (never hardcoded), restricts writes to admin, and marks every entry with portal check note', async () => {
    const initial = await fetch(`${baseUrl}/api/reminders`, {
      headers: { Authorization: 'Bearer token-owner' }
    });
    expect(initial.status).toBe(200);
    const initJson = await initial.json();
    expect(initJson.reminders).toHaveLength(0);
    expect(initJson.disclaimer).toMatch(/GST portal/i);

    // Non-admin owner cannot write platform reminder calendar (403)
    const ownerCreate = await fetch(`${baseUrl}/api/reminders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({
        returnType: 'GSTR-1',
        period: '2026-11',
        dueDate: '2026-12-11',
        note: 'Custom draft note'
      })
    });
    expect(ownerCreate.status).toBe(403);

    // Admin creates reminder; note automatically ensures GST portal verification notice
    const adminCreate = await fetch(`${baseUrl}/api/reminders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-admin' },
      body: JSON.stringify({
        returnType: 'GSTR-1',
        period: '2026-11',
        dueDate: '2026-12-11',
        note: 'Monthly GSTR-1 preparation target'
      })
    });
    expect(adminCreate.status).toBe(201);
    const createdJson = await adminCreate.json();
    expect(createdJson.reminder.note).toMatch(/verify on the GST portal/i);

    const listAfter = await fetch(`${baseUrl}/api/reminders`, {
      headers: { Authorization: 'Bearer token-staff' }
    });
    expect((await listAfter.json()).reminders).toHaveLength(1);
  });

  it('dispatches non-PII report-ready emails via provider-agnostic mailer and returns WhatsApp placeholder status', async () => {
    const prefRes = await fetch(`${baseUrl}/api/businesses/${businessId}/notifications/prefs`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({
        emailOnReportReady: true,
        whatsappEnabled: true,
        preferredLocale: 'hi'
      })
    });
    expect(prefRes.status).toBe(200);
    expect((await prefRes.json()).prefs.preferred_locale).toBe('hi');

    const notifyRes = await fetch(
      `${baseUrl}/api/businesses/${businessId}/runs/${runId}/notify-ready`,
      { method: 'POST', headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(notifyRes.status).toBe(200);
    const notifyJson = await notifyRes.json();

    expect(notifyJson.deliveries.some((d) => d.channel === 'email' && d.status === 'sent')).toBe(
      true
    );
    expect(
      notifyJson.deliveries.some(
        (d) => d.channel === 'whatsapp_placeholder' && d.status === 'NOT_INTEGRATED'
      )
    ).toBe(true);

    // Ensure emails contain aggregate counts only — zero buyer PII or GSTINs
    const sent = mailer.getSentMessages();
    expect(sent.length).toBeGreaterThanOrEqual(1);
    const emailPayload = JSON.stringify(sent);
    expect(emailPayload).toContain('2026-11');
    expect(emailPayload).not.toContain('SAMPLE Hidden Buyer');
    expect(emailPayload).not.toContain(SAMPLE_SELLER_WB);
  });

  it('creates, lists, user-isolates, and deletes saved filters', async () => {
    const createRes = await fetch(`${baseUrl}/api/businesses/${businessId}/saved-filters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({
        name: 'High IGST Warnings',
        filterJson: {
          statusMode: 'warnings',
          categoryFilter: 'B2CS',
          reconSlice: 'REPORTABLE',
          search: '8518'
        }
      })
    });
    expect(createRes.status).toBe(201);
    const filterId = (await createRes.json()).filter.id;

    // Duplicate name rejected (409)
    const dupRes = await fetch(`${baseUrl}/api/businesses/${businessId}/saved-filters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({
        name: 'High IGST Warnings',
        filterJson: { statusMode: 'all' }
      })
    });
    expect(dupRes.status).toBe(409);

    // Staff cannot see or delete Owner's personal saved filter
    const staffList = await fetch(`${baseUrl}/api/businesses/${businessId}/saved-filters`, {
      headers: { Authorization: 'Bearer token-staff' }
    });
    expect((await staffList.json()).filters).toHaveLength(0);

    const staffDelete = await fetch(
      `${baseUrl}/api/businesses/${businessId}/saved-filters/${filterId}`,
      { method: 'DELETE', headers: { Authorization: 'Bearer token-staff' } }
    );
    expect(staffDelete.status).toBe(404);

    // Owner deletes filter
    const ownerDelete = await fetch(
      `${baseUrl}/api/businesses/${businessId}/saved-filters/${filterId}`,
      { method: 'DELETE', headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(ownerDelete.status).toBe(200);
  });
});
