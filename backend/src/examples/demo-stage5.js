import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../app.js';
import { createInMemoryRlsStore } from '../db/inMemoryRlsStore.js';
import { SYSTEM_AMAZON_MTR_V1_ID } from '../services/templates/mappingTemplateService.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER = makeSampleGstin('19', 'AABCS1429B', '1');

const OLD_AMAZON_CSV = [
  'Seller Gstin,Invoice Number,Invoice Date,Transaction Type,Hsn/sac,Ship From State,Ship To State,Tax Exclusive Gross,Cgst Rate,Sgst Rate,Igst Rate,Cgst Tax,Sgst Tax,Igst Tax,Total Tax Amount,Customer Bill To Gstid',
  `${SAMPLE_SELLER},SAMPLE-OLD-01,2026-10-05,Shipment,85183000,WEST BENGAL,KARNATAKA,1000.00,0,0,18,0,0,180.00,180.00,`
].join('\n');

const CUSTOM_CSV = [
  'MerchantGSTIN,BillNo,BillDate,DocType,HSNCode,OriginState,DestState,TaxableAmt,GstPct,CgstAmt,SgstAmt,IgstAmt,TotalTaxAmt,ChannelTag',
  `${SAMPLE_SELLER},SAMPLE-CUS-01,2026-11-08,Shipment,85183000,WEST BENGAL,WEST BENGAL,2500.00,18,225.00,225.00,0,450.00,PROMO`
].join('\n');

