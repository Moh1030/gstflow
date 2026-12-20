import { describe, it, expect } from 'vitest';
import { processTransaction, getActiveRuleConfig, round2 } from '../index.js';
import { makeSampleTx } from './testHelpers.js';

describe('gst-engine tax calculation', () => {
  it('calculates IGST for interstate supply', () => {
    const res = processTransaction(
      makeSampleTx({
        shipFromStateCode: '27',
        placeOfSupplyCode: '29',
        principalAmount: 1000,
        gstRate: 18
      })
    );

    expect(res.calculatedTax).toEqual({
      taxableValue: 1000,
      igst: 180,
      cgst: 0,
      sgst: 0,
      utgst: 0,
      cess: 0,
      totalTax: 180,
      invoiceTotal: 1180
    });
  });

  it('calculates CGST + SGST equally for intrastate supply in a state (handling odd paise)', () => {
    const res = processTransaction(
      makeSampleTx({
        shipFromStateCode: '27',
        placeOfSupplyCode: '27',
        principalAmount: 100.05,
        gstRate: 5
      })
    );

    // 100.05 * 5% = 5.0025 -> 5.00; let's also check 101 * 5% = 5.05 -> CGST 2.53, SGST 2.52
    expect(res.calculatedTax.cgst).toBe(2.5);
    expect(res.calculatedTax.sgst).toBe(2.5);
    expect(res.calculatedTax.igst).toBe(0);

    const oddPaise = processTransaction(
      makeSampleTx({
        shipFromStateCode: '27',
        placeOfSupplyCode: '27',
        principalAmount: 101,
        gstRate: 5
      })
    );
    expect(oddPaise.calculatedTax.totalTax).toBe(5.05);
    expect(round2(oddPaise.calculatedTax.cgst + oddPaise.calculatedTax.sgst)).toBe(5.05);
  });

  it('calculates CGST + UTGST for Union Territories without legislature (e.g., Chandigarh 04)', () => {
    const res = processTransaction(
      makeSampleTx({
        shipFromStateCode: '04',
        placeOfSupplyCode: '04',
        principalAmount: 1000,
        gstRate: 12
      })
    );

    expect(res.calculatedTax.cgst).toBe(60);
    expect(res.calculatedTax.utgst).toBe(60);
    expect(res.calculatedTax.sgst).toBe(0);
    expect(res.calculatedTax.igst).toBe(0);
  });

  it('handles principal + shipping - discount cleanly', () => {
    const res = processTransaction(
      makeSampleTx({
        shipFromStateCode: '27',
        placeOfSupplyCode: '29',
        principalAmount: 1200,
        shippingAmount: 100,
        discountAmount: 300,
        taxableValue: null,
        gstRate: 18
      })
    );

    expect(res.calculatedTax.taxableValue).toBe(1000);
    expect(res.calculatedTax.igst).toBe(180);
    expect(res.calculatedTax.invoiceTotal).toBe(1180);
  });

  it('calculates negative tax values for credit notes (even when CSV input is positive)', () => {
    const res = processTransaction(
      makeSampleTx({
        transactionType: 'CREDIT_NOTE',
        originalInvoiceNumber: 'SAMPLE-INV-001',
        shipFromStateCode: '27',
        placeOfSupplyCode: '29',
        principalAmount: 500,
        gstRate: 18
      })
    );

    expect(res.calculatedTax).toEqual({
      taxableValue: -500,
      igst: -90,
      cgst: 0,
      sgst: 0,
      utgst: 0,
      cess: 0,
      totalTax: -90,
      invoiceTotal: -590
    });
  });

  it('selects versioned tax rule config by invoiceDate', () => {
    expect(getActiveRuleConfig('2024-04-01')?.id).toBe('IN_GST_2017_V1');
    expect(getActiveRuleConfig('2026-01-15')?.id).toBe('IN_GST_2025_V2');
    expect(getActiveRuleConfig('2015-01-01')).toBeNull();
  });
});
