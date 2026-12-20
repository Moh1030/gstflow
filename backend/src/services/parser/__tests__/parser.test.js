import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { processBatch } from '@gstflow/gst-engine';
import {
  parseCsvReport,
  detectReportType,
  parseIndianDate,
  parseIndianNumber
} from '../index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE_MTR_PATH = path.join(__dirname, 'fixtures', 'sample-amazon-mtr.csv');

const SAMPLE_MINIMAL_HEADER = [
  'Seller Gstin',
  'Invoice Number',
  'Invoice Date',
  'Transaction Type',
  'Hsn/sac',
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

describe('parser normalizers (SAMPLE inputs)', () => {
  it('parses Indian and standard number formats accurately', () => {
    expect(parseIndianNumber('1,00,000.00')).toBe(100000);
    expect(parseIndianNumber('₹12,34,567.89')).toBe(1234567.89);
    expect(parseIndianNumber('Rs. 1,180.50')).toBe(1180.5);
    expect(parseIndianNumber('(2,500.00)')).toBe(-2500);
    expect(parseIndianNumber('-₹1,000.00')).toBe(-1000);
    expect(parseIndianNumber('')).toBeNull();
    expect(Number.isNaN(parseIndianNumber('INVALID_NUM'))).toBe(true);
  });

  it('preserves full ISO timestamps with offsets and parses Indian DD-MM-YYYY / DD-MMM-YYYY dates', () => {
    expect(parseIndianDate('2026-11-02T10:15:30+00:00')).toBe('2026-11-02T10:15:30+00:00');
    expect(parseIndianDate('02-11-2026')).toBe('2026-11-02');
    expect(parseIndianDate('2/11/2026')).toBe('2026-11-02');
    expect(parseIndianDate('02-Nov-2026')).toBe('2026-11-02');
    expect(parseIndianDate('')).toBe('');
    // Invalid calendar date should remain un-coerced so gst-engine flags INVALID_INVOICE_DATE
    expect(parseIndianDate('30-02-2026')).toBe('30-02-2026');
  });
});

describe('parser edge cases and validation (SAMPLE CSV fixtures)', () => {
  it('rejects empty files and headers-only files with clear errors', () => {
    const emptyRes = parseCsvReport('   \r\n  ');
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.error.code).toBe('EMPTY_FILE');

    const headersOnlyRes = parseCsvReport(`${SAMPLE_MINIMAL_HEADER}\n`);
    expect(headersOnlyRes.ok).toBe(false);
    expect(headersOnlyRes.error.code).toBe('NO_DATA_ROWS');
  });

  it('rejects wrong file extensions and non-CSV MIME types', () => {
    const xlsxRes = parseCsvReport('dummy', { fileName: 'sample-report.xlsx' });
    expect(xlsxRes.ok).toBe(false);
    expect(xlsxRes.error.code).toBe('INVALID_FILE_TYPE');

    const pdfRes = parseCsvReport('dummy', {
      fileName: 'sample-report.csv',
      mimeType: 'application/pdf'
    });
    expect(pdfRes.ok).toBe(false);
    expect(pdfRes.error.code).toBe('INVALID_FILE_TYPE');
  });

  it('detects missing required columns and never guesses unrecognised columns', () => {
    // Missing 'Hsn/sac' and 'Ship To State' renamed to unrecognised 'Destination State'
    const badHeader = SAMPLE_MINIMAL_HEADER.replace('Hsn/sac,', '').replace(
      'Ship To State',
      'Destination State'
    );
    const badRow =
      '19ABCDE1234F1ZX,SAMPLE-INV-1,2026-11-02,Shipment,WEST BENGAL,WEST BENGAL,1000,9,9,0,90,90,0,180,,,';
    const res = parseCsvReport(`${badHeader}\n${badRow}`);

    expect(res.ok).toBe(false);
    expect(res.error.code).toBe('MISSING_REQUIRED_COLUMNS');
    expect(res.error.missingColumns).toEqual(expect.arrayContaining(['Hsn/sac', 'Ship To State']));
    expect(res.error.unrecognisedColumns).toContain('Destination State');
  });

  it('returns UNRECOGNISED_REPORT_FORMAT for completely unknown CSV headers', () => {
    const unknownCsv = 'ColA,ColB,ColC\n1,2,3';
    const res = parseCsvReport(unknownCsv);
    expect(res.ok).toBe(false);
    expect(res.error.code).toBe('UNRECOGNISED_REPORT_FORMAT');
  });

  it('rejects duplicate header columns cleanly', () => {
    const dupCsv = `${SAMPLE_MINIMAL_HEADER},Invoice Number\n` +
      '19ABCDE1234F1ZX,SAMPLE-INV-1,2026-11-02,Shipment,85183000,WEST BENGAL,WEST BENGAL,1000,9,9,0,90,90,0,180,,,,EXTRA';
    const res = parseCsvReport(dupCsv);
    expect(res.ok).toBe(false);
    expect(res.error.code).toBe('DUPLICATE_COLUMNS');
  });

  it('ignores extra unknown columns and skips blank rows cleanly', () => {
    const headerWithExtra = `${SAMPLE_MINIMAL_HEADER},Custom Marketplace Note`;
    const row1 =
      '19ABCDE1234F1ZX,SAMPLE-INV-100,02/11/2026,Shipment,85183000,WEST BENGAL,KARNATAKA,"1,00,000.00",0,0,18,0,0,"18,000.00","18,000.00",,,,SAMPLE NOTE';
    const blankCommaRow = ',,,,,,,,,,,,,,,,,,';
    const row2 =
      '19ABCDE1234F1ZX,SAMPLE-INV-100,20-11-2026,Refund,85183000,WEST BENGAL,KARNATAKA,-1000.00,0,0,18,0,0,-180.00,-180.00,,SAMPLE-CN-100,20-Nov-2026,RETURNED';

    const csv = `\uFEFF\n${headerWithExtra}\n${row1}\n\n${blankCommaRow}\n${row2}\n`;
    const res = parseCsvReport(csv, { fileName: 'sample.csv', mimeType: 'text/csv' });

    expect(res.ok).toBe(true);
    expect(res.meta.reportType).toBe('AMAZON_IN_MTR');
    expect(res.meta.totalParsedRows).toBe(2);
    expect(res.meta.skippedBlankRows).toBe(3); // 1 leading blank + 2 middle blank rows
    expect(res.meta.extraColumns).toEqual(['Custom Marketplace Note']);

    // Verify Indian number & date parsing + Credit Note mapping
    expect(res.transactions[0]).toMatchObject({
      invoiceNumber: 'SAMPLE-INV-100',
      invoiceDate: '2026-11-02',
      shipFromStateCode: '19',
      placeOfSupplyCode: '29',
      taxableValue: 100000,
      gstRate: 18,
      reportedTax: { igst: 18000, cgst: 0, sgst: 0, utgst: 0, cess: 0, total: 18000 }
    });

    expect(res.transactions[1]).toMatchObject({
      invoiceNumber: 'SAMPLE-CN-100',
      originalInvoiceNumber: 'SAMPLE-INV-100',
      invoiceDate: '2026-11-20',
      transactionType: 'Refund',
      taxableValue: -1000,
      gstRate: 18
    });
  });

  it('detects report type directly via detectReportType', () => {
    const detection = detectReportType(SAMPLE_MINIMAL_HEADER.split(','));
    expect(detection.ok).toBe(true);
    expect(detection.mapping.id).toBe('AMAZON_IN_MTR');
  });
});

