import { normalizeStateCode, isValidStateCode, getStateInfo } from './rules/stateCodes.js';
import {
  getActiveRuleConfig,
  isValidIsoDate,
  normalizeToIstDate,
  round2,
  TAX_RULES_VERSIONS
} from './rules/taxRulesConfig.js';
import { HSN_RATE_TABLE, getHsnRateRule } from './rules/hsnRateConfig.js';
import { determineSupplyType, classifyTransaction } from './classification/classifyTransaction.js';
import { calculateTax } from './calculation/calculateTax.js';
import {
  validateSingleTransaction,
  applyBatchChecks,
  applyDuplicateChecks
} from './validation/validateTransaction.js';
import { validateGstin, computeGstinCheckDigit } from './validation/gstinValidator.js';
import { compareMonthlyPeriods } from './analysis/monthComparison.js';
import { DEFAULT_ANOMALY_CONFIG, detectBatchAnomalies } from './analysis/anomalyChecks.js';

export {
  normalizeStateCode,
  getStateInfo,
  getActiveRuleConfig,
  isValidIsoDate,
  normalizeToIstDate,
  round2,
  TAX_RULES_VERSIONS,
  HSN_RATE_TABLE,
  getHsnRateRule,
  validateGstin,
  computeGstinCheckDigit,
  compareMonthlyPeriods,
  DEFAULT_ANOMALY_CONFIG,
  detectBatchAnomalies
};

const TRANSACTION_TYPE_MAP = Object.freeze({
  SALE: 'SALE',
  SHIPMENT: 'SALE',
  INVOICE: 'SALE',
  REFUND: 'CREDIT_NOTE',
  RETURN: 'CREDIT_NOTE',
  CREDIT_NOTE: 'CREDIT_NOTE',
  CANCEL: 'CANCELLED',
  CANCELLED: 'CANCELLED',
  CANCELLATION: 'CANCELLED'
});

/**
 * Normalizes raw transaction input fields (state codes, GSTIN casing, transactionType)
 * without mutating the caller's object.
 */
export function normalizeTransactionInput(rawTx, options = {}) {
  const rawType = String(rawTx.transactionType || rawTx.rawTransactionType || '').trim();
  const normalizedType = TRANSACTION_TYPE_MAP[rawType.toUpperCase()] || 'UNKNOWN';

  const fallbackSellerGstin = options.sellerGstin ? String(options.sellerGstin).trim().toUpperCase() : null;
  const sellerGstin = rawTx.sellerGstin
    ? String(rawTx.sellerGstin).trim().toUpperCase()
    : fallbackSellerGstin;

  const gstinPrefixState =
    sellerGstin && sellerGstin.length >= 2 && isValidStateCode(sellerGstin.slice(0, 2))
      ? sellerGstin.slice(0, 2)
      : null;

  const defaultShipFrom = normalizeStateCode(options.defaultShipFromState);

  const shipFromStateCode =
    normalizeStateCode(rawTx.shipFromStateCode ?? rawTx.shipFromState) ||
    defaultShipFrom ||
    gstinPrefixState;

  // Derive supplier state from the first 2 digits of seller GSTIN when available
  const supplierStateCode = gstinPrefixState || defaultShipFrom || shipFromStateCode;

  const placeOfSupplyCode = normalizeStateCode(
    rawTx.placeOfSupplyCode ?? rawTx.placeOfSupply ?? rawTx.shipToState
  );

  const buyerGstin = rawTx.buyerGstin ? String(rawTx.buyerGstin).trim().toUpperCase() : null;

  const rawReportedTax = rawTx.reportedTax ?? null;
  const reportedTax = rawReportedTax
    ? {
        igst: Number(rawReportedTax.igst || 0),
        cgst: Number(rawReportedTax.cgst || 0),
        sgst: Number(rawReportedTax.sgst || 0),
        utgst: Number(rawReportedTax.utgst || 0),
        cess: Number(rawReportedTax.cess || 0),
        total:
          rawReportedTax.total !== null && rawReportedTax.total !== undefined
            ? Number(rawReportedTax.total)
            : round2(
                Number(rawReportedTax.igst || 0) +
                  Number(rawReportedTax.cgst || 0) +
                  Number(rawReportedTax.sgst || 0) +
                  Number(rawReportedTax.utgst || 0) +
                  Number(rawReportedTax.cess || 0)
              )
      }
    : null;

  return {
    rowIndex: rawTx.rowIndex ?? null,
    sourceMarketplace: rawTx.sourceMarketplace || 'AMAZON_IN',
    rawTransactionType: rawTx.rawTransactionType ?? rawType,
    invoiceNumber: rawTx.invoiceNumber ? String(rawTx.invoiceNumber).trim() : '',
    invoiceDate: normalizeToIstDate(rawTx.invoiceDate),
    orderId: rawTx.orderId ? String(rawTx.orderId).trim() : null,
    transactionType: normalizedType,
    originalInvoiceNumber: rawTx.originalInvoiceNumber
      ? String(rawTx.originalInvoiceNumber).trim()
      : null,
    originalInvoiceDate: rawTx.originalInvoiceDate
      ? normalizeToIstDate(rawTx.originalInvoiceDate) || null
      : null,
    sellerGstin,
    supplierStateCode,
    shipFromStateCode,
    placeOfSupplyCode,
    buyerGstin,
    buyerName: rawTx.buyerName ? String(rawTx.buyerName).trim() : null,
    isEcommerceOperatorSupply: Boolean(rawTx.isEcommerceOperatorSupply),
    sku: rawTx.sku ? String(rawTx.sku).trim() : null,
    hsnCode: rawTx.hsnCode ? String(rawTx.hsnCode).trim() : '',
    quantity: rawTx.quantity !== undefined && rawTx.quantity !== null ? Number(rawTx.quantity) : 1,
    principalAmount: rawTx.principalAmount ?? 0,
    shippingAmount: rawTx.shippingAmount ?? 0,
    discountAmount: rawTx.discountAmount ?? 0,
    taxableValue: rawTx.taxableValue ?? null,
    gstRate: rawTx.gstRate,
    cessRate: rawTx.cessRate ?? 0,
    reportedTax
  };
}

