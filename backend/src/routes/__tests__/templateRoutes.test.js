import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import { createApp } from '../../app.js';
import { createInMemoryRlsStore } from '../../db/inMemoryRlsStore.js';
import { SYSTEM_AMAZON_MTR_V1_ID } from '../../services/templates/mappingTemplateService.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER_WB = makeSampleGstin('19', 'AABCS1429B', '1');

const STANDARD_AMAZON_CSV = [
  'Seller Gstin,Invoice Number,Invoice Date,Transaction Type,Hsn/sac,Ship From State,Ship To State,Tax Exclusive Gross,Cgst Rate,Sgst Rate,Igst Rate,Cgst Tax,Sgst Tax,Igst Tax,Total Tax Amount,Customer Bill To Gstid',
  `${SAMPLE_SELLER_WB},SAMPLE-AMZ-01,2026-11-05,Shipment,85183000,WEST BENGAL,KARNATAKA,1000.00,0,0,18,0,0,180.00,180.00,`
].join('\n');

const CUSTOM_HEADERS_CSV = [
  'MerchantGSTIN,BillNo,BillDate,DocType,HSNCode,OriginState,DestState,TaxableAmt,GstPct,CgstAmt,SgstAmt,IgstAmt,TotalTaxAmt,ChannelNote',
  `${SAMPLE_SELLER_WB},SAMPLE-CUS-01,2026-11-06,Shipment,85183000,WEST BENGAL,WEST BENGAL,2000.00,18,180.00,180.00,0,360.00,NOTE-1`
].join('\n');

const USERS = {
  'token-owner': { id: '11111111-1111-4111-8111-111111111111', email: 'owner@sample.test' },
  'token-admin': { id: '99999999-9999-4999-8999-999999999999', email: 'admin@sample.test', isAdmin: true },
  'token-staff': { id: '33333333-3333-4333-8333-333333333333', email: 'staff@sample.test' },
  'token-ca': { id: '44444444-4444-4444-8444-444444444444', email: 'ca@sample.test' }
};

