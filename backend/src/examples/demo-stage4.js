import { computeGstinCheckDigit } from '@gstflow/gst-engine';
import ExcelJS from 'exceljs';
import { createApp } from '../app.js';
import { createInMemoryRlsStore } from '../db/inMemoryRlsStore.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER = makeSampleGstin('19', 'AABCS1429B', '1');

const CSV_HEADER = [
  'Seller Gstin',
  'Invoice Number',
  'Invoice Date',
  'Transaction Type',
  'Hsn/sac',
  'Sku',
  'Ship From State',
  'Ship To State',
  'Tax Exclusive Gross',
  'Cgst Rate',
  'Sgst Rate',
  'Igst Rate',
  'Cgst Tax',
  'Sgst Tax',
  'Igst Tax',
  'Total Tax Amount',
  'Customer Bill To Gstid',
  'Credit Note No',
  'Credit Note Date'
].join(',');

const SAMPLE_CSV = [
  CSV_HEADER,
  `${SAMPLE_SELLER},SAMPLE-B2CS-150K,2026-11-10T10:00:00+00:00,Shipment,85183000,SKU-1,WEST BENGAL,KARNATAKA,150000.00,0.00,0.00,18.00,0.00,0.00,27000.00,27000.00,,,`,
  `${SAMPLE_SELLER},SAMPLE-WARN-02,2026-11-12T10:00:00+00:00,Shipment,85183000,SKU-2,WEST BENGAL,WEST BENGAL,1000.00,9.00,9.00,0.00,91.00,91.00,0.00,182.00,,,`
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
    console.log('=== GSTFlow Stage 4 Demo (Approval, Export Metadata & Rules Versioning) ===');

    const bizRes = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({
        legalName: 'SAMPLE Demo Enterprises',
        gstins: [{ gstin: SAMPLE_SELLER, isPrimary: true }]
      })
    });
    const { business } = await bizRes.json();

    const upRes = await fetch(`${baseUrl}/api/businesses/${business.id}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({ csvText: SAMPLE_CSV, fileName: 'sample-stage4-demo.csv', period: '2026-11' })
    });
    const upJson = await upRes.json();
    const run = upJson.results[0].run;
    console.log(
      `1. Uploaded sample run ${run.id} | rules_version=${run.rules_version} | warnings=${run.counts_json.warning} | approval_status=${run.approval_status}`
    );

    const blockedRes = await fetch(
      `${baseUrl}/api/businesses/${business.id}/runs/${run.id}/export`,
      { method: 'POST', headers: { Authorization: 'Bearer owner' } }
    );
    const blockedJson = await blockedRes.json();
    console.log(`2. Export before owner review -> HTTP ${blockedRes.status} (${blockedJson.error.code})`);

    const reviewRes = await fetch(
      `${baseUrl}/api/businesses/${business.id}/runs/${run.id}/review`,
      { method: 'POST', headers: { Authorization: 'Bearer owner' } }
    );
    const reviewJson = await reviewRes.json();
    console.log(`3. Owner marked Reviewed -> approval_status=${reviewJson.run.approval_status}`);

    const export1 = await fetch(
      `${baseUrl}/api/businesses/${business.id}/runs/${run.id}/export`,
      { method: 'POST', headers: { Authorization: 'Bearer owner' } }
    );
    const checksum1 = export1.headers.get('X-Export-Checksum');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await export1.arrayBuffer()));
    const summaryWs = wb.getWorksheet('Summary');
    console.log(`4. First export -> HTTP ${export1.status} | Checksum=${checksum1}`);
    console.log(`   Summary Row 42 (Engine Version): ${summaryWs.getRow(42).getCell(2).value}`);
    console.log(`   Summary Row 43 (Rules Version):  ${summaryWs.getRow(43).getCell(2).value}`);
    console.log(`   Summary Row 46 (Checksum):       ${summaryWs.getRow(46).getCell(2).value}`);

    await fetch(`${baseUrl}/api/rules/versions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({
        versionId: 'RULES_2026_12_B2CL_1L',
        description: 'SAMPLE lower B2CL threshold rule for comparison',
        validFrom: '2026-12-01',
        allowedRates: [0, 5, 12, 18, 28],
        b2clThresholdInr: 100000,
        taxComparisonToleranceInr: 0.01,
        hsnRateTable: []
      })
    });

    const rerunPinned = await fetch(
      `${baseUrl}/api/businesses/${business.id}/runs/${run.id}/rerun`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' }, body: '{}' }
    );
    const rerunPinnedJson = await rerunPinned.json();
    console.log(
      `5. Created RULES_2026_12_B2CL_1L; pinned rerun used rules_version=${rerunPinnedJson.run.rules_version} with identical totalTax=${rerunPinnedJson.run.summaries_json.reportableTotals.totalTax}`
    );

    const export2 = await fetch(
      `${baseUrl}/api/businesses/${business.id}/runs/${run.id}/export`,
      { method: 'POST', headers: { Authorization: 'Bearer owner' } }
    );
    console.log(
      `6. Re-export original run checksum === checksum1: ${export2.headers.get('X-Export-Checksum') === checksum1}`
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

runDemo().catch((err) => {
  console.error(err);
  process.exit(1);
});
