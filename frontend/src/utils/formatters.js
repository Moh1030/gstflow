const inrCurrency = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

const inrNumber = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

export function formatInr(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    return '—';
  }
  const num = Number(value);
  if (num < 0) {
    return `-${inrCurrency.format(Math.abs(num))}`;
  }
  return inrCurrency.format(num);
}

export function formatIndianAmount(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    return '—';
  }
  const num = Number(value);
  if (num < 0) {
    return `-${inrNumber.format(Math.abs(num))}`;
  }
  return inrNumber.format(num);
}

export function isTxReportable(tx) {
  const cat = tx.classification?.gstCategory;
  const calc = tx.calculatedTax;
  return (
    tx.validation?.status !== 'ERROR' &&
    cat !== 'CANCELLED' &&
    cat !== 'NEEDS_REVIEW' &&
    Boolean(calc && calc.totalTax !== null && calc.taxableValue !== null)
  );
}

const FLAG_GUIDANCE = {
  INVALID_BUYER_GSTIN:
    'Buyer GSTIN is not valid. Check all 15 characters and the last check digit.',
  INVALID_SELLER_GSTIN:
    'Seller GSTIN is not valid. Check the 15-character registration number in the source file.',
  SELLER_STATE_MISMATCH:
    'Ship-from warehouse state differs from the seller GSTIN state. Confirm with your CA whether this dispatch falls under an additional place of business.',
  MISSING_HSN_CODE:
    'HSN or SAC code is missing. Add the valid 4, 6, or 8 digit HSN code in the source data.',
  NON_STANDARD_HSN_FORMAT:
    'HSN code is not 4, 6, or 8 numeric digits. Verify the tariff code before filing.',
  INCONSISTENT_HSN_RATE:
    'This row uses a different GST rate than other rows with the same HSN in this file. Confirm whether the product slab is correct.',
  INCONSISTENT_SKU_RATE:
    'This SKU appears with different GST rates in this file. Confirm whether the item price or rate changed.',
  HSN_RATE_MISMATCH:
    'Applied GST rate differs from the configured HSN rate table. Confirm the correct slab with your CA.',
  TAX_TYPE_MISMATCH:
    'Tax head in the file does not match the supply type (for example, CGST and SGST charged on an interstate sale). Recompute tax under the right head.',
  TAX_CALCULATION_MISMATCH:
    'Tax total in the file differs from taxable value multiplied by the GST rate. Check discounts, shipping, or rounding.',
  TAX_COMPONENT_MISMATCH:
    'CGST, SGST, or IGST amounts in the file differ from the calculated split. Review the component breakdown.',
  DUPLICATE_INVOICE_LINE:
    'This invoice line duplicates an earlier row in the same file and has been excluded to avoid double counting.',
  DUPLICATE_INVOICE:
    'This invoice number duplicates an earlier row in the same file and has been excluded.',
  CONFLICTING_INVOICE_DETAILS:
    'Multiple rows share this invoice number with conflicting date, place of supply, or buyer GSTIN.',
  INVALID_INVOICE_DATE:
    'Invoice date is missing or not a valid calendar date. Fix the date in the source CSV and upload again.',
  MISSING_INVOICE_NUMBER:
    'Invoice number is blank on a non-cancelled row. Add the document number before reporting.',
  UNKNOWN_TRANSACTION_TYPE:
    'Transaction type is not recognised as a sale, credit note, or cancellation. Confirm GST treatment with your CA.',
  ORIGINAL_INVOICE_NOT_IN_UPLOAD:
    'Original invoice for this credit note was not found in this upload. Confirm it was reported in an earlier return period.',
  MISSING_ORIGINAL_INVOICE:
    'Original invoice number is missing on this credit note. Add it for GSTR-1 reconciliation.',
  CANCELLED_TRANSACTION:
    'Order was cancelled before invoicing and has been excluded from reportable totals.'
};

export function formatSupplyType(supplyType) {
  if (!supplyType) return '—';
  const upper = String(supplyType).toUpperCase();
  if (upper === 'INTERSTATE') return 'Interstate';
  if (upper === 'INTRASTATE') return 'Intrastate';
  if (upper === 'NONE') return 'None';
  if (upper === 'UNKNOWN') return 'Unknown';
  return supplyType;
}

const FLAG_LABELS = {
  INVALID_BUYER_GSTIN: 'Invalid buyer GSTIN',
  INVALID_SELLER_GSTIN: 'Invalid seller GSTIN',
  SELLER_STATE_MISMATCH: 'Warehouse state differs',
  MISSING_HSN_CODE: 'Missing HSN code',
  NON_STANDARD_HSN_FORMAT: 'Non-standard HSN',
  INCONSISTENT_HSN_RATE: 'Inconsistent HSN rate',
  INCONSISTENT_SKU_RATE: 'Inconsistent SKU rate',
  HSN_RATE_MISMATCH: 'HSN rate mismatch',
  TAX_TYPE_MISMATCH: 'Wrong tax head',
  TAX_CALCULATION_MISMATCH: 'Tax amount mismatch',
  TAX_COMPONENT_MISMATCH: 'Tax split mismatch',
  DUPLICATE_INVOICE_LINE: 'Duplicate line',
  DUPLICATE_INVOICE: 'Duplicate invoice',
  CONFLICTING_INVOICE_DETAILS: 'Conflicting details',
  INVALID_INVOICE_DATE: 'Invalid invoice date',
  MISSING_INVOICE_NUMBER: 'Missing invoice number',
  UNKNOWN_TRANSACTION_TYPE: 'Unknown type',
  ORIGINAL_INVOICE_NOT_IN_UPLOAD: 'Original invoice missing',
  MISSING_ORIGINAL_INVOICE: 'Missing original invoice',
  CANCELLED_TRANSACTION: 'Cancelled order'
};

export function formatFlagLabel(code) {
  return FLAG_LABELS[code] || code;
}

export function explainValidationIssue(issue) {
  return FLAG_GUIDANCE[issue.code] || issue.message;
}

export function formatParserError(error) {
  if (!error) return 'Upload failed. Check the CSV file and try again.';
  if (error.code === 'MISSING_REQUIRED_COLUMNS' && Array.isArray(error.missingColumns)) {
    const first = error.missingColumns[0];
    if (error.missingColumns.length === 1) {
      return `Column '${first}' is missing. Export the Amazon tax report again with all columns.`;
    }
    return `Columns ${error.missingColumns.map((c) => `'${c}'`).join(', ')} are missing. Export the Amazon tax report again with all columns.`;
  }
  return error.message;
}