describe('Stage 5: Versioned per-marketplace mapping templates & guided mapping', () => {
  let server;
  let baseUrl;
  let store;
  let businessId;
  let customV1Id;
  let customV2Id;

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
        legalName: 'SAMPLE Stage 5 Sellers',
        gstins: [{ gstin: SAMPLE_SELLER_WB, isPrimary: true }]
      })
    });
    businessId = (await bizRes.json()).business.id;

    for (const [tokenKey, role] of [
      ['token-staff', 'staff'],
      ['token-ca', 'ca_readonly']
    ]) {
      await store.inviteMember({ user: USERS['token-owner'] }, businessId, {
        email: USERS[tokenKey].email,
        role,
        userId: USERS[tokenKey].id
      });
    }
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('seeds system AMAZON_IN_MTR v1 and restricts template creation/editing to admins/owners', async () => {
    const listRes = await fetch(
      `${baseUrl}/api/mapping-templates?businessId=${businessId}`,
      { headers: { Authorization: 'Bearer token-owner' } }
    );
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.templates.some((t) => t.id === SYSTEM_AMAZON_MTR_V1_ID && t.version === 1)).toBe(true);

    const payload = {
      businessId,
      marketplace: 'AMAZON_IN',
      templateKey: 'AMAZON_IN_CUSTOM',
      displayName: 'SAMPLE Custom Marketplace CSV',
      fieldMap: {
        sellerGstin: { source: 'MerchantGSTIN', type: 'gstin' },
        invoiceNumber: { source: 'BillNo', type: 'string' },
        invoiceDate: { source: 'BillDate', type: 'date' },
        transactionType: { source: 'DocType', type: 'string' },
        rawTransactionType: { source: 'DocType', type: 'string' },
        hsnCode: { source: 'HSNCode', type: 'string' },
        shipFromStateCode: { source: 'OriginState', type: 'state' },
        placeOfSupplyCode: { source: 'DestState', type: 'state' },
        taxableValue: { source: 'TaxableAmt', type: 'number', defaultValue: null }
      },
      gstRateColumns: ['GstPct'],
      reportedTaxMap: {
        igst: 'IgstAmt',
        cgst: 'CgstAmt',
        sgst: 'SgstAmt',
        total: 'TotalTaxAmt'
      },
      ignoredColumns: ['ChannelNote']
    };

    // Staff & CA cannot create/edit templates (403)
    const staffCreate = await fetch(`${baseUrl}/api/mapping-templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-staff' },
      body: JSON.stringify(payload)
    });
    expect(staffCreate.status).toBe(403);

    const caCreate = await fetch(`${baseUrl}/api/mapping-templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-ca' },
      body: JSON.stringify(payload)
    });
    expect(caCreate.status).toBe(403);

    // Non-platform-admin owner cannot modify global system templates (403)
    const ownerSystemAttempt = await fetch(`${baseUrl}/api/mapping-templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({ ...payload, isSystem: true, businessId: null })
    });
    expect(ownerSystemAttempt.status).toBe(403);

    // Business owner creates v1 for their business
    const ownerCreate = await fetch(`${baseUrl}/api/mapping-templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify(payload)
    });
    expect(ownerCreate.status).toBe(201);
    const createdJson = await ownerCreate.json();
    expect(createdJson.template.version).toBe(1);
    customV1Id = createdJson.template.id;
  });

  it('triggers guided mapping with preview for unknown columns and never auto-guesses', async () => {
    // Unknown CSV sent to stateless /api/check-columns returns headers + 5 sample rows + needsGuidedMapping
    const unknownRes = await fetch(`${baseUrl}/api/check-columns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        csvText: CUSTOM_HEADERS_CSV,
        fileName: 'custom-unknown.csv',
        strictUnknownColumns: true
      })
    });
    expect(unknownRes.status).toBe(400);
    const unknownJson = await unknownRes.json();
    expect(unknownJson.error.needsGuidedMapping).toBe(true);
    expect(unknownJson.error.headers).toContain('TaxableAmt');
    expect(unknownJson.error.sampleRows[0].BillNo).toBe('SAMPLE-CUS-01');

    // Uploading custom CSV using AMAZON_IN_MTR v1 with strictUnknownColumns fails cleanly without guessing
    const strictUploadRes = await fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({
        csvText: CUSTOM_HEADERS_CSV,
        fileName: 'custom-unknown.csv',
        period: '2026-11',
        mappingTemplateId: SYSTEM_AMAZON_MTR_V1_ID,
        strictUnknownColumns: true
      })
    });
    expect(strictUploadRes.status).toBe(400);

    // Preview endpoint validates and shows parsed transactions before saving
    const previewRes = await fetch(`${baseUrl}/api/mapping-templates/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({
        csvText: CUSTOM_HEADERS_CSV,
        templateConfig: {
          businessId,
          marketplace: 'AMAZON_IN',
          templateKey: 'AMAZON_IN_CUSTOM',
          displayName: 'SAMPLE Custom Preview',
          fieldMap: {
            sellerGstin: { source: 'MerchantGSTIN', type: 'gstin' },
            invoiceNumber: { source: 'BillNo', type: 'string' },
            invoiceDate: { source: 'BillDate', type: 'date' },
            transactionType: { source: 'DocType', type: 'string' },
            hsnCode: { source: 'HSNCode', type: 'string' },
            shipFromStateCode: { source: 'OriginState', type: 'state' },
            placeOfSupplyCode: { source: 'DestState', type: 'state' },
            taxableValue: { source: 'TaxableAmt', type: 'number', defaultValue: null }
          },
          gstRateColumns: ['GstPct'],
          reportedTaxMap: { igst: 'IgstAmt', cgst: 'CgstAmt', sgst: 'SgstAmt', total: 'TotalTaxAmt' },
          ignoredColumns: ['ChannelNote']
        }
      })
    });
    expect(previewRes.status).toBe(200);
    const previewJson = await previewRes.json();
    expect(previewJson.previewTransactions[0].invoiceNumber).toBe('SAMPLE-CUS-01');
    expect(previewJson.previewTransactions[0].taxableValue).toBe(2000);
    expect(previewJson.previewTransactions[0].gstRate).toBe(18);
  });

  it('creates v2 when mapping changes, while old files with old template v1 still parse identically', async () => {
    // Upload old file using AMAZON_IN_MTR v1 -> pinned to v1
    const oldUpRes = await fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({
        csvText: STANDARD_AMAZON_CSV,
        fileName: 'amazon-v1.csv',
        period: '2026-11',
        mappingTemplateId: SYSTEM_AMAZON_MTR_V1_ID
      })
    });
    expect(oldUpRes.status).toBe(201);
    const oldRun = (await oldUpRes.json()).results[0].run;
    expect(oldRun.mapping_template_id).toBe(SYSTEM_AMAZON_MTR_V1_ID);
    expect(oldRun.mapping_template_version).toBe(1);

    // Owner updates AMAZON_IN_CUSTOM -> creates v2 without overwriting v1!
    const v2Create = await fetch(`${baseUrl}/api/mapping-templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({
        businessId,
        marketplace: 'AMAZON_IN',
        templateKey: 'AMAZON_IN_CUSTOM',
        displayName: 'SAMPLE Custom Marketplace CSV (v2 updated net column)',
        fieldMap: {
          sellerGstin: { source: 'MerchantGSTIN', type: 'gstin' },
          invoiceNumber: { source: 'BillNo', type: 'string' },
          invoiceDate: { source: 'BillDate', type: 'date' },
          transactionType: { source: 'DocType', type: 'string' },
          hsnCode: { source: 'HSNCode', type: 'string' },
          shipFromStateCode: { source: 'OriginState', type: 'state' },
          placeOfSupplyCode: { source: 'DestState', type: 'state' },
          taxableValue: { source: 'NetSalesValue', type: 'number', defaultValue: null }
        },
        gstRateColumns: ['GstPct'],
        reportedTaxMap: { igst: 'IgstAmt', cgst: 'CgstAmt', sgst: 'SgstAmt', total: 'TotalTaxAmt' },
        ignoredColumns: ['ChannelNote']
      })
    });
    expect(v2Create.status).toBe(201);
    const v2Json = await v2Create.json();
    expect(v2Json.template.version).toBe(2);
    customV2Id = v2Json.template.id;
    expect(customV2Id).not.toBe(customV1Id);

    // Platform admin creates AMAZON_IN_MTR v2 with different column name
    const sysV2Res = await fetch(`${baseUrl}/api/mapping-templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-admin' },
      body: JSON.stringify({
        isSystem: true,
        businessId: null,
        marketplace: 'AMAZON_IN',
        templateKey: 'AMAZON_IN_MTR',
        displayName: 'Amazon India MTR v2 (Renamed Net Column)',
        fieldMap: {
          sellerGstin: { source: 'Seller Gstin', type: 'gstin' },
          invoiceNumber: { source: 'Invoice Number', type: 'string' },
          invoiceDate: { source: 'Invoice Date', type: 'date' },
          transactionType: { source: 'Transaction Type', type: 'string' },
          hsnCode: { source: 'Hsn/sac', type: 'string' },
          shipFromStateCode: { source: 'Ship From State', type: 'state' },
          placeOfSupplyCode: { source: 'Ship To State', type: 'state' },
          taxableValue: { source: 'Net Taxable Gross', type: 'number', defaultValue: null }
        },
        gstRateColumns: ['Cgst Rate', 'Sgst Rate', 'Igst Rate'],
        reportedTaxMap: {
          igst: 'Igst Tax',
          cgst: 'Cgst Tax',
          sgst: 'Sgst Tax',
          total: 'Total Tax Amount'
        }
      })
    });
    expect(sysV2Res.status).toBe(201);
    expect((await sysV2Res.json()).template.version).toBe(2);

    // Old CSV using old AMAZON_IN_CUSTOM v1 (`TaxableAmt`) still parses identically!
    const customCsvDec = CUSTOM_HEADERS_CSV.replace('2026-11-06', '2026-12-06');
    const customV1Upload = await fetch(`${baseUrl}/api/businesses/${businessId}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({
        csvText: customCsvDec,
        fileName: 'custom-v1-report.csv',
        period: '2026-12',
        mappingTemplateId: customV1Id
      })
    });
    expect(customV1Upload.status).toBe(201);
    const customRun = (await customV1Upload.json()).results[0].run;
    expect(customRun.mapping_template_id).toBe(customV1Id);
    expect(customRun.mapping_template_version).toBe(1);
    expect(customRun.summaries_json.reportableTotals.taxableValue).toBe(2000);
    expect(customRun.summaries_json.reportableTotals.totalTax).toBe(360);

    // Same old file under AMAZON_IN_MTR v1 still parses identically even after system v2 exists!
    const biz2Res = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({
        legalName: 'SAMPLE Parity Business',
        gstins: [{ gstin: SAMPLE_SELLER_WB, isPrimary: true }]
      })
    });
    const biz2Id = (await biz2Res.json()).business.id;
    const oldParityRes = await fetch(`${baseUrl}/api/businesses/${biz2Id}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-owner' },
      body: JSON.stringify({
        csvText: STANDARD_AMAZON_CSV,
        fileName: 'amazon-v1.csv',
        period: '2026-11',
        mappingTemplateId: SYSTEM_AMAZON_MTR_V1_ID
      })
    });
    expect(oldParityRes.status).toBe(201);
    const parityRun = (await oldParityRes.json()).results[0].run;
    expect(parityRun.summaries_json.reportableTotals).toEqual(
      oldRun.summaries_json.reportableTotals
    );
  });
});
