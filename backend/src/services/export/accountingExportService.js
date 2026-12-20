import ExcelJS from 'exceljs';
import Papa from 'papaparse';
import { round2 } from '@gstflow/gst-engine';
import { buildZipBuffer } from '../share/caPackService.js';
import {
  sanitizeSpreadsheetCell,
  sanitizeRowValues,
  sanitizeSpreadsheetRow
} from './spreadsheetSanitizer.js';

/**
 * 2-digit GST numeric state code -> 2-letter India alpha code used by Zoho Books India POS.
 * Note: UTs 26 (DNH&DD), 38 (Ladakh), 97 (Other Territory) should be confirmed against live Zoho org.
 */
export const GST_TO_ALPHA_STATE = Object.freeze({
  '01': 'JK',
  '02': 'HP',
  '03': 'PB',
  '04': 'CH',
  '05': 'UK',
  '06': 'HR',
  '07': 'DL',
  '08': 'RJ',
  '09': 'UP',
  '10': 'BR',
  '11': 'SK',
  '12': 'AR',
  '13': 'NL',
  '14': 'MN',
  '15': 'MZ',
  '16': 'TR',
  '17': 'ML',
  '18': 'AS',
  '19': 'WB',
  '20': 'JH',
  '21': 'OR',
  '22': 'CG',
  '23': 'MP',
  '24': 'GJ',
  '25': 'DD',
  '26': 'DD',
  '27': 'MH',
  '28': 'AP',
  '29': 'KA',
  '30': 'GA',
  '31': 'LD',
  '32': 'KL',
  '33': 'TN',
  '34': 'PY',
  '35': 'AN',
  '36': 'TS',
  '37': 'AP',
  '38': 'LA',
  '97': 'OT'
});

export const DEFAULT_ACCOUNTING_LEDGER_CONFIG = Object.freeze({
  companyName: 'GSTFlow Seller Company',
  salesLedger: 'Amazon GST Sales',
  creditNoteLedger: 'Amazon Sales Return',
  b2cPartyLedger: 'Amazon B2C Customer',
  cgstLedger: 'Output CGST',
  sgstLedger: 'Output SGST',
  igstLedger: 'Output IGST',
  utgstLedger: 'Output UTGST',
  cessLedger: 'Output Cess'
});

function isTxReportable(tx) {
  const cat = tx?.classification?.gstCategory;
  const calc = tx?.calculatedTax;
  return (
    tx?.validation?.status !== 'ERROR' &&
    cat !== 'CANCELLED' &&
    cat !== 'NEEDS_REVIEW' &&
    Boolean(calc && calc.totalTax !== null && calc.taxableValue !== null)
  );
}