const USERS = {
  owner: { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' },
  staff: { id: '33333333-3333-4333-8333-333333333333', email: 'staff@sample.test' }
};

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
    console.log('=== GSTFlow Stage 5 Demo (Versioned Marketplace Mapping Templates) ===');

    const bizRes = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({
        legalName: 'SAMPLE Demo Template Co',
        gstins: [{ gstin: SAMPLE_SELLER, isPrimary: true }]
      })
    });
    const { business } = await bizRes.json();

    await store.inviteMember({ user: USERS.owner }, business.id, {
      email: USERS.staff.email,
      role: 'staff',
      userId: USERS.staff.id
    });

    const listRes = await fetch(`${baseUrl}/api/mapping-templates?businessId=${business.id}`, {
      headers: { Authorization: 'Bearer owner' }
    });
    const listJson = await listRes.json();
    console.log(
      `1. Seeded system templates count=${listJson.templates.length} (${listJson.templates[0].template_key} v${listJson.templates[0].version})`
    );

    const checkUnknown = await fetch(`${baseUrl}/api/check-columns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        csvText: CUSTOM_CSV,
        fileName: 'sample-custom.csv',
        strictUnknownColumns: true
      })
    });
    const checkJson = await checkUnknown.json();
    console.log(
      `2. Unknown CSV columns check -> HTTP ${checkUnknown.status} | needsGuidedMapping=${checkJson.error.needsGuidedMapping} | headers=${checkJson.error.headers.slice(0, 4).join(', ')}...`
    );

    const staffAttempt = await fetch(`${baseUrl}/api/mapping-templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer staff' },
      body: JSON.stringify({
        businessId: business.id,
        marketplace: 'AMAZON_IN',
        templateKey: 'CUSTOM_DEMO',
        displayName: 'Staff Unauthorized Attempt',
        fieldMap: {
          sellerGstin: { source: 'MerchantGSTIN', type: 'gstin' },
          invoiceNumber: { source: 'BillNo', type: 'string' },
          invoiceDate: { source: 'BillDate', type: 'date' },
          transactionType: { source: 'DocType', type: 'string' },
          hsnCode: { source: 'HSNCode', type: 'string' },
          shipFromStateCode: { source: 'OriginState', type: 'state' },
          placeOfSupplyCode: { source: 'DestState', type: 'state' },
          taxableValue: { source: 'TaxableAmt', type: 'number' }
        },
        gstRateColumns: ['GstPct'],
        reportedTaxMap: { igst: 'IgstAmt', cgst: 'CgstAmt', sgst: 'SgstAmt', total: 'TotalTaxAmt' }
      })
    });
    console.log(`3. Staff create/edit template attempt -> HTTP ${staffAttempt.status} (admin-only enforced)`);

    const v1Res = await fetch(`${baseUrl}/api/mapping-templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({
        businessId: business.id,
        marketplace: 'AMAZON_IN',
        templateKey: 'CUSTOM_DEMO',
        displayName: 'SAMPLE Custom Marketplace CSV',
        fieldMap: {
          sellerGstin: { source: 'MerchantGSTIN', type: 'gstin' },
          invoiceNumber: { source: 'BillNo', type: 'string' },
          invoiceDate: { source: 'BillDate', type: 'date' },
          transactionType: { source: 'DocType', type: 'string' },
          hsnCode: { source: 'HSNCode', type: 'string' },
          shipFromStateCode: { source: 'OriginState', type: 'state' },
          placeOfSupplyCode: { source: 'DestState', type: 'state' },
          taxableValue: { source: 'TaxableAmt', type: 'number' }
        },
        gstRateColumns: ['GstPct'],
        reportedTaxMap: { igst: 'IgstAmt', cgst: 'CgstAmt', sgst: 'SgstAmt', total: 'TotalTaxAmt' },
        ignoredColumns: ['ChannelTag']
      })
    });
    const v1Json = await v1Res.json();

    const v2Res = await fetch(`${baseUrl}/api/mapping-templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({
        businessId: business.id,
        marketplace: 'AMAZON_IN',
        templateKey: 'CUSTOM_DEMO',
        displayName: 'SAMPLE Custom Marketplace CSV (updated)',
        fieldMap: {
          sellerGstin: { source: 'MerchantGSTIN', type: 'gstin' },
          invoiceNumber: { source: 'BillNo', type: 'string' },
          invoiceDate: { source: 'BillDate', type: 'date' },
          transactionType: { source: 'DocType', type: 'string' },
          hsnCode: { source: 'HSNCode', type: 'string' },
          shipFromStateCode: { source: 'OriginState', type: 'state' },
          placeOfSupplyCode: { source: 'DestState', type: 'state' },
          taxableValue: { source: 'NetTaxable', type: 'number' }
        },
        gstRateColumns: ['GstPct'],
        reportedTaxMap: { igst: 'IgstAmt', cgst: 'CgstAmt', sgst: 'SgstAmt', total: 'TotalTaxAmt' },
        ignoredColumns: ['ChannelTag']
      })
    });
    const v2Json = await v2Res.json();
    console.log(
      `4. Owner created ${v1Json.template.template_key} v${v1Json.template.version}; mapping change created v${v2Json.template.version}`
    );

    const oldRunRes = await fetch(`${baseUrl}/api/businesses/${business.id}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({
        csvText: CUSTOM_CSV,
        fileName: 'custom-v1.csv',
        period: '2026-11',
        mappingTemplateId: v1Json.template.id
      })
    });
    const oldRun = (await oldRunRes.json()).results[0].run;

    const amzRunRes = await fetch(`${baseUrl}/api/businesses/${business.id}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({
        csvText: OLD_AMAZON_CSV,
        fileName: 'old-amazon.csv',
        period: '2026-10',
        mappingTemplateId: SYSTEM_AMAZON_MTR_V1_ID
      })
    });
    const amzRun = (await amzRunRes.json()).results[0].run;
    console.log(
      `5. Old CUSTOM_DEMO v1 file parsed taxable=${oldRun.summaries_json.reportableTotals.taxableValue}; AMAZON_IN_MTR v1 parsed taxable=${amzRun.summaries_json.reportableTotals.taxableValue}`
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

runDemo().catch((err) => {
  console.error(err);
  process.exit(1);
});
