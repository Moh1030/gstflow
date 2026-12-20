import { rupeesToPaise } from '../../config/env.js';

function txIdentityKey(tx, occurrenceMap) {
  const inv = String(tx.invoiceNumber || tx.invoice_number || '').trim().toUpperCase();
  const type = String(tx.transactionType || tx.transaction_type || '').trim().toUpperCase();
  const hsn = String(tx.hsnCode || tx.hsn_code || '').trim();
  const sku = String(tx.sku || '').trim().toUpperCase();

  const baseKey = inv
    ? `${inv}|${type}|${hsn}|${sku}`
    : `ROW:${tx.rowIndex ?? tx.row_index}|${type}|${hsn}|${sku}`;

  const occ = (occurrenceMap.get(baseKey) || 0) + 1;
  occurrenceMap.set(baseKey, occ);
  return `${baseKey}#${occ}`;
}

function normalizeComparableRow(tx) {
  const taxablePaise =
    tx.effective_taxable_paise !== undefined
      ? Number(tx.effective_taxable_paise)
      : rupeesToPaise(tx.calculatedTax?.taxableValue ?? 0);
  const totalTaxPaise =
    tx.effective_total_tax_paise !== undefined
      ? Number(tx.effective_total_tax_paise)
      : rupeesToPaise(tx.calculatedTax?.totalTax ?? 0);
  const invoiceTotalPaise =
    tx.effective_invoice_total_paise !== undefined
      ? Number(tx.effective_invoice_total_paise)
      : rupeesToPaise(tx.calculatedTax?.invoiceTotal ?? 0);
  const gstRateBps =
    tx.gst_rate_bps !== undefined && tx.gst_rate_bps !== null
      ? Number(tx.gst_rate_bps)
      : tx.gstRate !== null && tx.gstRate !== undefined && Number.isFinite(Number(tx.gstRate))
        ? Math.round(Number(tx.gstRate) * 100)
        : null;

  return {
    rowIndex: tx.row_index ?? tx.rowIndex ?? null,
    invoiceNumber: tx.invoice_number ?? tx.invoiceNumber ?? '',
    invoiceDate: tx.invoice_date ?? tx.invoiceDate ?? '',
    transactionType: tx.transaction_type ?? tx.transactionType ?? '',
    hsnCode: tx.hsn_code ?? tx.hsnCode ?? '',
    sku: tx.sku ?? '',
    buyerGstin: tx.buyer_gstin ?? tx.buyerGstin ?? '',
    placeOfSupplyCode: tx.place_of_supply_code ?? tx.placeOfSupplyCode ?? '',
    gstRateBps,
    taxablePaise,
    totalTaxPaise,
    invoiceTotalPaise,
    status: tx.effective_status ?? tx.validation?.status ?? '',
    category: tx.effective_category ?? tx.classification?.gstCategory ?? '',
    isReportable:
      tx.is_reportable !== undefined
        ? Boolean(tx.is_reportable)
        : Boolean(
            tx.validation?.status !== 'ERROR' &&
              tx.classification?.gstCategory !== 'CANCELLED' &&
              tx.classification?.gstCategory !== 'NEEDS_REVIEW'
          )
  };
}

const DIFF_FIELDS = [
  ['taxablePaise', 'Taxable value (paise)'],
  ['totalTaxPaise', 'Total tax (paise)'],
  ['invoiceTotalPaise', 'Invoice total (paise)'],
  ['gstRateBps', 'GST rate (bps)'],
  ['status', 'Validation status'],
  ['category', 'GST category'],
  ['buyerGstin', 'Buyer GSTIN'],
  ['placeOfSupplyCode', 'Place of supply'],
  ['hsnCode', 'HSN'],
  ['invoiceDate', 'Invoice date']
];

/**
 * Deterministically compares two processing runs of the same period:
 * identifies added, removed, changed, and unchanged rows plus integer-paise deltas.
 */
export function compareRunVersions(baseRun, baseTransactions, targetRun, targetTransactions) {
  const baseOcc = new Map();
  const targetOcc = new Map();

  const baseMap = new Map();
  for (const tx of baseTransactions) {
    const key = txIdentityKey(tx, baseOcc);
    baseMap.set(key, normalizeComparableRow(tx));
  }

  const targetMap = new Map();
  for (const tx of targetTransactions) {
    const key = txIdentityKey(tx, targetOcc);
    targetMap.set(key, normalizeComparableRow(tx));
  }

  const added = [];
  const removed = [];
  const changed = [];
  let unchangedCount = 0;

  for (const [key, baseRow] of baseMap.entries()) {
    if (!targetMap.has(key)) {
      removed.push(baseRow);
      continue;
    }
    const targetRow = targetMap.get(key);
    const fieldDiffs = [];
    for (const [field, label] of DIFF_FIELDS) {
      if (baseRow[field] !== targetRow[field]) {
        fieldDiffs.push({
          field,
          label,
          before: baseRow[field],
          after: targetRow[field]
        });
      }
    }

    if (fieldDiffs.length > 0) {
      changed.push({
        invoiceNumber: targetRow.invoiceNumber || baseRow.invoiceNumber,
        transactionType: targetRow.transactionType,
        hsnCode: targetRow.hsnCode,
        before: baseRow,
        after: targetRow,
        fieldDiffs
      });
    } else {
      unchangedCount += 1;
    }
  }

  for (const [key, targetRow] of targetMap.entries()) {
    if (!baseMap.has(key)) {
      added.push(targetRow);
    }
  }

  return {
    period: targetRun.period,
    baseRun: {
      id: baseRun.id,
      uploadId: baseRun.upload_id,
      version: baseRun.upload_version ?? null,
      fileName: baseRun.file_name ?? null,
      reportableTaxablePaise: Number(baseRun.reportable_taxable_paise || 0),
      reportableTotalTaxPaise: Number(baseRun.reportable_total_tax_paise || 0)
    },
    targetRun: {
      id: targetRun.id,
      uploadId: targetRun.upload_id,
      version: targetRun.upload_version ?? null,
      fileName: targetRun.file_name ?? null,
      reportableTaxablePaise: Number(targetRun.reportable_taxable_paise || 0),
      reportableTotalTaxPaise: Number(targetRun.reportable_total_tax_paise || 0)
    },
    deltas: {
      taxableDeltaPaise:
        Number(targetRun.reportable_taxable_paise || 0) -
        Number(baseRun.reportable_taxable_paise || 0),
      totalTaxDeltaPaise:
        Number(targetRun.reportable_total_tax_paise || 0) -
        Number(baseRun.reportable_total_tax_paise || 0),
      igstDeltaPaise:
        Number(targetRun.reportable_igst_paise || 0) -
        Number(baseRun.reportable_igst_paise || 0),
      cgstDeltaPaise:
        Number(targetRun.reportable_cgst_paise || 0) -
        Number(baseRun.reportable_cgst_paise || 0),
      sgstDeltaPaise:
        Number(targetRun.reportable_sgst_paise || 0) -
        Number(baseRun.reportable_sgst_paise || 0)
    },
    counts: {
      added: added.length,
      removed: removed.length,
      changed: changed.length,
      unchanged: unchangedCount
    },
    added,
    removed,
    changed
  };
}
