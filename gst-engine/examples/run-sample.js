import { processTransaction } from '../index.js';
import { computeGstinCheckDigit } from '../validation/gstinValidator.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

// Clearly labelled SAMPLE GSTINs with valid Mod-36 check digits (not real taxpayers)
const SAMPLE_SELLER_GSTIN_WB = makeSampleGstin('19', 'AABCS1429B', '1');
const SAMPLE_BUYER_GSTIN_KA = makeSampleGstin('29', 'AAACP1234C', '1');
const SAMPLE_INVALID_GSTIN = '29AAACP1234C1Z0'; // Deliberately wrong check digit

const sampleTransactions = [
  {
    label: 'SAMPLE 1: B2C Intrastate Sale (West Bengal -> West Bengal, 18%)',
    input: {
      rowIndex: 1,
      sourceMarketplace: 'AMAZON_IN',
      invoiceNumber: 'SAMPLE-INV-001',
      invoiceDate: '2025-05-10',
      transactionType: 'SALE',
      sellerGstin: SAMPLE_SELLER_GSTIN_WB,
      shipFromStateCode: 'West Bengal',
      placeOfSupplyCode: 'West Bengal',
      buyerGstin: null,
      hsnCode: '85183000',
      sku: 'SAMPLE-SKU-AUDIO-01',
      principalAmount: 1000,
      shippingAmount: 0,
      discountAmount: 0,
      gstRate: 18
    }
  },
  {
    label: 'SAMPLE 2: B2B Interstate Sale with Valid GSTIN (West Bengal -> Karnataka, 12%)',
    input: {
      rowIndex: 2,
      sourceMarketplace: 'AMAZON_IN',
      invoiceNumber: 'SAMPLE-INV-002',
      invoiceDate: '2025-05-11',
      transactionType: 'SALE',
      sellerGstin: SAMPLE_SELLER_GSTIN_WB,
      shipFromStateCode: '19',
      placeOfSupplyCode: '29',
      buyerGstin: SAMPLE_BUYER_GSTIN_KA,
      buyerName: 'SAMPLE KA DISTRIBUTORS',
      hsnCode: '61091000',
      sku: 'SAMPLE-SKU-APPAREL-02',
      principalAmount: 5000,
      shippingAmount: 0,
      discountAmount: 0,
      gstRate: 12
    }
  },
  {
    label: 'SAMPLE 3: Credit Note Against Earlier Invoice (SAMPLE-INV-002)',
    input: {
      rowIndex: 3,
      sourceMarketplace: 'AMAZON_IN',
      invoiceNumber: 'SAMPLE-CN-001',
      invoiceDate: '2025-05-15',
      transactionType: 'CREDIT_NOTE',
      originalInvoiceNumber: 'SAMPLE-INV-002',
      originalInvoiceDate: '2025-05-11',
      sellerGstin: SAMPLE_SELLER_GSTIN_WB,
      shipFromStateCode: '19',
      placeOfSupplyCode: '29',
      buyerGstin: SAMPLE_BUYER_GSTIN_KA,
      buyerName: 'SAMPLE KA DISTRIBUTORS',
      hsnCode: '61091000',
      sku: 'SAMPLE-SKU-APPAREL-02',
      principalAmount: 1000,
      shippingAmount: 0,
      discountAmount: 0,
      gstRate: 12
    }
  },
  {
    label: 'SAMPLE 4: Transaction with Invalid GSTIN (Flagged for Review)',
    input: {
      rowIndex: 4,
      sourceMarketplace: 'AMAZON_IN',
      invoiceNumber: 'SAMPLE-INV-003',
      invoiceDate: '2025-05-16',
      transactionType: 'SALE',
      sellerGstin: SAMPLE_SELLER_GSTIN_WB,
      shipFromStateCode: '19',
      placeOfSupplyCode: '29',
      buyerGstin: SAMPLE_INVALID_GSTIN,
      buyerName: 'SAMPLE INVALID GSTIN BUYER',
      hsnCode: '61091000',
      sku: 'SAMPLE-SKU-APPAREL-03',
      principalAmount: 2000,
      shippingAmount: 0,
      discountAmount: 0,
      gstRate: 12
    }
  }
];

function formatAmount(val) {
  return val === null || val === undefined ? 'N/A' : val.toFixed(2);
}

for (const sample of sampleTransactions) {
  const result = processTransaction(sample.input);
  const { classification, calculatedTax, validation } = result;

  console.log('='.repeat(72));
  console.log(sample.label);
  console.log(`Invoice          : ${result.invoiceNumber} (${result.invoiceDate})`);
  if (result.originalInvoiceNumber) {
    console.log(
      `Original Invoice : ${result.originalInvoiceNumber} (${result.originalInvoiceDate || 'N/A'})`
    );
  }
  console.log(
    `Route            : ${result.shipFromStateCode} -> ${result.placeOfSupplyCode} | GST Rate: ${result.gstRate}%`
  );
  console.log(
    `Classification   : ${classification.gstCategory} (${classification.supplyType})`
  );
  console.log(`Taxable Value    : ${formatAmount(calculatedTax.taxableValue)}`);
  console.log(
    `Taxes            : IGST=${formatAmount(calculatedTax.igst)} | CGST=${formatAmount(calculatedTax.cgst)} | SGST=${formatAmount(calculatedTax.sgst)}`
  );
  console.log(
    `Total Tax / Inv  : Total Tax=${formatAmount(calculatedTax.totalTax)} | Invoice Total=${formatAmount(calculatedTax.invoiceTotal)}`
  );
  console.log(
    `Validation       : ${validation.status} | Needs Review: ${classification.needsReview}`
  );

  if (classification.reviewReasons.length > 0) {
    console.log('Review Reasons   :');
    for (const reason of classification.reviewReasons) {
      console.log(`  - ${reason}`);
    }
  }

  if (validation.issues.length > 0) {
    console.log('Validation Flags :');
    for (const issue of validation.issues) {
      console.log(`  - [${issue.severity}] ${issue.code} (${issue.field}): ${issue.message}`);
    }
  } else {
    console.log('Validation Flags : None');
  }
}

console.log('='.repeat(72));
