import { getStateInfo } from '../rules/stateCodes.js';
import { round2 } from '../rules/taxRulesConfig.js';

function toFiniteNumber(val, fallback = 0) {
  if (val === null || val === undefined || val === '') return fallback;
  const num = Number(val);
  return Number.isFinite(num) ? num : NaN;
}

/**
 * Resolves the signed taxable value for a normalized transaction.
 * - CANCELLED -> 0
 * - CREDIT_NOTE -> negative (reduces net tax liability)
 * - SALE -> preserves sign (negative SALE is caught by validation)
 */
export function resolveTaxableValue(tx) {
  if (tx.transactionType === 'CANCELLED') {
    return 0;
  }

  let baseTaxable;
  if (tx.taxableValue !== null && tx.taxableValue !== undefined && tx.taxableValue !== '') {
    baseTaxable = toFiniteNumber(tx.taxableValue, NaN);
  } else {
    const principal = toFiniteNumber(tx.principalAmount, 0);
    const shipping = toFiniteNumber(tx.shippingAmount, 0);
    const discount = toFiniteNumber(tx.discountAmount, 0);
    baseTaxable = round2(principal + shipping - discount);
  }

  if (!Number.isFinite(baseTaxable)) {
    return NaN;
  }

  const rounded = round2(baseTaxable);
  if (tx.transactionType === 'CREDIT_NOTE') {
    return rounded === 0 ? 0 : -Math.abs(rounded);
  }
  return rounded;
}

/**
 * Pure, deterministic GST tax calculation for a single transaction.
 * Does not mutate the input transaction.
 */
export function calculateTax(tx, supplyType, ruleConfig) {
  if (tx.transactionType === 'CANCELLED') {
    return {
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

  const taxableValue = resolveTaxableValue(tx);
  const gstRate = toFiniteNumber(tx.gstRate, NaN);
  const cessRate = toFiniteNumber(tx.cessRate, 0);

  if (
    !Number.isFinite(taxableValue) ||
    !Number.isFinite(gstRate) ||
    !Number.isFinite(cessRate) ||
    !ruleConfig ||
    !ruleConfig.allowedRates.includes(gstRate) ||
    supplyType === 'UNKNOWN' ||
    supplyType === 'NONE'
  ) {
    return {
      taxableValue: Number.isFinite(taxableValue) ? taxableValue : null,
      igst: null,
      cgst: null,
      sgst: null,
      utgst: null,
      cess: null,
      totalTax: null,
      invoiceTotal: null
    };
  }

  const totalGst = round2((taxableValue * gstRate) / 100);
  const cess = round2((taxableValue * cessRate) / 100);

  let igst = 0;
  let cgst = 0;
  let sgst = 0;
  let utgst = 0;

  if (supplyType === 'INTERSTATE') {
    igst = totalGst;
  } else if (supplyType === 'INTRASTATE') {
    cgst = round2(totalGst / 2);
    const stateOrUtShare = round2(totalGst - cgst);
    const posInfo = getStateInfo(tx.placeOfSupplyCode);
    if (posInfo?.intraTaxType === 'UTGST') {
      utgst = stateOrUtShare;
    } else {
      sgst = stateOrUtShare;
    }
  }

  const totalTax = round2(igst + cgst + sgst + utgst + cess);
  const invoiceTotal = round2(taxableValue + totalTax);

  return {
    taxableValue,
    igst,
    cgst,
    sgst,
    utgst,
    cess,
    totalTax,
    invoiceTotal
  };
}
