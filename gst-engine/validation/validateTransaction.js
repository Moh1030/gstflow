import { isValidStateCode } from '../rules/stateCodes.js';
import { isValidIsoDate, round2 } from '../rules/taxRulesConfig.js';
import { getHsnRateRule } from '../rules/hsnRateConfig.js';
import { validateGstin } from './gstinValidator.js';

function createIssue(code, severity, field, message) {
  return { code, severity, field, message };
}

/**
 * Validates a single processed transaction (after calculation and classification).
 */
export function validateSingleTransaction(tx, ruleConfig, options = {}) {
  const issues = [];
  const isCancelled = tx.transactionType === 'CANCELLED';

  if (tx.sellerGstin && String(tx.sellerGstin).trim() !== '') {
    const sellerCheck = validateGstin(tx.sellerGstin);
    if (!sellerCheck.valid) {
      issues.push(
        createIssue('INVALID_SELLER_GSTIN', 'ERROR', 'sellerGstin', sellerCheck.reason)
      );
    }
  }

  // Warn if Ship-From state differs from supplier state (derived from first 2 digits of seller GSTIN)
  if (
    !isCancelled &&
    isValidStateCode(tx.supplierStateCode) &&
    isValidStateCode(tx.shipFromStateCode) &&
    tx.sellerGstin &&
    tx.shipFromStateCode !== tx.supplierStateCode
  ) {
    issues.push(
      createIssue(
        'SELLER_STATE_MISMATCH',
        'WARNING',
        'shipFromStateCode',
        `Ship-From state (${tx.shipFromStateCode}) differs from supplier state (${tx.supplierStateCode}) derived from seller GSTIN`
      )
    );
  }

  if (tx.buyerGstin && String(tx.buyerGstin).trim() !== '') {
    const buyerCheck = validateGstin(tx.buyerGstin);
    if (!buyerCheck.valid) {
      issues.push(
        createIssue('INVALID_BUYER_GSTIN', 'ERROR', 'buyerGstin', buyerCheck.reason)
      );
    }
  }

  if (isCancelled) {
    issues.push(
      createIssue(
        'CANCELLED_TRANSACTION',
        'INFO',
        'transactionType',
        'Cancelled transaction excluded from reportable GST totals'
      )
    );
    return buildValidationResult(issues, tx.classification?.needsReview);
  }

  if (!tx.invoiceNumber || String(tx.invoiceNumber).trim() === '') {
    issues.push(
      createIssue('MISSING_INVOICE_NUMBER', 'ERROR', 'invoiceNumber', 'Invoice number is required')
    );
  }

  if (!isValidIsoDate(tx.invoiceDate)) {
    issues.push(
      createIssue(
        'INVALID_INVOICE_DATE',
        'ERROR',
        'invoiceDate',
        `Invalid invoice date "${tx.invoiceDate}". Expected valid YYYY-MM-DD or ISO timestamp`
      )
    );
  } else if (!ruleConfig) {
    issues.push(
      createIssue(
        'NO_RULE_CONFIG_FOR_DATE',
        'ERROR',
        'invoiceDate',
        `No GST rule version covers invoice date "${tx.invoiceDate}"`
      )
    );
  }

  if (!['SALE', 'CREDIT_NOTE', 'CANCELLED'].includes(tx.transactionType)) {
    issues.push(
      createIssue(
        'UNKNOWN_TRANSACTION_TYPE',
        'ERROR',
        'transactionType',
        `Unsupported or unrecognized transaction type "${tx.rawTransactionType || tx.transactionType}"`
      )
    );
  }

  if (!isValidStateCode(tx.shipFromStateCode)) {
    issues.push(
      createIssue(
        'MISSING_SHIP_FROM_STATE',
        'ERROR',
        'shipFromStateCode',
        'Missing or invalid Ship-From state code'
      )
    );
  }

  if (!isValidStateCode(tx.placeOfSupplyCode)) {
    issues.push(
      createIssue(
        'MISSING_PLACE_OF_SUPPLY',
        'ERROR',
        'placeOfSupplyCode',
        'Missing or invalid Place of Supply state code'
      )
    );
  }

  const hsn = tx.hsnCode ? String(tx.hsnCode).trim() : '';
  if (!hsn) {
    issues.push(
      createIssue('MISSING_HSN_CODE', 'ERROR', 'hsnCode', 'HSN/SAC code is required for taxable supply')
    );
  } else if (!/^\d{4}(\d{2})?(\d{2})?$/.test(hsn)) {
    // TODO: CA verification — Confirm mandatory 4-digit vs 6-digit HSN rule based on seller aggregate turnover.
    issues.push(
      createIssue(
        'NON_STANDARD_HSN_FORMAT',
        'WARNING',
        'hsnCode',
        `HSN "${hsn}" is not a standard 4, 6, or 8 digit numeric code`
      )
    );
  }

  if (tx.transactionType === 'CREDIT_NOTE' && !tx.originalInvoiceNumber) {
    issues.push(
      createIssue(
        'MISSING_ORIGINAL_INVOICE',
        'WARNING',
        'originalInvoiceNumber',
        'Original invoice number is recommended/required for credit note reconciliation'
      )
    );
  }

  const gstRate = Number(tx.gstRate);
  if (tx.gstRate === null || tx.gstRate === undefined || tx.gstRate === '' || !Number.isFinite(gstRate)) {
    issues.push(
      createIssue('MISSING_GST_RATE', 'ERROR', 'gstRate', 'GST rate is missing or non-numeric')
    );
  } else if (ruleConfig && !ruleConfig.allowedRates.includes(gstRate)) {
    issues.push(
      createIssue(
        'INVALID_GST_RATE',
        'ERROR',
        'gstRate',
        `GST rate ${gstRate}% is not in allowed slabs (${ruleConfig.allowedRates.join(', ')}%) for rule ${ruleConfig.id}`
      )
    );
  } else if (hsn) {
    // HSN-to-rate lookup warning (never an error)
    const hsnRule = getHsnRateRule(hsn, tx.invoiceDate, options.hsnRateTable);
    if (hsnRule && Array.isArray(hsnRule.allowedRates) && !hsnRule.allowedRates.includes(gstRate)) {
      issues.push(
        createIssue(
          'HSN_RATE_MISMATCH',
          'WARNING',
          'gstRate',
          `GST rate ${gstRate}% for HSN ${hsn} differs from configured rate(s) (${hsnRule.allowedRates.join(', ')}%)`
        )
      );
    }
  }

  const taxableVal = tx.calculatedTax?.taxableValue;
  if (taxableVal === null || taxableVal === undefined || !Number.isFinite(taxableVal)) {
    issues.push(
      createIssue('INVALID_TAXABLE_VALUE', 'ERROR', 'taxableValue', 'Taxable value is missing or invalid')
    );
  } else if (tx.transactionType === 'SALE' && taxableVal < 0) {
    issues.push(
      createIssue(
        'NEGATIVE_SALE_VALUE',
        'ERROR',
        'taxableValue',
        'Sale transaction cannot have a negative taxable value'
      )
    );
  }

  if (
    Number.isFinite(Number(tx.principalAmount)) &&
    Number.isFinite(Number(tx.shippingAmount)) &&
    Number.isFinite(Number(tx.discountAmount))
  ) {
    const gross = Math.abs(Number(tx.principalAmount)) + Math.abs(Number(tx.shippingAmount));
    if (Math.abs(Number(tx.discountAmount)) > gross + 0.01) {
      issues.push(
        createIssue(
          'DISCOUNT_EXCEEDS_GROSS',
          'ERROR',
          'discountAmount',
          'Discount amount exceeds principal + shipping amount'
        )
      );
    }
  }

  // Cross-check source-reported tax vs engine-computed tax (both tax type and component amounts)
  if (tx.reportedTax && tx.calculatedTax && tx.calculatedTax.totalTax !== null) {
    const repIgst = Number(tx.reportedTax.igst || 0);
    const repCgst = Number(tx.reportedTax.cgst || 0);
    const repSgst = Number(tx.reportedTax.sgst || 0);
    const repUtgst = Number(tx.reportedTax.utgst || 0);
    const repCess = Number(tx.reportedTax.cess || 0);

    if (
      tx.classification?.supplyType === 'INTRASTATE' &&
      Math.abs(repIgst) > 0.01
    ) {
      issues.push(
        createIssue(
          'TAX_TYPE_MISMATCH',
          'ERROR',
          'reportedTax.igst',
          'Report charged IGST on an intrastate supply (expected CGST + SGST/UTGST)'
        )
      );
    }

    if (
      tx.classification?.supplyType === 'INTERSTATE' &&
      (Math.abs(repCgst) > 0.01 || Math.abs(repSgst) > 0.01 || Math.abs(repUtgst) > 0.01)
    ) {
      issues.push(
        createIssue(
          'TAX_TYPE_MISMATCH',
          'ERROR',
          'reportedTax',
          'Report charged CGST/SGST/UTGST on an interstate supply (expected IGST)'
        )
      );
    }

    const reportedTotal =
      tx.reportedTax.total !== null && tx.reportedTax.total !== undefined
        ? Number(tx.reportedTax.total)
        : round2(repIgst + repCgst + repSgst + repUtgst + repCess);

    const compTolerance = ruleConfig?.taxComparisonToleranceInr ?? 0.01;
    const totalDiff = Math.abs(round2(reportedTotal - tx.calculatedTax.totalTax));

    const componentDiffs = [
      ['IGST', repIgst, tx.calculatedTax.igst],
      ['CGST', repCgst, tx.calculatedTax.cgst],
      ['SGST', repSgst, tx.calculatedTax.sgst],
      ['UTGST', repUtgst, tx.calculatedTax.utgst],
      ['CESS', repCess, tx.calculatedTax.cess]
    ].filter(([, rep, comp]) => Number.isFinite(rep) && Number.isFinite(comp) && Math.abs(round2(rep - comp)) > compTolerance);

    const diffSummary = componentDiffs
      .map(([name, rep, comp]) => `${name}: reported ${rep.toFixed(2)} vs computed ${comp.toFixed(2)}`)
      .join('; ');

    if (Number.isFinite(totalDiff) && totalDiff > compTolerance) {
      issues.push(
        createIssue(
          'TAX_CALCULATION_MISMATCH',
          'WARNING',
          'reportedTax.total',
          `Reported tax (${reportedTotal.toFixed(2)}) differs from computed tax (${tx.calculatedTax.totalTax.toFixed(2)}) by ${totalDiff.toFixed(2)}${diffSummary ? ` [${diffSummary}]` : ''}`
        )
      );
    } else if (componentDiffs.length > 0) {
      issues.push(
        createIssue(
          'TAX_COMPONENT_MISMATCH',
          'WARNING',
          'reportedTax',
          `Reported tax components differ from computed tax [${diffSummary}]`
        )
      );
    }
  }

  return buildValidationResult(issues, tx.classification?.needsReview);
}