function buildTaxComparison(reportedTax, calculatedTax, ruleConfig) {
  const computed = {
    igst: calculatedTax?.igst ?? null,
    cgst: calculatedTax?.cgst ?? null,
    sgst: calculatedTax?.sgst ?? null,
    utgst: calculatedTax?.utgst ?? null,
    cess: calculatedTax?.cess ?? null,
    totalTax: calculatedTax?.totalTax ?? null
  };

  if (!reportedTax || computed.totalTax === null) {
    return {
      reported: reportedTax,
      computed,
      differences: null,
      hasDifference: false
    };
  }

  const differences = {
    igst: round2(reportedTax.igst - computed.igst),
    cgst: round2(reportedTax.cgst - computed.cgst),
    sgst: round2(reportedTax.sgst - computed.sgst),
    utgst: round2(reportedTax.utgst - computed.utgst),
    cess: round2(reportedTax.cess - computed.cess),
    total: round2(reportedTax.total - computed.totalTax)
  };

  const tolerance = ruleConfig?.taxComparisonToleranceInr ?? 0.01;
  const hasDifference = Object.values(differences).some(
    (diff) => Number.isFinite(diff) && Math.abs(diff) > tolerance
  );

  return {
    reported: reportedTax,
    computed,
    differences,
    hasDifference
  };
}

/**
 * Processes a single transaction through Normalization -> Calculation -> Classification -> Validation.
 */
export function processTransaction(rawTx, options = {}) {
  const tx = normalizeTransactionInput(rawTx, options);
  const ruleConfig =
    options.pinnedRuleConfig ||
    getActiveRuleConfig(tx.invoiceDate, options.rulesList || TAX_RULES_VERSIONS);
  const supplyType = determineSupplyType(tx);
  const calculatedTax = calculateTax(tx, supplyType, ruleConfig);
  const classification = classifyTransaction(tx, supplyType, calculatedTax, ruleConfig);
  const taxComparison = buildTaxComparison(tx.reportedTax, calculatedTax, ruleConfig);

  const enriched = {
    ...tx,
    ruleVersionId: ruleConfig?.id ?? null,
    classification,
    calculatedTax,
    taxComparison
  };

  const validation = validateSingleTransaction(enriched, ruleConfig, options);

  return {
    ...enriched,
    validation
  };
}

function createEmptyBucket() {
  return {
    count: 0,
    taxableValue: 0,
    igst: 0,
    cgst: 0,
    sgst: 0,
    utgst: 0,
    cess: 0,
    totalTax: 0,
    invoiceTotal: 0
  };
}

function addToBucket(bucket, calc) {
  bucket.count += 1;
  bucket.taxableValue = round2(bucket.taxableValue + (calc.taxableValue || 0));
  bucket.igst = round2(bucket.igst + (calc.igst || 0));
  bucket.cgst = round2(bucket.cgst + (calc.cgst || 0));
  bucket.sgst = round2(bucket.sgst + (calc.sgst || 0));
  bucket.utgst = round2(bucket.utgst + (calc.utgst || 0));
  bucket.cess = round2(bucket.cess + (calc.cess || 0));
  bucket.totalTax = round2(bucket.totalTax + (calc.totalTax || 0));
  bucket.invoiceTotal = round2(bucket.invoiceTotal + (calc.invoiceTotal || 0));
}

/**
 * Aggregates reportable transactions (VALID + WARNING, excluding ERROR/CANCELLED)
 * into GSTR-1-style summaries and checks mathematical reconciliation.
 */
