import { computeGstinCheckDigit } from '@gstflow/gst-engine';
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
  'Customer Bill To Gstid'
].join(',');

const NOV_CSV = [
  CSV_HEADER,
  `${SAMPLE_SELLER},SAMPLE-INV-0001,2026-11-05,Shipment,85183000,SKU-AUDIO,WEST BENGAL,KARNATAKA,10000.00,0,0,18,0,0,1800.00,1800.00,`
].join('\n');

const DEC_CSV = [
  CSV_HEADER,
  `${SAMPLE_SELLER},SAMPLE-INV-0010,2026-12-01,Shipment,85183000,SKU-AUDIO,WEST BENGAL,WEST BENGAL,1000.00,6,6,0,60.00,60.00,0,120.00,`,
  `${SAMPLE_SELLER},SAMPLE-INV-0011,2026-12-02,Shipment,85183000,SKU-AUDIO,WEST BENGAL,WEST BENGAL,1000.00,6,6,0,60.00,60.00,0,120.00,`,
  `${SAMPLE_SELLER},SAMPLE-INV-0014,2026-12-04,Shipment,61091000,SKU-JACKET,WEST BENGAL,KARNATAKA,120000.00,0,0,5,0,0,6000.00,6000.00,`,
  `${SAMPLE_SELLER},SAMPLE-CN-0001,2026-12-09,Refund,61091000,SKU-JACKET,WEST BENGAL,KARNATAKA,-24000.00,0,0,5,0,0,-1200.00,-1200.00,`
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
    console.log('=== GSTFlow Stage 6 Demo (Month Comparison & Anomaly Checks) ===');

    const bizRes = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({
        legalName: 'SAMPLE Analytics Traders',
        gstins: [{ gstin: SAMPLE_SELLER, isPrimary: true }]
      })
    });
    const { business } = await bizRes.json();

    const upNov = await fetch(`${baseUrl}/api/businesses/${business.id}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({ csvText: NOV_CSV, fileName: 'nov.csv', period: '2026-11' })
    });
    const novRunId = (await upNov.json()).results[0].run.id;

    const upDec = await fetch(`${baseUrl}/api/businesses/${business.id}/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({ csvText: DEC_CSV, fileName: 'dec.csv', period: '2026-12' })
    });
    const decRunId = (await upDec.json()).results[0].run.id;

    const cmpRes = await fetch(
      `${baseUrl}/api/businesses/${business.id}/compare-months?baseRunId=${novRunId}&targetRunId=${decRunId}`,
      { headers: { Authorization: 'Bearer owner' } }
    );
    const { comparison, anomalies } = await cmpRes.json();

    console.log(
      `1. MoM 2026-11 -> 2026-12 | Taxable delta: +${comparison.overall.taxableValue.delta} | Tax delta: +${comparison.overall.totalTax.delta} | Credit notes: ${comparison.overall.creditNoteAmount.current}`
    );
    console.log(
      `2. Top SKU contributor: ${comparison.topContributingSkus[0].sku} (delta=${comparison.topContributingSkus[0].deltaTaxable})`
    );
    console.log(`3. Detected ${anomalies.warningCount} deterministic WARNING(s):`);
    for (const a of anomalies.anomalies) {
      console.log(`   - [${a.severity}] ${a.code}: ${a.message}`);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

runDemo().catch((err) => {
  console.error(err);
  process.exit(1);
});