function escapeXml(val) {
  return String(sanitizeSpreadsheetCell(val) ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toTallyDate(isoDate) {
  const clean = String(isoDate || '').slice(0, 10).replace(/-/g, '');
  return /^\d{8}$/.test(clean) ? clean : '';
}

function resolvePartyName(tx, cfg) {
  if (tx.buyerGstin) {
    return (tx.buyerName && tx.buyerName.trim()) || `B2B ${tx.buyerGstin}`;
  }
  return cfg.b2cPartyLedger;
}

/**
 * Exports reportable gst-engine transactions as a TallyPrime XML Voucher Import envelope.
 */
export function exportToTallyXml(batchResult, options = {}) {
  const cfg = { ...DEFAULT_ACCOUNTING_LEDGER_CONFIG, ...(options.ledgerConfig || {}) };
  const rows = (batchResult?.transactions || []).filter(isTxReportable);

  const vouchersXml = rows
    .map((tx) => {
      const calc = tx.calculatedTax || {};
      const isCreditNote = tx.transactionType === 'CREDIT_NOTE';
      const vchType = isCreditNote ? 'Credit Note' : 'Sales';
      const partyName = resolvePartyName(tx, cfg);
      const revLedger = isCreditNote ? cfg.creditNoteLedger : cfg.salesLedger;

      const taxable = round2(Math.abs(Number(calc.taxableValue || 0)));
      const igst = round2(Math.abs(Number(calc.igst || 0)));
      const cgst = round2(Math.abs(Number(calc.cgst || 0)));
      const sgst = round2(Math.abs(Number(calc.sgst || 0)));
      const utgst = round2(Math.abs(Number(calc.utgst || 0)));
      const cess = round2(Math.abs(Number(calc.cess || 0)));
      const invTotal = round2(Math.abs(Number(calc.invoiceTotal || 0)));

      // Tally XML convention: Debit balances are negative (ISDEEMEDPOSITIVE=Yes), Credits positive (No)
      const partySign = isCreditNote ? 1 : -1;
      const partyPositive = isCreditNote ? 'No' : 'Yes';
      const revSign = isCreditNote ? -1 : 1;
      const revPositive = isCreditNote ? 'Yes' : 'No';

      const taxEntries = [
        [cfg.cgstLedger, cgst],
        [cfg.sgstLedger, sgst],
        [cfg.igstLedger, igst],
        [cfg.utgstLedger, utgst],
        [cfg.cessLedger, cess]
      ]
        .filter(([, amt]) => amt > 0)
        .map(
          ([ledger, amt]) => `
          <ALLLEDGERENTRIES.LIST>
            <LEDGERNAME>${escapeXml(ledger)}</LEDGERNAME>
            <ISDEEMEDPOSITIVE>${revPositive}</ISDEEMEDPOSITIVE>
            <AMOUNT>${(revSign * amt).toFixed(2)}</AMOUNT>
          </ALLLEDGERENTRIES.LIST>`
        )
        .join('');

      const refTag =
        isCreditNote && tx.originalInvoiceNumber
          ? `<REFERENCE>${escapeXml(tx.originalInvoiceNumber)}</REFERENCE>`
          : '';

      return `
      <TALLYMESSAGE xmlns:UDF="TallyUDF">
        <VOUCHER REMOTEID="" VCHTYPE="${escapeXml(vchType)}" ACTION="Create">
          <DATE>${toTallyDate(tx.invoiceDate)}</DATE>
          <VOUCHERTYPENAME>${escapeXml(vchType)}</VOUCHERTYPENAME>
          <VOUCHERNUMBER>${escapeXml(tx.invoiceNumber)}</VOUCHERNUMBER>
          ${refTag}
          <PARTYLEDGERNAME>${escapeXml(partyName)}</PARTYLEDGERNAME>
          <PARTYMAILINGNAME>${escapeXml(partyName)}</PARTYMAILINGNAME>
          ${tx.buyerGstin ? `<PARTYGSTIN>${escapeXml(tx.buyerGstin)}</PARTYGSTIN>` : ''}
          <PLACEOFSUPPLY>${escapeXml(tx.placeOfSupplyCode || '')}</PLACEOFSUPPLY>
          <NARRATION>${escapeXml(`GSTFlow ${tx.classification?.gstCategory || ''} | HSN ${tx.hsnCode || ''}`)}</NARRATION>
          <ALLLEDGERENTRIES.LIST>
            <LEDGERNAME>${escapeXml(partyName)}</LEDGERNAME>
            <ISDEEMEDPOSITIVE>${partyPositive}</ISDEEMEDPOSITIVE>
            <AMOUNT>${(partySign * invTotal).toFixed(2)}</AMOUNT>
          </ALLLEDGERENTRIES.LIST>
          <ALLLEDGERENTRIES.LIST>
            <LEDGERNAME>${escapeXml(revLedger)}</LEDGERNAME>
            <ISDEEMEDPOSITIVE>${revPositive}</ISDEEMEDPOSITIVE>
            <AMOUNT>${(revSign * taxable).toFixed(2)}</AMOUNT>
          </ALLLEDGERENTRIES.LIST>${taxEntries}
        </VOUCHER>
      </TALLYMESSAGE>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Import</TALLYREQUEST>
    <TYPE>Data</TYPE>
    <ID>Vouchers</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        <SVCURRENTCOMPANY>${escapeXml(cfg.companyName)}</SVCURRENTCOMPANY>
      </STATICVARIABLES>
    </DESC>
    <DATA>
${vouchersXml}
    </DATA>
  </BODY>
</ENVELOPE>
`;
}

/**
 * Exports reportable gst-engine transactions into Zoho Books India CSV format
 * (separate Invoices and Credit Notes CSVs bundled in a .zip archive).
 */
export function exportToZohoBooksCsv(batchResult, options = {}) {
  const cfg = { ...DEFAULT_ACCOUNTING_LEDGER_CONFIG, ...(options.ledgerConfig || {}) };
  const rows = (batchResult?.transactions || []).filter(isTxReportable);

  const invoiceRows = [];
  const creditNoteRows = [];

  for (const tx of rows) {
    const calc = tx.calculatedTax || {};
    const gstTreatment = tx.buyerGstin ? 'business_registered_regular' : 'consumer';
    const posAlpha = GST_TO_ALPHA_STATE[tx.placeOfSupplyCode] || tx.placeOfSupplyCode || '';
    const rateNum = round2(Number(tx.gstRate || 0));
    const taxName = `${tx.classification?.supplyType === 'INTERSTATE' ? 'IGST' : 'GST'}${rateNum}`;
    const customerName = resolvePartyName(tx, cfg);
    const itemName = tx.sku || (tx.hsnCode ? `SKU-${tx.hsnCode}` : 'Marketplace Item');
    const qty = Number(tx.quantity || 1) > 0 ? Number(tx.quantity || 1) : 1;
    const taxableAbs = round2(Math.abs(Number(calc.taxableValue || 0)));
    const unitRate = round2(taxableAbs / qty);

    if (tx.transactionType === 'CREDIT_NOTE') {
      creditNoteRows.push(
        sanitizeSpreadsheetRow({
          'Credit Note Number': tx.invoiceNumber,
          'Credit Note Date': tx.invoiceDate,
          'Reference Invoice': tx.originalInvoiceNumber || '',
          'Customer Name': customerName,
          'GST Treatment': gstTreatment,
          'Place of Supply': posAlpha,
          'Customer GSTIN': tx.buyerGstin || '',
          'Item Name': itemName,
          'HSN/SAC': tx.hsnCode || '',
          Quantity: qty,
          Rate: unitRate.toFixed(2),
          'Tax Name': taxName,
          'Tax %': rateNum
        })
      );
    } else {
      invoiceRows.push(
        sanitizeSpreadsheetRow({
          'Invoice Number': tx.invoiceNumber,
          'Invoice Date': tx.invoiceDate,
          'Customer Name': customerName,
          'GST Treatment': gstTreatment,
          'Place of Supply': posAlpha,
          'Customer GSTIN': tx.buyerGstin || '',
          'Item Name': itemName,
          'HSN/SAC': tx.hsnCode || '',
          Quantity: qty,
          Rate: unitRate.toFixed(2),
          'Tax Name': taxName,
          'Tax %': rateNum
        })
      );
    }
  }

  const invoicesCsv = Papa.unparse(invoiceRows, {
    columns: [
      'Invoice Number',
      'Invoice Date',
      'Customer Name',
      'GST Treatment',
      'Place of Supply',
      'Customer GSTIN',
      'Item Name',
      'HSN/SAC',
      'Quantity',
      'Rate',
      'Tax Name',
      'Tax %'
    ]
  });

  const creditNotesCsv = Papa.unparse(creditNoteRows, {
    columns: [
      'Credit Note Number',
      'Credit Note Date',
      'Reference Invoice',
      'Customer Name',
      'GST Treatment',
      'Place of Supply',
      'Customer GSTIN',
      'Item Name',
      'HSN/SAC',
      'Quantity',
      'Rate',
      'Tax Name',
      'Tax %'
    ]
  });

  const zipBuffer = buildZipBuffer([
    { name: 'zoho-invoices.csv', content: invoicesCsv },
    { name: 'zoho-credit-notes.csv', content: creditNotesCsv }
  ]);

  return {
    invoicesCsv,
    creditNotesCsv,
    invoiceCount: invoiceRows.length,
    creditNoteCount: creditNoteRows.length,
    zipBuffer
  };
}

/**
 * Exports reportable transactions to a Busy-compatible structured Excel workbook
 * ready for Busy's "Import Vouchers from Excel -> Configure Format" (.FMT).
 */
export async function exportToBusyExcelBuffer(batchResult, options = {}) {
  const cfg = { ...DEFAULT_ACCOUNTING_LEDGER_CONFIG, ...(options.ledgerConfig || {}) };
  const rows = (batchResult?.transactions || []).filter(isTxReportable);

  const wb = new ExcelJS.Workbook();
  wb.creator = 'GSTFlow (Busy Export Beta)';
  const ws = wb.addWorksheet('Busy Vouchers');

  ws.addRow([
    'Voucher Date',
    'Voucher Number',
    'Voucher Type',
    'Sale Type',
    'Party Name',
    'Buyer GSTIN',
    'Place of Supply',
    'HSN/SAC',
    'SKU',
    'Taxable Value',
    'GST Rate (%)',
    'CGST',
    'SGST',
    'IGST',
    'UTGST',
    'Cess',
    'Invoice Total'
  ]);

  for (const tx of rows) {
    const calc = tx.calculatedTax || {};
    const rate = round2(Number(tx.gstRate || 0));
    const isInterstate = tx.classification?.supplyType === 'INTERSTATE';
    const saleType = isInterstate ? `I/GST-${rate}%` : `L/GST-${rate}%`;
    const vchType = tx.transactionType === 'CREDIT_NOTE' ? 'Credit Note' : 'Sales';

    ws.addRow(
      sanitizeRowValues([
        tx.invoiceDate,
        tx.invoiceNumber,
        vchType,
        saleType,
        resolvePartyName(tx, cfg),
        tx.buyerGstin || '',
        tx.placeOfSupplyCode || '',
        tx.hsnCode || '',
        tx.sku || '',
        round2(Number(calc.taxableValue || 0)),
        rate,
        round2(Number(calc.cgst || 0)),
        round2(Number(calc.sgst || 0)),
        round2(Number(calc.igst || 0)),
        round2(Number(calc.utgst || 0)),
        round2(Number(calc.cess || 0)),
        round2(Number(calc.invoiceTotal || 0))
      ])
    );
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}