export function summarizeTransactions(transactions) {
  const statusCounts = { VALID: 0, WARNING: 0, ERROR: 0 };
  const byCategory = {};
  const hsnMap = new Map();
  const stateMap = new Map();
  const taxRateMap = new Map();
  const reportableTotals = createEmptyBucket();

  for (const tx of transactions) {
    statusCounts[tx.validation.status] = (statusCounts[tx.validation.status] || 0) + 1;

    const category = tx.classification.gstCategory;
    if (!byCategory[category]) {
      byCategory[category] = createEmptyBucket();
    }

    const calc = tx.calculatedTax;
    const isCalculable = calc && calc.totalTax !== null && calc.taxableValue !== null;
    const isReportable =
      tx.validation.status !== 'ERROR' &&
      category !== 'CANCELLED' &&
      category !== 'NEEDS_REVIEW' &&
      isCalculable;

    if (isCalculable) {
      addToBucket(byCategory[category], calc);
    } else {
      byCategory[category].count += 1;
    }

    if (!isReportable) continue;

    addToBucket(reportableTotals, calc);

    // 1. HSN Summary (grouped by HSN + GST Rate)
    const hsnKey = `${tx.hsnCode}|${tx.gstRate}`;
    if (!hsnMap.has(hsnKey)) {
      hsnMap.set(hsnKey, {
        hsnCode: tx.hsnCode,
        gstRate: Number(tx.gstRate),
        ...createEmptyBucket()
      });
    }
    addToBucket(hsnMap.get(hsnKey), calc);

    // 2. State-wise Summary (grouped by Place of Supply + Supply Type)
    const stateInfo = getStateInfo(tx.placeOfSupplyCode);
    const stateKey = `${tx.placeOfSupplyCode}|${tx.classification.supplyType}`;
    if (!stateMap.has(stateKey)) {
      stateMap.set(stateKey, {
        stateCode: tx.placeOfSupplyCode,
        stateName: stateInfo?.name || 'Unknown',
        supplyType: tx.classification.supplyType,
        ...createEmptyBucket()
      });
    }
    addToBucket(stateMap.get(stateKey), calc);

    // 3. Tax-rate Summary
    const rateKey = String(tx.gstRate);
    if (!taxRateMap.has(rateKey)) {
      taxRateMap.set(rateKey, {
        gstRate: Number(tx.gstRate),
        ...createEmptyBucket()
      });
    }
    addToBucket(taxRateMap.get(rateKey), calc);
  }

  const hsnSummary = Array.from(hsnMap.values());
  const stateSummary = Array.from(stateMap.values());
  const taxRateSummary = Array.from(taxRateMap.values());

  const sumField = (rows, field) =>
    round2(rows.reduce((acc, row) => acc + (row[field] || 0), 0));

  const reconciliation = {
    isReconciled:
      sumField(hsnSummary, 'taxableValue') === reportableTotals.taxableValue &&
      sumField(hsnSummary, 'totalTax') === reportableTotals.totalTax &&
      sumField(stateSummary, 'taxableValue') === reportableTotals.taxableValue &&
      sumField(stateSummary, 'totalTax') === reportableTotals.totalTax &&
      sumField(taxRateSummary, 'taxableValue') === reportableTotals.taxableValue &&
      sumField(taxRateSummary, 'totalTax') === reportableTotals.totalTax,
    reportableTaxableValue: reportableTotals.taxableValue,
    reportableTotalTax: reportableTotals.totalTax,
    hsnTaxableValue: sumField(hsnSummary, 'taxableValue'),
    stateTaxableValue: sumField(stateSummary, 'taxableValue'),
    taxRateTaxableValue: sumField(taxRateSummary, 'taxableValue')
  };

  return {
    totalRows: transactions.length,
    statusCounts,
    reportableTotals,
    byCategory,
    hsnSummary,
    stateSummary,
    taxRateSummary,
    reconciliation
  };
}

/**
 * Processes a full batch of transactions with duplicate detection and summary reconciliation.
 */
export function processBatch(rawTransactions, options = {}) {
  if (!Array.isArray(rawTransactions) || rawTransactions.length === 0) {
    return {
      ok: false,
      error: {
        code: 'EMPTY_DATASET',
        message: 'No transactions found to process'
      },
      transactions: [],
      summaries: summarizeTransactions([])
    };
  }

  const processed = rawTransactions.map((rawTx, idx) =>
    processTransaction({ rowIndex: rawTx.rowIndex ?? idx + 1, ...rawTx }, options)
  );

  const validatedBatch = applyBatchChecks(processed);
  const summaries = summarizeTransactions(validatedBatch);

  return {
    ok: true,
    error: null,
    transactions: validatedBatch,
    summaries
  };
}
