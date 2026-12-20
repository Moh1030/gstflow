import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { processBatch } from '@gstflow/gst-engine';
import { parseCsvReport } from '../../parser/index.js';
import { exportBatchToFile } from '../index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sampleCsvPath = path.resolve(__dirname, '../../parser/__tests__/fixtures/sample-amazon-mtr.csv');
const outputXlsxPath = path.resolve(__dirname, 'gstflow-sample-export.xlsx');

const csvBuffer = fs.readFileSync(sampleCsvPath);
const parsed = parseCsvReport(csvBuffer, { fileName: 'sample-amazon-mtr.csv' });

if (!parsed.ok) {
  throw new Error(`Sample CSV parsing failed: ${parsed.error?.code || 'UNKNOWN'}`);
}

const batch = processBatch(parsed.transactions);
const result = await exportBatchToFile(batch, outputXlsxPath, {
  reportMeta: parsed.meta
});

console.log('Export generated:', result.outputPath);
console.log('Sheets:', result.sheetNames.join(', '));
console.log('Reportable totals:', JSON.stringify(result.reportableTotals));
