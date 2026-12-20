import { isValidStateCode } from '../rules/stateCodes.js';
import { validateGstin } from '../validation/gstinValidator.js';

/**
 * Determines whether supply is INTRASTATE, INTERSTATE, NONE (cancelled), or UNKNOWN.
 * Uses supplierStateCode (derived from seller GSTIN, falling back to shipFromStateCode)
 * against placeOfSupplyCode (ship-to state).
 */
export function determineSupplyType(tx) {
  if (tx.transactionType === 'CANCELLED') {
    return 'NONE';
  }
  const originState = tx.supplierStateCode || tx.shipFromStateCode;
  const originValid = isValidStateCode(originState);
  const posValid = isValidStateCode(tx.placeOfSupplyCode);

  if (!originValid || !posValid) {
    return 'UNKNOWN';
  }

  return originState === tx.placeOfSupplyCode ? 'INTRASTATE' : 'INTERSTATE';
}

/**
 * Classifies a normalized transaction into GST reporting categories:
 * B2B, B2CS, B2CL, CDNR, CDNUR, B2CS_REFUND, CANCELLED, or NEEDS_REVIEW.
 *
 * Never guesses silently: ambiguous or invalid inputs are marked `needsReview: true`
 * with explicit reasons.
 */
export function classifyTransaction(tx, supplyType, calculatedTax, ruleConfig) {
  const reviewReasons = [];
  const table14Applicable = Boolean(tx.isEcommerceOperatorSupply);

  if (tx.transactionType === 'CANCELLED') {
    return {
      supplyType: 'NONE',
      gstCategory: 'CANCELLED',
      table14Applicable,
      needsReview: false,
      reviewReasons
    };
  }

  if (tx.transactionType === 'UNKNOWN' || !['SALE', 'CREDIT_NOTE'].includes(tx.transactionType)) {
    reviewReasons.push(`Unrecognized transaction type "${tx.rawTransactionType || tx.transactionType}"`);
  }

  if (supplyType === 'UNKNOWN') {
    reviewReasons.push('Missing or invalid Ship-From or Place of Supply state code');
  }

  if (!ruleConfig) {
    reviewReasons.push('No versioned GST rule configuration found for invoice date');
  }

  const hasBuyerGstin = Boolean(tx.buyerGstin && String(tx.buyerGstin).trim() !== '');
  let buyerGstinResult = null;
  if (hasBuyerGstin) {
    buyerGstinResult = validateGstin(tx.buyerGstin);
    if (!buyerGstinResult.valid) {
      reviewReasons.push(`Invalid buyer GSTIN: ${buyerGstinResult.reason}`);
    }
  }

  if (reviewReasons.length > 0) {
    return {
      supplyType,
      gstCategory: 'NEEDS_REVIEW',
      table14Applicable,
      needsReview: true,
      reviewReasons
    };
  }

  let gstCategory;
  if (hasBuyerGstin && buyerGstinResult.valid) {
    gstCategory = tx.transactionType === 'CREDIT_NOTE' ? 'CDNR' : 'B2B';
  } else {
    // Unregistered buyer (B2C)
    // TODO: CA verification — Confirm B2CL threshold (invoice value > threshold) and
    // whether B2CS returns/credit notes are netted in GSTR-1 Table 7 instead of CDNUR.
    const invoiceMagnitude = Math.abs(
      calculatedTax?.invoiceTotal ?? calculatedTax?.taxableValue ?? 0
    );
    const isLargeInterstate =
      supplyType === 'INTERSTATE' && invoiceMagnitude > ruleConfig.b2clThresholdInr;

    if (tx.transactionType === 'CREDIT_NOTE') {
      gstCategory = isLargeInterstate ? 'CDNUR' : 'B2CS_REFUND';
    } else {
      gstCategory = isLargeInterstate ? 'B2CL' : 'B2CS';
    }
  }

  return {
    supplyType,
    gstCategory,
    table14Applicable,
    needsReview: false,
    reviewReasons
  };
}
