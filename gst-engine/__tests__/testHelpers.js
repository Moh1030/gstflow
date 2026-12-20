import { computeGstinCheckDigit } from '../validation/gstinValidator.js';

/**
 * Builds a syntactically valid SAMPLE GSTIN with a real Mod-36 check digit.
 * Clearly labelled SAMPLE data for unit testing only.
 */
export function makeSampleGstin(stateCode = '27', pan = 'AABCS1234A', entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  const check = computeGstinCheckDigit(prefix14);
  return `${prefix14}${check}`;
}

export const SAMPLE_SELLER_GSTIN_MH = makeSampleGstin('27', 'AABCS1429B', '1');
export const SAMPLE_BUYER_GSTIN_KA = makeSampleGstin('29', 'AAACP1234C', '1');
export const SAMPLE_BUYER_GSTIN_MH = makeSampleGstin('27', 'AAACB5678D', '1');

export function makeSampleTx(overrides = {}) {
  return {
    rowIndex: 1,
    sourceMarketplace: 'AMAZON_IN',
    invoiceNumber: 'SAMPLE-INV-001',
    invoiceDate: '2025-05-10',
    transactionType: 'SALE',
    shipFromStateCode: '27',
    placeOfSupplyCode: '29',
    buyerGstin: null,
    hsnCode: '61091000',
    sku: 'SAMPLE-SKU-1',
    principalAmount: 1000,
    shippingAmount: 0,
    discountAmount: 0,
    taxableValue: null,
    gstRate: 12,
    cessRate: 0,
    ...overrides
  };
}