function incrementRateCount(groupMap, key, rate) {
  if (!groupMap.has(key)) {
    groupMap.set(key, new Map());
  }
  const counts = groupMap.get(key);
  counts.set(rate, (counts.get(rate) || 0) + 1);
}

function summarizeRateDistribution(rateCounts) {
  if (!rateCounts || rateCounts.size <= 1) {
    return null;
  }
  const entries = Array.from(rateCounts.entries()).sort((a, b) => a[0] - b[0]);
  const maxCount = Math.max(...entries.map(([, count]) => count));
  const topRates = entries.filter(([, count]) => count === maxCount);
  const breakdown = entries
    .map(([rate, count]) => `${rate}%: ${count} row${count === 1 ? '' : 's'}`)
    .join(', ');

  if (topRates.length > 1) {
    return {
      isTied: true,
      dominantRate: null,
      dominantCount: maxCount,
      breakdown
    };
  }

  return {
    isTied: false,
    dominantRate: topRates[0][0],
    dominantCount: topRates[0][1],
    breakdown
  };
}

function appendRateConsistencyIssue(issues, code, entityLabel, entityValue, dist, rateNum) {
  if (!dist) return;
  if (dist.isTied) {
    issues.push(
      createIssue(
        code,
        'WARNING',
        'gstRate',
        `${entityLabel} "${entityValue}" has tied GST rates in this upload (${dist.breakdown}) — all rows flagged`
      )
    );
  } else if (rateNum !== dist.dominantRate) {
    issues.push(
      createIssue(
        code,
        'WARNING',
        'gstRate',
        `${entityLabel} "${entityValue}" uses ${rateNum}%, differing from dominant rate ${dist.dominantRate}% used by ${dist.dominantCount} row(s) in this upload`
      )
    );
  }
}

