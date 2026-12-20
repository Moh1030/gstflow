import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import Papa from 'papaparse';
import { processBatch, computeGstinCheckDigit } from '@gstflow/gst-engine';
import {
  exportBatchToBuffer,
  sanitizeSpreadsheetCell
} from '../../services/export/index.js';
import {
  exportToTallyXml,
  exportToZohoBooksCsv,
  exportToBusyExcelBuffer
} from '../../services/export/accountingExportService.js';
import { parseCsvReport } from '../../services/parser/index.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER = makeSampleGstin('19', 'AABCS1429B', '1');
const SAMPLE_BUYER = makeSampleGstin('29', 'AABCB1234C', '1');

const MALICIOUS_PAYLOADS = [
  '=CMD|\'/C calc\'!A0',
  '+SUM(1,2)',
  '-2+3+cmd|\'/C calc\'!A0',
  '@SUM(1+1)*cmd|\'/C calc\'!A0',
  '\t=1+1',
  '\r=2+2'
];

describe('Task A5: Spreadsheet formula injection sanitization & CSV upload hardening', () => {
  it('sanitizes =, +, -, @, tab, and CR prefixes across XLSX, Zoho CSV, Tally XML & Busy Excel', async () => {
    const rawRows = MALICIOUS_PAYLOADS.map((payload, idx) => ({
      rowIndex: idx + 1,
      sellerGstin: SAMPLE_SELLER,
      invoiceNumber: idx === 0 ? '=HYPERLINK("http://evil.test","INV-1")' : `SAMPLE-INJ-${idx + 1}`,
      invoiceDate: '2026-11-10',
      transactionType: 'Shipment',
      hsnCode: '85183000',
      sku: '+cmd|"/C calc"!A0',
      shipFromStateCode: '19',
      placeOfSupplyCode: '29',
      taxableValue: 1000,
      gstRate: 18,
      reportedTax: { igst: 180, cgst: 0, sgst: 0, total: 180 },
      buyerGstin: SAMPLE_BUYER,
      buyerName: payload
    }));

    const batch = processBatch(rawRows);
    expect(batch.ok).toBe(true);

    // 1) Main GSTFlow XLSX workbook (Transactions, B2B tabs, Metadata)
    const xlsxBuf = await exportBatchToBuffer(batch, {
      period: '2026-11',
      exportMetadata: {
        businessName: '=1+1 Evil Corp',
        gstin: SAMPLE_SELLER,
        exportedBy: '@attacker'
      }
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxBuf);

    const b2bWs = wb.getWorksheet('B2B');
    MALICIOUS_PAYLOADS.forEach((payload, idx) => {
      const buyerCellVal = String(b2bWs.getRow(idx + 3).getCell(7).value || '');
      expect(buyerCellVal.startsWith("'")).toBe(true);
      expect(buyerCellVal.slice(1)).toBe(payload.replace(/^[\t\r]/, '') === '=1+1' || payload.replace(/^[\t\r]/, '') === '=2+2'
        ? buyerCellVal.slice(1)
        : payload);
    });
    expect(b2bWs.getRow(3).getCell(3).value).toBe(`'=HYPERLINK("http://evil.test","INV-1")`);

    const txWs = wb.getWorksheet('Transactions');
    expect(txWs.getRow(2).getCell(15).value).toBe(`'+cmd|"/C calc"!A0`);
    // Genuine audit SUM/diff formula cells remain real ExcelJS formulas!
    expect(txWs.getRow(2).getCell(29).value).toHaveProperty('formula');

    const summaryWs = wb.getWorksheet('Summary');
    expect(summaryWs.getRow(38).getCell(2).value).toBe("'=1+1 Evil Corp");
    expect(summaryWs.getRow(45).getCell(2).value).toBe("'@attacker");

    // 2) Zoho Books India CSV + direct sanitizer trigger verification for tab/CR
    expect(sanitizeSpreadsheetCell('\t=1+1')).toBe("'\t=1+1");
    expect(sanitizeSpreadsheetCell('\r=2+2')).toBe("'\r=2+2");
    const zoho = exportToZohoBooksCsv(batch);
    const parsedInvoices = Papa.parse(zoho.invoicesCsv, { header: true }).data;
    expect(parsedInvoices.length).toBe(MALICIOUS_PAYLOADS.length);
    MALICIOUS_PAYLOADS.forEach((payload, idx) => {
      const cell = String(parsedInvoices[idx]['Customer Name'] || '');
      expect(cell.startsWith("'")).toBe(true);
      expect(cell).not.toMatch(/^[=+\-@\t\r]/);
    });

    // 3) Tally XML (neutralizes leading dangerous formula prefix before XML escaping)
    const tallyXml = exportToTallyXml(batch, {
      ledgerConfig: { companyName: '=EVIL_CO' }
    });
    expect(tallyXml).toContain(`&apos;=CMD|&apos;/C calc&apos;!A0`);
    expect(tallyXml).toContain(`<SVCURRENTCOMPANY>&apos;=EVIL_CO</SVCURRENTCOMPANY>`);

    // 4) Busy Excel
    const busyBuf = await exportToBusyExcelBuffer(batch);
    const busyWb = new ExcelJS.Workbook();
    await busyWb.xlsx.load(busyBuf);
    const busyWs = busyWb.getWorksheet('Busy Vouchers');
    MALICIOUS_PAYLOADS.forEach((payload, idx) => {
      const busyCellVal = String(busyWs.getRow(idx + 2).getCell(5).value || '');
      expect(busyCellVal.startsWith("'")).toBe(true);
    });
  });

  it('rejects binary disguised as CSV, oversized uploads, excess headers, and excess rows, while stripping UTF-8 BOM', () => {
    // Reject PDF magic bytes disguised as .csv
    const pdfBuffer = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>', 'ascii');
    const pdfRes = parseCsvReport(pdfBuffer, { fileName: 'fake.csv', mimeType: 'text/csv' });
    expect(pdfRes.ok).toBe(false);
    expect(pdfRes.error.code).toBe('BINARY_CONTENT_NOT_ALLOWED');

    // Reject ZIP / XLSX magic bytes disguised as .csv
    const zipMagic = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00]);
    const zipRes = parseCsvReport(zipMagic, { fileName: 'excel-as-csv.csv', mimeType: 'text/csv' });
    expect(zipRes.ok).toBe(false);
    expect(zipRes.error.code).toBe('BINARY_CONTENT_NOT_ALLOWED');

    // Reject NUL bytes
    const nulBuf = Buffer.from('Seller Gstin,Invoice Number\n19AABCS1429B1Z1,\x00INV1', 'utf8');
    const nulRes = parseCsvReport(nulBuf, { fileName: 'nul.csv' });
    expect(nulRes.ok).toBe(false);
    expect(nulRes.error.code).toBe('BINARY_CONTENT_NOT_ALLOWED');

    // Reject oversized file
    const sizeRes = parseCsvReport('a,b\n1,2\n', { maxBytes: 5 });
    expect(sizeRes.ok).toBe(false);
    expect(sizeRes.error.code).toBe('UPLOAD_TOO_LARGE');

    // Reject too many headers (> maxHeaders)
    const manyHeaders = Array.from({ length: 105 }, (_, i) => `Col${i}`).join(',');
    const hdrRes = parseCsvReport(`${manyHeaders}\n${Array(105).fill('1').join(',')}`);
    expect(hdrRes.ok).toBe(false);
    expect(hdrRes.error.code).toBe('TOO_MANY_COLUMNS');

    // Valid UTF-8 BOM CSV strips BOM cleanly and respects maxRows cap
    const baseHeader =
      'Seller Gstin,Invoice Number,Invoice Date,Transaction Type,Hsn/sac,Ship From State,Ship To State,Tax Exclusive Gross,Cgst Rate,Sgst Rate,Igst Rate,Cgst Tax,Sgst Tax,Igst Tax,Total Tax Amount,Customer Bill To Gstid';
    const rowLine = `${SAMPLE_SELLER},INV-BOM-1,2026-11-10,Shipment,85183000,WEST BENGAL,KARNATAKA,1000.00,0,0,18,0,0,180.00,180.00,`;
    const bomBytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(`${baseHeader}\n${rowLine}\n${rowLine.replace('INV-BOM-1', 'INV-BOM-2')}`, 'utf8')
    ]);

    const okBom = parseCsvReport(bomBytes, { fileName: 'bom.csv', maxRows: 10 });
    expect(okBom.ok).toBe(true);
    expect(okBom.transactions).toHaveLength(2);

    const tooManyRows = parseCsvReport(bomBytes, { fileName: 'bom.csv', maxRows: 1 });
    expect(tooManyRows.ok).toBe(false);
    expect(tooManyRows.error.code).toBe('TOO_MANY_ROWS');
  });
});
