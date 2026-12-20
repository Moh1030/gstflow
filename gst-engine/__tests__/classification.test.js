import { describe, it, expect } from 'vitest';
import { processTransaction } from '../index.js';
import {
  makeSampleTx,
  SAMPLE_BUYER_GSTIN_KA,
  SAMPLE_BUYER_GSTIN_MH
} from './testHelpers.js';

describe('gst-engine classification', () => {
  it('classifies a valid interstate B2B sale', () => {
    const res = processTransaction(
      makeSampleTx({
        shipFromStateCode: '27',
        placeOfSupplyCode: '29',
        buyerGstin: SAMPLE_BUYER_GSTIN_KA
      })
    );

    expect(res.classification.supplyType).toBe('INTERSTATE');
    expect(res.classification.gstCategory).toBe('B2B');
    expect(res.classification.needsReview).toBe(false);
    expect(res.validation.status).toBe('VALID');
  });

  it('classifies a valid intrastate B2CS sale (missing buyer GSTIN)', () => {
    const res = processTransaction(
      makeSampleTx({
        shipFromStateCode: '27',
        placeOfSupplyCode: '27',
        buyerGstin: null,
        principalAmount: 1500
      })
    );

    expect(res.classification.supplyType).toBe('INTRASTATE');
    expect(res.classification.gstCategory).toBe('B2CS');
    expect(res.validation.status).toBe('VALID');
  });

  it('classifies an interstate B2C sale above threshold as B2CL', () => {
    const res = processTransaction(
      makeSampleTx({
        shipFromStateCode: '27',
        placeOfSupplyCode: '29',
        buyerGstin: null,
        principalAmount: 260000,
        gstRate: 18
      })
    );

    expect(res.classification.supplyType).toBe('INTERSTATE');
    expect(res.classification.gstCategory).toBe('B2CL');
    expect(res.validation.status).toBe('VALID');
  });

  it('classifies B2B credit note as CDNR and B2CL credit note as CDNUR', () => {
    const cdnr = processTransaction(
      makeSampleTx({
        transactionType: 'CREDIT_NOTE',
        originalInvoiceNumber: 'SAMPLE-INV-000',
        shipFromStateCode: '27',
        placeOfSupplyCode: '27',
        buyerGstin: SAMPLE_BUYER_GSTIN_MH,
        principalAmount: 1000
      })
    );
    expect(cdnr.classification.gstCategory).toBe('CDNR');
    expect(cdnr.calculatedTax.taxableValue).toBe(-1000);

    const cdnur = processTransaction(
      makeSampleTx({
        transactionType: 'CREDIT_NOTE',
        originalInvoiceNumber: 'SAMPLE-INV-000',
        shipFromStateCode: '27',
        placeOfSupplyCode: '29',
        buyerGstin: null,
        principalAmount: 260000,
        gstRate: 18
      })
    );
    expect(cdnur.classification.gstCategory).toBe('CDNUR');
    expect(cdnur.calculatedTax.taxableValue).toBe(-260000);
  });

  it('classifies B2CS credit note as B2CS_REFUND', () => {
    const b2csRefund = processTransaction(
      makeSampleTx({
        transactionType: 'Refund',
        originalInvoiceNumber: 'SAMPLE-INV-000',
        shipFromStateCode: '27',
        placeOfSupplyCode: '29',
        buyerGstin: null,
        principalAmount: 500
      })
    );
    expect(b2csRefund.classification.gstCategory).toBe('B2CS_REFUND');
  });

  it('classifies cancelled orders as CANCELLED with zero tax', () => {
    const cancelled = processTransaction(
      makeSampleTx({
        transactionType: 'Cancel',
        principalAmount: 1200,
        gstRate: 18
      })
    );

    expect(cancelled.classification.gstCategory).toBe('CANCELLED');
    expect(cancelled.classification.supplyType).toBe('NONE');
    expect(cancelled.calculatedTax.totalTax).toBe(0);
    expect(cancelled.calculatedTax.invoiceTotal).toBe(0);
    expect(cancelled.validation.status).toBe('VALID');
  });

  it('marks transactions with invalid buyer GSTIN or missing state as NEEDS_REVIEW (never guesses silently)', () => {
    const badGstin = processTransaction(
      makeSampleTx({
        buyerGstin: '29INVALIDGSTIN1'
      })
    );
    expect(badGstin.classification.gstCategory).toBe('NEEDS_REVIEW');
    expect(badGstin.classification.needsReview).toBe(true);

    const missingPos = processTransaction(
      makeSampleTx({
        placeOfSupplyCode: null
      })
    );
    expect(missingPos.classification.gstCategory).toBe('NEEDS_REVIEW');
    expect(missingPos.classification.needsReview).toBe(true);
  });

  it('marks Table 14 / Section 9(5) applicability flag without replacing invoice category', () => {
    const eco = processTransaction(
      makeSampleTx({
        isEcommerceOperatorSupply: true
      })
    );
    expect(eco.classification.table14Applicable).toBe(true);
    expect(eco.classification.gstCategory).toBe('B2CS');
  });
});
