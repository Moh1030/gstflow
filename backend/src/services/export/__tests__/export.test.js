import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { describe, it, expect } from 'vitest';
import { processBatch } from '@gstflow/gst-engine';
import { parseCsvReport } from '../../parser/index.js';
import {
  exportBatchToBuffer,
  DISCLAIMER_TEXT,
  PREP_TABLE_BANNER,
  INR_CURRENCY_FORMAT
} from '../index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE_CSV_PATH = path.resolve(
  __dirname,
  '../../parser/__tests__/fixtures/sample-amazon-mtr.csv'
);

function loadSampleBatch(limitRows = null) {
  const csvBuffer = fs.readFileSync(SAMPLE_CSV_PATH);
  const parsed = parseCsvReport(csvBuffer, { fileName: 'sample-amazon-mtr.csv' });
  expect(parsed.ok).toBe(true);
  const txs = limitRows ? parsed.transactions.slice(0, limitRows) : parsed.transactions;
  const batch = processBatch(txs);
  expect(batch.ok).toBe(true);
  return { parsed, batch };
}

async function readWorkbookFromBuffer(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  return wb;
}

function getFormulaResult(cell) {
  if (cell.value && typeof cell.value === 'object' && 'result' in cell.value) {
    return cell.value.result;
  }
  return cell.value;
}