describe('anonymized Amazon India SAMPLE report integration with gst-engine', () => {
  it('converts full ISO timestamps through parser -> gst-engine to IST (2026-11-30T20:00:00+00:00 -> 2026-12-01)', () => {
    const csv = `${SAMPLE_MINIMAL_HEADER}\n` +
      '19ABCDE1234F1ZX,SAMPLE-IST-DEC,2026-11-30T20:00:00+00:00,Shipment,85183000,WEST BENGAL,WEST BENGAL,1000.00,9.00,9.00,0.00,90.00,90.00,0.00,180.00,,,';

    const parsed = parseCsvReport(csv, { fileName: 'sample-ist-rollover.csv' });
    expect(parsed.ok).toBe(true);
    expect(parsed.transactions[0].invoiceDate).toBe('2026-11-30T20:00:00+00:00');

    const batch = processBatch(parsed.transactions);
    expect(batch.ok).toBe(true);
    const tx = batch.transactions[0];
    expect(tx.invoiceDate).toBe('2026-12-01');
    expect(tx.invoiceDate.slice(0, 7)).toBe('2026-12'); // December return period
    expect(tx.validation.status).toBe('VALID');
  });

  it('parses all 21 SAMPLE rows and feeds directly into gst-engine processBatch', () => {
    const csvBuffer = fs.readFileSync(SAMPLE_MTR_PATH);
    const parsed = parseCsvReport(csvBuffer, { fileName: 'sample-amazon-mtr.csv' });

    expect(parsed.ok).toBe(true);
    expect(parsed.meta.reportType).toBe('AMAZON_IN_MTR');
    expect(parsed.meta.totalParsedRows).toBe(21);
    expect(parsed.meta.extraColumns).toEqual([]);
    expect(parsed.meta.rowWarnings).toEqual([]);

    const batch = processBatch(parsed.transactions);
    expect(batch.ok).toBe(true);
    expect(batch.transactions).toHaveLength(21);
    expect(batch.summaries.reconciliation.isReconciled).toBe(true);

    // Check key sample scenarios in parsed + processed output
    const byInv = (inv) => batch.transactions.find((t) => t.invoiceNumber === inv);

    expect(byInv('SAMPLE-INV-0001').classification.gstCategory).toBe('B2CS');
    expect(byInv('SAMPLE-INV-0003').classification.gstCategory).toBe('B2B');
    expect(byInv('SAMPLE-INV-0007').validation.status).toBe('ERROR');
    expect(byInv('SAMPLE-INV-0008').validation.status).toBe('ERROR');
    expect(byInv('SAMPLE-INV-0009').validation.status).toBe('ERROR'); // Missing HSN
    expect(byInv('SAMPLE-INV-0010').validation.status).toBe('WARNING'); // Minority HSN rate (5% vs dominant 18%)
    expect(byInv('SAMPLE-INV-0012').validation.status).toBe('ERROR'); // Wrong tax split (CGST/SGST on interstate)
    expect(byInv('SAMPLE-CN-0001').classification.gstCategory).toBe('B2CS_REFUND');
    expect(byInv('SAMPLE-CN-0002').classification.gstCategory).toBe('CDNR');
    expect(byInv('SAMPLE-INV-0017').calculatedTax.taxableValue).toBe(1000);
    expect(byInv('SAMPLE-INV-0018').placeOfSupplyCode).toBe('21'); // Odisha
    expect(byInv('SAMPLE-INV-0019').classification.gstCategory).toBe('B2CL'); // > 250,000 interstate
    expect(byInv('SAMPLE-INV-0021').validation.status).toBe('WARNING');
    expect(byInv('SAMPLE-INV-0021').validation.issues.some((i) => i.code === 'SELLER_STATE_MISMATCH')).toBe(true);
  });
});
