import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { processBatch } from '../index.js';
import { parseCsvReport } from '../../backend/src/services/parser/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sampleCsvPath = path.resolve(
  __dirname,
  '../../backend/src/services/parser/__tests__/fixtures/sample-amazon-mtr.csv'
);

const csvBuffer = fs.readFileSync(sampleCsvPath);
const parsed = parseCsvReport(csvBuffer, { fileName: 'sample-amazon-mtr.csv' });

if (!parsed.ok) {
  console.error('Parser failed:', parsed.error);
  process.exit(1);
}

const batch = processBatch(parsed.transactions);

const fmt = (n) => (n === null || n === undefined ? 'N/A' : Number(n).toFixed(2));
const fmtTaxTriplet = (t) =>
  t ? `${fmt(t.cgst)}/${fmt(t.sgst)}/${fmt(t.igst)}` : 'N/A';

console.log(
  [
    'Row',
    'Invoice',
    'Cat(Supply)',
    'Taxable',
    'Rate',
    'Reported(C/S/I)',
    'Computed(C/S/I)',
    'Total',
    'Status',
    'Flags'
  ].join(' | ')
);
console.log('-'.repeat(130));

for (const tx of batch.transactions) {
  const { classification, calculatedTax, reportedTax, validation } = tx;
  const flags =
    validation.issues.map((i) => `${i.severity}:${i.code}`).join(', ') || 'NONE';

  console.log(
    [
      String(tx.rowIndex).padStart(2, ' '),
      (tx.invoiceNumber || '(blank)').padEnd(15, ' '),
      `${classification.gstCategory}(${classification.supplyType})`.padEnd(23, ' '),
      fmt(calculatedTax.taxableValue).padStart(9, ' '),
      `${tx.gstRate ?? 'N/A'}%`.padStart(4, ' '),
      fmtTaxTriplet(reportedTax).padStart(21, ' '),
      fmtTaxTriplet(calculatedTax).padStart(21, ' '),
      fmt(calculatedTax.invoiceTotal).padStart(9, ' '),
      validation.status.padEnd(7, ' '),
      flags
    ].join(' | ')
  );
}

console.log('\n=== SUMMARY ===');
console.log(JSON.stringify({
  statusCounts: batch.summaries.statusCounts,
  reportableTotals: batch.summaries.reportableTotals,
  reconciliation: batch.summaries.reconciliation
}, null, 2));
