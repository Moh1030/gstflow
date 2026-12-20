import { describe, it, expect } from 'vitest';
import {
  processBatch,
  compareMonthlyPeriods,
  detectBatchAnomalies,
  computeGstinCheckDigit
} from '../index.js';

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

const SAMPLE_SELLER_WB = makeSampleGstin('19', 'AABCS1429B', '1');
const SAMPLE_BUYER_KA = makeSampleGstin('29', 'AAACP1234C', '1');

describe('Stage 6 deterministic month comparison & anomaly checks (SAMPLE fixtures)', () => {
  it('compares two months across taxable value, tax, returns, category, state & rate with top contributors', () => {
    const novBatch = processBatch([
      {
        sellerGstin: SAMPLE_SELLER_WB,
        invoiceNumber: 'SAMPLE-NOV-001',
        invoiceDate: '2026-11-05',
        transactionType: 'Shipment',
        hsnCode: '85183000',
        sku: 'SKU-HEADSET',
        shipFromStateCode: '19',
        placeOfSupplyCode: '29',
        taxableValue: 10000,
        gstRate: 18,
        reportedTax: { igst: 1800, cgst: 0, sgst: 0, total: 1800 }
      },
      {
        sellerGstin: SAMPLE_SELLER_WB,
        invoiceNumber: 'SAMPLE-NOV-002',
        invoiceDate: '2026-11-12',
        transactionType: 'Shipment',
        hsnCode: '61091000',
        sku: 'SKU-TSHIRT',
        shipFromStateCode: '19',
        placeOfSupplyCode: '19',
        buyerGstin: null,
        taxableValue: 5000,
        gstRate: 5,
        reportedTax: { igst: 0, cgst: 125, sgst: 125, total: 250 }
      }
    ]);

    const decBatch = processBatch([
      {
        sellerGstin: SAMPLE_SELLER_WB,
        invoiceNumber: 'SAMPLE-DEC-001',
        invoiceDate: '2026-12-03',
        transactionType: 'Shipment',
        hsnCode: '85183000',
        sku: 'SKU-HEADSET',
        shipFromStateCode: '19',
        placeOfSupplyCode: '29',
        buyerGstin: SAMPLE_BUYER_KA,
        taxableValue: 25000,
        gstRate: 18,
        reportedTax: { igst: 4500, cgst: 0, sgst: 0, total: 4500 }
      },
      {
        sellerGstin: SAMPLE_SELLER_WB,
        invoiceNumber: 'SAMPLE-CN-DEC-01',
        originalInvoiceNumber: 'SAMPLE-NOV-002',
        invoiceDate: '2026-12-10',
        transactionType: 'Refund',
        hsnCode: '61091000',
        sku: 'SKU-TSHIRT',
        shipFromStateCode: '19',
        placeOfSupplyCode: '19',
        taxableValue: -2000,
        gstRate: 5,
        reportedTax: { igst: 0, cgst: -50, sgst: -50, total: -100 }
      }
    ]);

    const cmp = compareMonthlyPeriods({
      previousPeriod: '2026-11',
      previousTransactions: novBatch.transactions,
      currentPeriod: '2026-12',
      currentTransactions: decBatch.transactions
    });

    expect(cmp.overall.taxableValue.previous).toBe(15000);
    expect(cmp.overall.taxableValue.current).toBe(23000);
    expect(cmp.overall.taxableValue.delta).toBe(8000);
    expect(cmp.overall.totalTax.delta).toBe(2350); // 4400 - 2050
    expect(cmp.overall.creditNoteAmount.previous).toBe(0);
    expect(cmp.overall.creditNoteAmount.current).toBe(2000);
    expect(cmp.overall.creditNoteAmount.delta).toBe(2000);

    expect(cmp.topContributingSkus[0].sku).toBe('SKU-HEADSET');
    expect(cmp.topContributingSkus[0].deltaTaxable).toBe(15000);
    expect(cmp.topContributingInvoices[0].invoiceNumber).toBe('SAMPLE-DEC-001');

    const b2bCat = cmp.byCategory.find((c) => c.key === 'B2B');
    expect(b2bCat.deltas.taxableValue.delta).toBe(25000);
    expect(b2bCat.topContributingInvoices[0].invoiceNumber).toBe('SAMPLE-DEC-001');

    const kaState = cmp.byState.find((s) => s.key === '29');
    expect(kaState.deltas.taxableValue.delta).toBe(15000);
    expect(kaState.topContributingSkus[0].sku).toBe('SKU-HEADSET');

    const rate18 = cmp.byTaxRate.find((r) => r.key === '18');
    expect(rate18.deltas.totalTax.delta).toBe(2700);
  });

  it('flags rate change for same SKU/HSN across periods, sequence gaps, large invoices, and high return rate as WARNINGs with exact numbers', () => {
    const prevBatch = processBatch([
      {
        sellerGstin: SAMPLE_SELLER_WB,
        invoiceNumber: 'SAMPLE-INV-0001',
        invoiceDate: '2026-11-02',
        transactionType: 'Shipment',
        hsnCode: '85183000',
        sku: 'SKU-WIDGET',
        shipFromStateCode: '19',
        placeOfSupplyCode: '29',
        taxableValue: 2000,
        gstRate: 18,
        reportedTax: { igst: 360, cgst: 0, sgst: 0, total: 360 }
      }
    ]);

    // Current month:
    // - SKU-WIDGET / HSN 85183000 changed from 18% -> 12%
    // - Series SAMPLE-INV-0010, SAMPLE-INV-0011 (Cancelled - consumed cleanly!), SAMPLE-INV-0014 -> gap of 2 missing (0012, 0013)
    // - SAMPLE-INV-0014 taxableValue 50,000 when median is 1,000 (50x > 5x threshold)
    // - Credit notes 15,000 vs gross sales 53,000 = 28.3% (> 15% threshold)
    const currBatch = processBatch([
      {
        sellerGstin: SAMPLE_SELLER_WB,
        invoiceNumber: 'SAMPLE-INV-0010',
        invoiceDate: '2026-12-01',
        transactionType: 'Shipment',
        hsnCode: '85183000',
        sku: 'SKU-WIDGET',
        shipFromStateCode: '19',
        placeOfSupplyCode: '19',
        taxableValue: 1000,
        gstRate: 12,
        reportedTax: { igst: 0, cgst: 60, sgst: 60, total: 120 }
      },
      {
        sellerGstin: SAMPLE_SELLER_WB,
        invoiceNumber: 'SAMPLE-INV-0011',
        invoiceDate: '2026-12-02',
        transactionType: 'Cancel',
        hsnCode: '85183000',
        sku: 'SKU-WIDGET',
        shipFromStateCode: '19',
        placeOfSupplyCode: '19',
        taxableValue: 0,
        gstRate: 12,
        reportedTax: { igst: 0, cgst: 0, sgst: 0, total: 0 }
      },
      {
        sellerGstin: SAMPLE_SELLER_WB,
        invoiceNumber: 'SAMPLE-INV-0014',
        invoiceDate: '2026-12-04',
        transactionType: 'Shipment',
        hsnCode: '61091000',
        sku: 'SKU-SMALL',
        shipFromStateCode: '19',
        placeOfSupplyCode: '29',
        taxableValue: 50000,
        gstRate: 5,
        reportedTax: { igst: 2500, cgst: 0, sgst: 0, total: 2500 }
      },
      {
        sellerGstin: SAMPLE_SELLER_WB,
        invoiceNumber: 'SAMPLE-INV-0015',
        invoiceDate: '2026-12-05',
        transactionType: 'Shipment',
        hsnCode: '61091000',
        sku: 'SKU-SMALL',
        shipFromStateCode: '19',
        placeOfSupplyCode: '29',
        taxableValue: 1000,
        gstRate: 5,
        reportedTax: { igst: 50, cgst: 0, sgst: 0, total: 50 }
      },
      {
        sellerGstin: SAMPLE_SELLER_WB,
        invoiceNumber: 'SAMPLE-INV-0016',
        invoiceDate: '2026-12-06',
        transactionType: 'Shipment',
        hsnCode: '61091000',
        sku: 'SKU-SMALL',
        shipFromStateCode: '19',
        placeOfSupplyCode: '29',
        taxableValue: 1000,
        gstRate: 5,
        reportedTax: { igst: 50, cgst: 0, sgst: 0, total: 50 }
      },
      {
        sellerGstin: SAMPLE_SELLER_WB,
        invoiceNumber: 'SAMPLE-CN-0001',
        originalInvoiceNumber: 'SAMPLE-INV-0014',
        invoiceDate: '2026-12-09',
        transactionType: 'Refund',
        hsnCode: '61091000',
        sku: 'SKU-SMALL',
        shipFromStateCode: '19',
        placeOfSupplyCode: '29',
        taxableValue: -15000,
        gstRate: 5,
        reportedTax: { igst: -750, cgst: 0, sgst: 0, total: -750 }
      }
    ]);

    const report = detectBatchAnomalies(currBatch.transactions, {
      previousTransactions: prevBatch.transactions
    });

    const codes = report.anomalies.map((a) => a.code);
    expect(codes).toContain('ANOMALY_RATE_CHANGE_ACROSS_PERIODS');
    expect(codes).toContain('ANOMALY_INVOICE_SEQUENCE_GAP');
    expect(codes).toContain('ANOMALY_LARGE_INVOICE');
    expect(codes).toContain('ANOMALY_HIGH_RETURN_RATE');

    for (const anomaly of report.anomalies) {
      expect(anomaly.severity).toBe('WARNING');
    }

    const rateAlert = report.anomalies.find(
      (a) => a.code === 'ANOMALY_RATE_CHANGE_ACROSS_PERIODS' && a.dimension === 'SKU'
    );
    expect(rateAlert.metrics.previousRates).toEqual([18]);
    expect(rateAlert.metrics.currentRates).toEqual([12]);

    const gapAlert = report.anomalies.find((a) => a.code === 'ANOMALY_INVOICE_SEQUENCE_GAP');
    expect(gapAlert.metrics.previousInvoice).toBe('SAMPLE-INV-0011');
    expect(gapAlert.metrics.nextInvoice).toBe('SAMPLE-INV-0014');
    expect(gapAlert.metrics.missingCount).toBe(2);
    expect(gapAlert.metrics.missingSample).toEqual(['SAMPLE-INV-0012', 'SAMPLE-INV-0013']);

    const largeAlert = report.anomalies.find((a) => a.code === 'ANOMALY_LARGE_INVOICE');
    expect(largeAlert.metrics.invoiceNumber).toBe('SAMPLE-INV-0014');
    expect(largeAlert.metrics.taxableValue).toBe(50000);
    expect(largeAlert.metrics.medianTaxableValue).toBe(1000);
    expect(largeAlert.metrics.ratioToMedian).toBe(50);

    const returnAlert = report.anomalies.find((a) => a.code === 'ANOMALY_HIGH_RETURN_RATE');
    expect(returnAlert.metrics.returnRatePercent).toBe(28.3);
    expect(returnAlert.metrics.thresholdPercent).toBe(15);

    // Raising return threshold to 30% + gap threshold to 5 silences those configured checks
    const relaxed = detectBatchAnomalies(currBatch.transactions, {
      previousTransactions: prevBatch.transactions,
      config: { highReturnRatePercent: 30, invoiceGapThreshold: 5 }
    });
    expect(relaxed.anomalies.some((a) => a.code === 'ANOMALY_HIGH_RETURN_RATE')).toBe(false);
    expect(relaxed.anomalies.some((a) => a.code === 'ANOMALY_INVOICE_SEQUENCE_GAP')).toBe(false);
  });
});