describe('Excel export service (SAMPLE batch)', () => {
  it('exports workbook with expected sheets, formulas, formatting, and zero excluded rows in reportable tabs', async () => {
    const { parsed, batch } = loadSampleBatch();
    const buffer = await exportBatchToBuffer(batch, { reportMeta: parsed.meta });
    const wb = await readWorkbookFromBuffer(buffer);

    const sheetNames = wb.worksheets.map((ws) => ws.name);
    expect(sheetNames).toEqual([
      'Summary',
      'Transactions',
      'B2B',
      'B2CS',
      'B2CL',
      'CDNR',
      'HSN Summary',
      'State Summary',
      'Tax-Rate Summary',
      'Errors & Warnings',
      'Excluded',
      'Assumptions'
    ]);
    // CDNUR has 0 rows in sample-amazon-mtr.csv so it must not be created
    expect(sheetNames).not.toContain('CDNUR');

    // 1. Summary sheet disclaimer, formulas, and totals equal engine reportable totals
    const summary = wb.getWorksheet('Summary');
    expect(summary.getCell('A2').value).toBe(DISCLAIMER_TEXT);

    // Reportable totals (21-row sample including SAMPLE-INV-0021)
    expect(summary.getCell('B17').value.formula).toContain('SUMIF(');
    expect(getFormulaResult(summary.getCell('B17'))).toBe(batch.summaries.reportableTotals.taxableValue); // 312100
    expect(getFormulaResult(summary.getCell('B18'))).toBe(batch.summaries.reportableTotals.igst); // 55386
    expect(getFormulaResult(summary.getCell('B19'))).toBe(batch.summaries.reportableTotals.cgst); // 245
    expect(getFormulaResult(summary.getCell('B20'))).toBe(batch.summaries.reportableTotals.sgst); // 245
    expect(getFormulaResult(summary.getCell('B23'))).toBe(batch.summaries.reportableTotals.totalTax); // 55876
    expect(getFormulaResult(summary.getCell('B24'))).toBe(batch.summaries.reportableTotals.invoiceTotal); // 367976
    expect(summary.getCell('B17').numFmt).toBe(INR_CURRENCY_FORMAT);
    expect(getFormulaResult(summary.getCell('B34'))).toBe('RECONCILED');

    // Reconciliation check: verify Excel formulas and exact Source - Reportable - Excluded = 0
    expect(summary.getCell('B31').value.formula).toBe('B28-B29-B30');
    expect(summary.getCell('C31').value.formula).toBe('C28-C29-C30');
    const srcTaxable = getFormulaResult(summary.getCell('B28'));
    const repTaxable = getFormulaResult(summary.getCell('B29'));
    const excTaxable = getFormulaResult(summary.getCell('B30'));
    expect(srcTaxable - repTaxable - excTaxable).toBe(0);

    const srcTax = getFormulaResult(summary.getCell('C28'));
    const repTax = getFormulaResult(summary.getCell('C29'));
    const excTax = getFormulaResult(summary.getCell('C30'));
    expect(srcTax - repTax - excTax).toBe(0);

    // 2. Transactions sheet frozen header, filter, and highlighting
    const txSheet = wb.getWorksheet('Transactions');
    expect(txSheet.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    expect(txSheet.autoFilter).toBeTruthy();

    // Row 12 in CSV (row 12 in tx list, Excel row 13) is SAMPLE-INV-0012 (ERROR -> red fill)
    const errRow = txSheet.getRow(13);
    expect(errRow.getCell(2).value).toBe('ERROR');
    expect(errRow.getCell(1).fill.fgColor.argb).toBe('FFFEE2E2');

    // Row 11 in CSV (row 10 in tx list, Excel row 11) is SAMPLE-INV-0010 (WARNING -> yellow fill)
    const warnRow = txSheet.getRow(11);
    expect(warnRow.getCell(2).value).toBe('WARNING');
    expect(warnRow.getCell(1).fill.fgColor.argb).toBe('FFFEF9C3');

    // 3. Preparation table banners & exclusion checks on category tabs
    const excludedInvoices = new Set([
      'SAMPLE-INV-0007',
      'SAMPLE-INV-0008',
      'SAMPLE-INV-0009',
      'SAMPLE-INV-0012',
      'SAMPLE-INV-0016'
    ]);

    let categoryRowCount = 0;
    for (const catTab of ['B2B', 'B2CS', 'B2CL', 'CDNR']) {
      const ws = wb.getWorksheet(catTab);
      expect(ws.getCell('A1').value).toBe(PREP_TABLE_BANNER);
      for (let r = 3; r < ws.rowCount; r += 1) {
        const inv = ws.getRow(r).getCell(3).value;
        const rowNum = ws.getRow(r).getCell(1).value;
        expect(excludedInvoices.has(inv)).toBe(false);
        // Row 12 (duplicate SAMPLE-INV-0002) must NOT appear in B2CS
        expect(rowNum).not.toBe(12);
        // Blank-invoice Cancel (16) and FreeReplacement (21) must NOT appear
        expect(inv).not.toBe('');
        categoryRowCount += 1;
      }
    }
    expect(categoryRowCount).toBe(13);

    // 4. Excluded sheet holds all 8 non-reportable rows
    const excludedSheet = wb.getWorksheet('Excluded');
    // Row 1 header, rows 2..9 = 8 excluded rows, row 10 = Total
    expect(excludedSheet.rowCount).toBe(10);

    // 5. Errors & Warnings sheet contains flags
    const flagsSheet = wb.getWorksheet('Errors & Warnings');
    expect(flagsSheet.rowCount).toBeGreaterThan(1);

    // 6. Assumptions sheet loads CA checklist items
    const assumptionsSheet = wb.getWorksheet('Assumptions');
    expect(assumptionsSheet.rowCount).toBeGreaterThanOrEqual(21); // 1 header + 20 checklist items
  });

  it('matches exact 311100 / 55206 / 245 / 245 reportable totals for the original 20-row SAMPLE subset', async () => {
    const { parsed, batch } = loadSampleBatch(20);
    expect(batch.summaries.reportableTotals).toMatchObject({
      taxableValue: 311100,
      igst: 55206,
      cgst: 245,
      sgst: 245
    });

    const buffer = await exportBatchToBuffer(batch, { reportMeta: parsed.meta });
    const wb = await readWorkbookFromBuffer(buffer);
    const summary = wb.getWorksheet('Summary');

    expect(getFormulaResult(summary.getCell('B17'))).toBe(311100);
    expect(getFormulaResult(summary.getCell('B18'))).toBe(55206);
    expect(getFormulaResult(summary.getCell('B19'))).toBe(245);
    expect(getFormulaResult(summary.getCell('B20'))).toBe(245);

    const hsnSheet = wb.getWorksheet('HSN Summary');
    const hsnTotalRow = hsnSheet.getRow(hsnSheet.rowCount);
    expect(getFormulaResult(hsnTotalRow.getCell(4))).toBe(311100);
    expect(getFormulaResult(hsnTotalRow.getCell(5))).toBe(55206);
    expect(getFormulaResult(hsnTotalRow.getCell(6))).toBe(245);
    expect(getFormulaResult(hsnTotalRow.getCell(7))).toBe(245);
  });
});
