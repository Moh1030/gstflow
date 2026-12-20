import { describe, it, expect } from 'vitest';
import { processBatch } from '../index.js';
import { makeSampleTx, SAMPLE_BUYER_GSTIN_KA } from './testHelpers.js';

describe('gst-engine batch summaries & reconciliation', () => {
  it('reconciles sales, credit notes, cancelled orders, and multi-summary totals accurately', () => {
    const rows = [
      // 1. Valid B2B interstate sale: 2000 @ 18% -> IGST 360
      makeSampleTx({
        rowIndex: 1,
        invoiceNumber: 'SAMPLE-001',
        shipFromStateCode: '27',
        placeOfSupplyCode: '29',
        buyerGstin: SAMPLE_BUYER_GSTIN_KA,
        hsnCode: '61091000',
        principalAmount: 2000,
        gstRate: 18
      }),
      // 2. Valid B2CS intrastate sale: 1000 @ 12% -> CGST 60 + SGST 60
      makeSampleTx({
        rowIndex: 2,
        invoiceNumber: 'SAMPLE-002',
        shipFromStateCode: '27',
        placeOfSupplyCode: '27',
        buyerGstin: null,
        hsnCode: '64052000',
        sku: 'SAMPLE-SKU-2',
        principalAmount: 1000,
        gstRate: 12
      }),
      // 3. Valid CDNR credit note: -500 @ 18% -> IGST -90
      makeSampleTx({
        rowIndex: 3,
        invoiceNumber: 'SAMPLE-CN-001',
        transactionType: 'CREDIT_NOTE',
        originalInvoiceNumber: 'SAMPLE-001',
        shipFromStateCode: '27',
        placeOfSupplyCode: '29',
        buyerGstin: SAMPLE_BUYER_GSTIN_KA,
        hsnCode: '61091000',
        principalAmount: 500,
        gstRate: 18
      }),
      // 4. Cancelled order: excluded from reportable totals
      makeSampleTx({
        rowIndex: 4,
        invoiceNumber: 'SAMPLE-003',
        transactionType: 'CANCELLED',
        principalAmount: 9999,
        gstRate: 18
      }),
      // 5. Invalid rate row (ERROR): excluded from reportable totals
      makeSampleTx({
        rowIndex: 5,
        invoiceNumber: 'SAMPLE-ERR-001',
        principalAmount: 500,
        gstRate: 17
      })
    ];

    const result = processBatch(rows);

    expect(result.ok).toBe(true);
    expect(result.summaries.totalRows).toBe(5);
    expect(result.summaries.statusCounts).toEqual({
      VALID: 4,
      WARNING: 0,
      ERROR: 1
    });

    // Net reportable: 2000 + 1000 - 500 = 2500
    // Net tax: 360 + 120 - 90 = 390
    expect(result.summaries.reportableTotals.taxableValue).toBe(2500);
    expect(result.summaries.reportableTotals.igst).toBe(270);
    expect(result.summaries.reportableTotals.cgst).toBe(60);
    expect(result.summaries.reportableTotals.sgst).toBe(60);
    expect(result.summaries.reportableTotals.totalTax).toBe(390);
    expect(result.summaries.reportableTotals.invoiceTotal).toBe(2890);

    expect(result.summaries.reconciliation.isReconciled).toBe(true);
    expect(result.summaries.hsnSummary).toHaveLength(2); // 61091000@18% and 61091000@12%
    expect(result.summaries.stateSummary).toHaveLength(2); // 29 INTERSTATE and 27 INTRASTATE
    expect(result.summaries.taxRateSummary).toHaveLength(2); // 18% and 12%
  });
});
