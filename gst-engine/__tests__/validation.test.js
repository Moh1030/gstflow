import { describe, it, expect } from 'vitest';
import {
  processTransaction,
  processBatch,
  validateGstin,
  normalizeToIstDate,
  HSN_RATE_TABLE,
  TAX_RULES_VERSIONS
} from '../index.js';
import {
  makeSampleTx,
  makeSampleGstin,
  SAMPLE_BUYER_GSTIN_KA,
  SAMPLE_SELLER_GSTIN_MH
} from './testHelpers.js';

describe('gst-engine validation', () => {
  it('validates GSTIN format, state code, and Mod-36 checksum', () => {
    const valid = validateGstin(SAMPLE_BUYER_GSTIN_KA);
    expect(valid.valid).toBe(true);
    expect(valid.stateCode).toBe('29');

    // Corrupt last check digit
    const badCheckChar = SAMPLE_BUYER_GSTIN_KA.endsWith('A') ? 'B' : 'A';
    const tampered = SAMPLE_BUYER_GSTIN_KA.slice(0, 14) + badCheckChar;
    const invalidChecksum = validateGstin(tampered);
    expect(invalidChecksum.valid).toBe(false);
    expect(invalidChecksum.reason).toContain('checksum');

    // Invalid state code 99
    const invalidState = validateGstin(makeSampleGstin('99', 'AAACP1234C', '1'));
    expect(invalidState.valid).toBe(false);
    expect(invalidState.reason).toContain('state code');
  });

  it('flags invalid GSTIN on a transaction as ERROR', () => {
    const res = processTransaction(
      makeSampleTx({
        buyerGstin: '27ABCDE1234F1Z9'
      })
    );
    expect(res.validation.status).toBe('ERROR');
    expect(res.validation.issues.some((i) => i.code === 'INVALID_BUYER_GSTIN')).toBe(true);
  });

  it('flags wrong GST tax rate (not in allowed slabs)', () => {
    const res = processTransaction(
      makeSampleTx({
        gstRate: 15
      })
    );
    expect(res.validation.status).toBe('ERROR');
    expect(res.validation.issues.some((i) => i.code === 'INVALID_GST_RATE')).toBe(true);
  });

  it('flags invalid dates and missing required fields', () => {
    const res = processTransaction(
      makeSampleTx({
        invoiceNumber: '',
        invoiceDate: '2025-02-30',
        hsnCode: ''
      })
    );
    const codes = res.validation.issues.map((i) => i.code);
    expect(res.validation.status).toBe('ERROR');
    expect(codes).toContain('MISSING_INVOICE_NUMBER');
    expect(codes).toContain('INVALID_INVOICE_DATE');
    expect(codes).toContain('MISSING_HSN_CODE');
  });

  it('flags tax type mismatch and reported tax calculation mismatch', () => {
    const res = processTransaction(
      makeSampleTx({
        shipFromStateCode: '27',
        placeOfSupplyCode: '27',
        principalAmount: 1000,
        gstRate: 18,
        reportedTax: {
          igst: 180,
          cgst: 0,
          sgst: 0,
          utgst: 0,
          cess: 0,
          total: 180
        }
      })
    );

    expect(res.validation.status).toBe('ERROR');
    expect(res.validation.issues.some((i) => i.code === 'TAX_TYPE_MISMATCH')).toBe(true);

    const amountMismatch = processTransaction(
      makeSampleTx({
        shipFromStateCode: '27',
        placeOfSupplyCode: '29',
        principalAmount: 1000,
        gstRate: 18,
        reportedTax: {
          igst: 150,
          cgst: 0,
          sgst: 0,
          utgst: 0,
          cess: 0,
          total: 150
        }
      })
    );
    expect(amountMismatch.validation.status).toBe('WARNING');
    expect(amountMismatch.validation.issues.some((i) => i.code === 'TAX_CALCULATION_MISMATCH')).toBe(true);
  });

  it('detects duplicate invoices and re-uploaded identical rows without double counting', () => {
    const row1 = makeSampleTx({
      rowIndex: 1,
      invoiceNumber: 'SAMPLE-INV-100',
      sku: null,
      principalAmount: 1000,
      gstRate: 18
    });
    const row2Duplicate = makeSampleTx({
      rowIndex: 2,
      invoiceNumber: 'SAMPLE-INV-100',
      sku: null,
      principalAmount: 1000,
      gstRate: 18
    });

    const batch = processBatch([row1, row2Duplicate]);
    expect(batch.ok).toBe(true);
    expect(batch.transactions[0].validation.status).toBe('VALID');
    expect(batch.transactions[1].validation.status).toBe('ERROR');
    expect(batch.transactions[1].validation.issues.some((i) => i.code === 'DUPLICATE_INVOICE')).toBe(true);

    // Duplicate error row must NOT be double-counted in reportable totals
    expect(batch.summaries.reportableTotals.taxableValue).toBe(1000);
    expect(batch.summaries.reportableTotals.totalTax).toBe(180);
  });

  it('returns EMPTY_DATASET error when input batch is empty', () => {
    const empty = processBatch([]);
    expect(empty.ok).toBe(false);
    expect(empty.error.code).toBe('EMPTY_DATASET');
  });

  it('warns when Ship-From state differs from supplier state derived from seller GSTIN', () => {
    const res = processTransaction(
      makeSampleTx({
        sellerGstin: SAMPLE_SELLER_GSTIN_MH,
        shipFromStateCode: '29',
        placeOfSupplyCode: '29'
      })
    );
    expect(res.supplierStateCode).toBe('27');
    expect(res.placeOfSupplyCode).toBe('29');
    expect(res.classification.supplyType).toBe('INTERSTATE');
    expect(res.validation.status).toBe('WARNING');
    expect(res.validation.issues.some((i) => i.code === 'SELLER_STATE_MISMATCH')).toBe(true);
  });

  it('ships HSN_RATE_TABLE empty without invented tariff entries and warns on HSN rate mismatch', () => {
    expect(HSN_RATE_TABLE).toEqual([]);

    const SAMPLE_HSN_TABLE = [
      {
        hsnCode: '85183000',
        allowedRates: [18],
        valid_from: '2017-07-01',
        valid_to: null,
        caVerification: 'TODO: verify with CA'
      }
    ];

    const mismatch = processTransaction(
      makeSampleTx({
        hsnCode: '85183000',
        gstRate: 5,
        invoiceDate: '2026-11-11'
      }),
      { hsnRateTable: SAMPLE_HSN_TABLE }
    );
    expect(mismatch.validation.status).toBe('WARNING');
    expect(mismatch.validation.issues.some((i) => i.code === 'HSN_RATE_MISMATCH')).toBe(true);
    expect(mismatch.validation.issues.some((i) => i.severity === 'ERROR')).toBe(false);

    // Outside valid_from / valid_to window should not trigger mismatch
    const expiredTable = [
      {
        hsnCode: '85183000',
        allowedRates: [12],
        valid_from: '2017-07-01',
        valid_to: '2020-03-31',
        caVerification: 'TODO: verify with CA'
      }
    ];
    const outsideWindow = processTransaction(
      makeSampleTx({
        hsnCode: '85183000',
        gstRate: 18,
        invoiceDate: '2026-11-11'
      }),
      { hsnRateTable: expiredTable }
    );
    expect(outsideWindow.validation.status).toBe('VALID');
  });

  it('warns only on minority rate rows when same HSN/SKU has a dominant rate, and flags all when tied', () => {
    // Case 1: Dominant rate (2 rows @ 18%, 1 minority row @ 5%)
    const dominantBatch = processBatch([
      makeSampleTx({
        rowIndex: 1,
        invoiceNumber: 'SAMPLE-INV-A',
        hsnCode: '85183000',
        sku: 'SAMPLE-SKU-SAME',
        gstRate: 18
      }),
      makeSampleTx({
        rowIndex: 2,
        invoiceNumber: 'SAMPLE-INV-B',
        hsnCode: '85183000',
        sku: 'SAMPLE-SKU-SAME',
        gstRate: 18
      }),
      makeSampleTx({
        rowIndex: 3,
        invoiceNumber: 'SAMPLE-INV-C',
        hsnCode: '85183000',
        sku: 'SAMPLE-SKU-SAME',
        gstRate: 5
      })
    ]);

    expect(dominantBatch.ok).toBe(true);
    expect(dominantBatch.transactions[0].validation.status).toBe('VALID');
    expect(dominantBatch.transactions[1].validation.status).toBe('VALID');
    expect(dominantBatch.transactions[2].validation.status).toBe('WARNING');

    const hsnIssue = dominantBatch.transactions[2].validation.issues.find(
      (i) => i.code === 'INCONSISTENT_HSN_RATE'
    );
    const skuIssue = dominantBatch.transactions[2].validation.issues.find(
      (i) => i.code === 'INCONSISTENT_SKU_RATE'
    );
    expect(hsnIssue.message).toContain('18%');
    expect(hsnIssue.message).toContain('2 row(s)');
    expect(skuIssue.message).toContain('18%');
    expect(skuIssue.message).toContain('2 row(s)');

    // Case 2: Tied rates (1 row @ 18%, 1 row @ 5%) -> both rows flagged
    const tiedBatch = processBatch([
      makeSampleTx({
        rowIndex: 1,
        invoiceNumber: 'SAMPLE-TIE-1',
        hsnCode: '85183000',
        sku: 'SAMPLE-SKU-TIE',
        gstRate: 18
      }),
      makeSampleTx({
        rowIndex: 2,
        invoiceNumber: 'SAMPLE-TIE-2',
        hsnCode: '85183000',
        sku: 'SAMPLE-SKU-TIE',
        gstRate: 5
      })
    ]);

    for (const tx of tiedBatch.transactions) {
      expect(tx.validation.status).toBe('WARNING');
      const hsnTie = tx.validation.issues.find((i) => i.code === 'INCONSISTENT_HSN_RATE');
      const skuTie = tx.validation.issues.find((i) => i.code === 'INCONSISTENT_SKU_RATE');
      expect(hsnTie.message).toContain('tied');
      expect(skuTie.message).toContain('tied');
    }
  });

  it('classifies Cancel rows without invoice number as CANCELLED with INFO flag and no ERROR', () => {
    const batch = processBatch([
      makeSampleTx({
        rowIndex: 1,
        invoiceNumber: 'SAMPLE-SALE-1',
        principalAmount: 1000,
        gstRate: 18
      }),
      makeSampleTx({
        rowIndex: 2,
        invoiceNumber: '',
        transactionType: 'Cancel',
        principalAmount: 800,
        gstRate: 18
      })
    ]);

    const cancelRow = batch.transactions[1];
    expect(cancelRow.classification.gstCategory).toBe('CANCELLED');
    expect(cancelRow.validation.status).toBe('VALID');
    expect(cancelRow.validation.issues).toHaveLength(1);
    expect(cancelRow.validation.issues[0]).toMatchObject({
      code: 'CANCELLED_TRANSACTION',
      severity: 'INFO'
    });
    // Excluded from reportable totals
    expect(batch.summaries.reportableTotals.count).toBe(1);
    expect(batch.summaries.reportableTotals.taxableValue).toBe(1000);
  });

  it('converts timestamps to IST using their own offset (18:30 UTC month-end boundary cases)', () => {
    expect(normalizeToIstDate('2026-11-30T18:29:59+00:00')).toBe('2026-11-30');
    expect(normalizeToIstDate('2026-11-30T18:30:00+00:00')).toBe('2026-12-01');
    expect(normalizeToIstDate('2026-03-31T18:30:00Z')).toBe('2026-04-01');
    expect(normalizeToIstDate('2026-02-28T18:30:00+00:00')).toBe('2026-03-01');
    expect(normalizeToIstDate('2026-11-30T23:45:00+05:30')).toBe('2026-11-30');
    expect(normalizeToIstDate('2026-11-30T14:00:00-05:00')).toBe('2026-12-01');

    const rolloverTx = processTransaction(
      makeSampleTx({
        invoiceDate: '2026-11-30T18:30:00+00:00'
      })
    );
    expect(rolloverTx.invoiceDate).toBe('2026-12-01');
    expect(rolloverTx.validation.status).toBe('VALID');
  });

  it('outputs both source-reported and computed tax and flags component amount differences', () => {
    const res = processTransaction(
      makeSampleTx({
        shipFromStateCode: '27',
        placeOfSupplyCode: '27',
        principalAmount: 1000,
        gstRate: 18,
        reportedTax: {
          igst: 0,
          cgst: 95,
          sgst: 85,
          utgst: 0,
          cess: 0,
          total: 180
        }
      })
    );

    expect(res.reportedTax).toEqual({
      igst: 0,
      cgst: 95,
      sgst: 85,
      utgst: 0,
      cess: 0,
      total: 180
    });
    expect(res.calculatedTax.cgst).toBe(90);
    expect(res.calculatedTax.sgst).toBe(90);
    expect(res.taxComparison.hasDifference).toBe(true);
    expect(res.taxComparison.differences).toMatchObject({
      cgst: 5,
      sgst: -5,
      total: 0
    });
    expect(res.validation.status).toBe('WARNING');
    expect(res.validation.issues.some((i) => i.code === 'TAX_COMPONENT_MISMATCH')).toBe(true);
  });

  it('warns when a credit note original invoice is not found in the upload', () => {
    const batch = processBatch([
      makeSampleTx({
        rowIndex: 1,
        invoiceNumber: 'SAMPLE-INV-PRESENT',
        transactionType: 'SALE',
        principalAmount: 1000,
        gstRate: 18
      }),
      makeSampleTx({
        rowIndex: 2,
        invoiceNumber: 'SAMPLE-CN-MATCHED',
        transactionType: 'CREDIT_NOTE',
        originalInvoiceNumber: 'SAMPLE-INV-PRESENT',
        principalAmount: 200,
        gstRate: 18
      }),
      makeSampleTx({
        rowIndex: 3,
        invoiceNumber: 'SAMPLE-CN-ORPHAN',
        transactionType: 'CREDIT_NOTE',
        originalInvoiceNumber: 'SAMPLE-INV-PRIOR-MONTH',
        principalAmount: 200,
        gstRate: 18
      })
    ]);

    expect(batch.transactions[1].validation.issues.some((i) => i.code === 'ORIGINAL_INVOICE_NOT_IN_UPLOAD')).toBe(false);
    expect(batch.transactions[2].validation.status).toBe('WARNING');
    expect(batch.transactions[2].validation.issues.some((i) => i.code === 'ORIGINAL_INVOICE_NOT_IN_UPLOAD')).toBe(true);
  });

  it('keeps B2CL threshold and valid GST slabs in versioned rules config', () => {
    expect(TAX_RULES_VERSIONS.length).toBeGreaterThanOrEqual(2);
    for (const rule of TAX_RULES_VERSIONS) {
      expect(typeof rule.b2clThresholdInr).toBe('number');
      expect(Array.isArray(rule.allowedRates)).toBe(true);
      expect(typeof rule.taxComparisonToleranceInr).toBe('number');
    }
  });
});
