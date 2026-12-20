import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { processBatch } from '@gstflow/gst-engine';
import { parseCsvReport } from '../index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sampleCsvPath = path.resolve(__dirname, '../__tests__/fixtures/sample-amazon-mtr.csv');

const csvBuffer = fs.readFileSync(sampleCsvPath);
const parsed = parseCsvReport(csvBuffer, { fileName: 'sample-amazon-mtr.csv' });

console.log('=== PARSER META ===');
console.log(JSON.stringify(parsed.meta, null, 2));

if (!parsed.ok) {
  console.error('Parser failed:', parsed.error);
  process.exit(1);
}

const batch = processBatch(parsed.transactions);

console.log('\n=== PARSED & ENGINE-PROCESSED TRANSACTIONS (20 ROWS) ===');
for (const tx of batch.transactions) {
  const { classification, calculatedTax, validation } = tx;
  const issueList = validation.issues.map((i) => `${i.severity}:${i.code}`).join(', ') || 'NONE';
  console.log(
    [
      `Row ${String(tx.rowIndex).padStart(2, ' ')}`,
      `Inv=${tx.invoiceNumber || '(blank)'}`,
      tx.originalInvoiceNumber ? `Orig=${tx.originalInvoiceNumber}` : null,
      `Date=${tx.invoiceDate || '(blank)'}`,
      `Type=${tx.rawTransactionType}->${tx.transactionType}`,
      `Route=${tx.shipFromStateCode || '?'}->${tx.placeOfSupplyCode || '?'}`,
      `Cat=${classification.gstCategory}(${classification.supplyType})`,
      `Taxable=${calculatedTax.taxableValue ?? 'N/A'}`,
      `Rate=${tx.gstRate ?? 'N/A'}%`,
      `IGST=${calculatedTax.igst ?? 'N/A'}`,
      `CGST=${calculatedTax.cgst ?? 'N/A'}`,
      `SGST=${calculatedTax.sgst ?? 'N/A'}`,
      `Total=${calculatedTax.invoiceTotal ?? 'N/A'}`,
      `Status=${validation.status}`,
      `Flags=[${issueList}]`
    ]
      .filter(Boolean)
      .join(' | ')
  );
}

console.log('\n=== GSTR-1 SUMMARY & RECONCILIATION ===');
console.log(JSON.stringify(batch.summaries, null, 2));