/**
 * Applies batch-level checks across an uploaded dataset:
 * 1. Duplicate invoice lines and conflicting invoice metadata
 * 2. Inconsistent GST rates for the same HSN or SKU in one upload (WARNING on minority rows, or all if tied)
 * 3. Credit notes whose original invoice is not found in the upload (WARNING)
 */
export function applyBatchChecks(processedTransactions) {
  const seenExactLines = new Map();
  const seenInvoices = new Map();
  const hsnRatesMap = new Map();
  const skuRatesMap = new Map();
  const saleInvoiceSet = new Set();

  for (const tx of processedTransactions) {
    if (tx.transactionType === 'CANCELLED') {
      continue;
    }

    if (tx.transactionType === 'SALE' && tx.invoiceNumber) {
      saleInvoiceSet.add(String(tx.invoiceNumber).trim().toUpperCase());
    }

    const hasInvalidRate = tx.validation.issues.some((i) => i.code === 'INVALID_GST_RATE');
    const rateNum = Number(tx.gstRate);
    if (
      !hasInvalidRate &&
      tx.gstRate !== null &&
      tx.gstRate !== undefined &&
      tx.gstRate !== '' &&
      Number.isFinite(rateNum)
    ) {
      const hsn = String(tx.hsnCode || '').trim();
      if (hsn) {
        incrementRateCount(hsnRatesMap, hsn, rateNum);
      }

      const sku = String(tx.sku || '').trim().toUpperCase();
      if (sku) {
        incrementRateCount(skuRatesMap, sku, rateNum);
      }
    }
  }

  const hsnDistMap = new Map();
  for (const [hsn, counts] of hsnRatesMap.entries()) {
    const dist = summarizeRateDistribution(counts);
    if (dist) hsnDistMap.set(hsn, dist);
  }

  const skuDistMap = new Map();
  for (const [sku, counts] of skuRatesMap.entries()) {
    const dist = summarizeRateDistribution(counts);
    if (dist) skuDistMap.set(sku, dist);
  }

  return processedTransactions.map((tx) => {
    if (tx.transactionType === 'CANCELLED') {
      return tx;
    }

    const newIssues = [...tx.validation.issues];

    if (tx.invoiceNumber) {
      const inv = String(tx.invoiceNumber).trim().toUpperCase();
      const type = tx.transactionType;
      const hsn = String(tx.hsnCode || '').trim();
      const sku = String(tx.sku || '').trim().toUpperCase();
      const taxVal = tx.calculatedTax?.taxableValue ?? 0;

      // Check 1: Exact duplicate line (same invoice + type + hsn + sku + taxableValue)
      const exactKey = `${inv}|${type}|${hsn}|${sku}|${taxVal}`;
      if (seenExactLines.has(exactKey)) {
        const firstRow = seenExactLines.get(exactKey);
        newIssues.push(
          createIssue(
            sku ? 'DUPLICATE_INVOICE_LINE' : 'DUPLICATE_INVOICE',
            'ERROR',
            'invoiceNumber',
            `Duplicate of row ${firstRow} (invoice "${tx.invoiceNumber}", type ${type})`
          )
        );
      } else {
        seenExactLines.set(exactKey, tx.rowIndex);
      }

      // Check 2: Conflicting metadata for same invoice number + transaction type
      const invoiceKey = `${inv}|${type}`;
      const signature = {
        rowIndex: tx.rowIndex,
        placeOfSupplyCode: tx.placeOfSupplyCode || '',
        buyerGstin: String(tx.buyerGstin || '').trim().toUpperCase(),
        invoiceDate: tx.invoiceDate || ''
      };

      if (seenInvoices.has(invoiceKey)) {
        const prev = seenInvoices.get(invoiceKey);
        if (
          prev.placeOfSupplyCode !== signature.placeOfSupplyCode ||
          prev.buyerGstin !== signature.buyerGstin ||
          prev.invoiceDate !== signature.invoiceDate
        ) {
          newIssues.push(
            createIssue(
              'CONFLICTING_INVOICE_DETAILS',
              'ERROR',
              'invoiceNumber',
              `Invoice "${tx.invoiceNumber}" conflicts with row ${prev.rowIndex} on date, POS, or buyer GSTIN`
            )
          );
        }
      } else {
        seenInvoices.set(invoiceKey, signature);
      }
    }

    const hasInvalidRate = tx.validation.issues.some((i) => i.code === 'INVALID_GST_RATE');
    const rateNum = Number(tx.gstRate);
    const hasUsableRate =
      !hasInvalidRate &&
      tx.gstRate !== null &&
      tx.gstRate !== undefined &&
      tx.gstRate !== '' &&
      Number.isFinite(rateNum);

    // Check 3: Same HSN appearing with different GST rates in this upload
    const hsn = String(tx.hsnCode || '').trim();
    if (hasUsableRate && hsn) {
      appendRateConsistencyIssue(
        newIssues,
        'INCONSISTENT_HSN_RATE',
        'HSN',
        hsn,
        hsnDistMap.get(hsn),
        rateNum
      );
    }

    // Check 4: Same SKU appearing with different GST rates in this upload
    const sku = String(tx.sku || '').trim().toUpperCase();
    if (hasUsableRate && sku) {
      appendRateConsistencyIssue(
        newIssues,
        'INCONSISTENT_SKU_RATE',
        'SKU',
        tx.sku,
        skuDistMap.get(sku),
        rateNum
      );
    }

    // Check 5: Credit note original invoice missing from this upload
    if (tx.transactionType === 'CREDIT_NOTE' && tx.originalInvoiceNumber) {
      const origInv = String(tx.originalInvoiceNumber).trim().toUpperCase();
      if (!saleInvoiceSet.has(origInv)) {
        newIssues.push(
          createIssue(
            'ORIGINAL_INVOICE_NOT_IN_UPLOAD',
            'WARNING',
            'originalInvoiceNumber',
            `Original invoice "${tx.originalInvoiceNumber}" was not found in this upload (may belong to a prior period)`
          )
        );
      }
    }

    const updatedValidation = buildValidationResult(newIssues, tx.classification?.needsReview);
    return {
      ...tx,
      validation: updatedValidation
    };
  });
}

export const applyDuplicateChecks = applyBatchChecks;

export function buildValidationResult(issues, needsReview = false) {
  const hasError = issues.some((issue) => issue.severity === 'ERROR');
  const hasWarning = issues.some((issue) => issue.severity === 'WARNING') || Boolean(needsReview);

  let status = 'VALID';
  if (hasError) {
    status = 'ERROR';
  } else if (hasWarning) {
    status = 'WARNING';
  }

  return { status, issues };
}
