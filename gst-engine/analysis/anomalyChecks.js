import { round2 } from '../rules/taxRulesConfig.js';

export const DEFAULT_ANOMALY_CONFIG = Object.freeze({
  largeInvoiceAbsoluteInr: 100000,
  largeInvoiceMedianMultiplier: 5,
  invoiceGapThreshold: 1,
  highReturnRatePercent: 15,
  highReturnMinGrossSaleInr: 1000,
  minSampleForMedian: 3
});

function isReportableTx(tx) {
  const cat = tx?.classification?.gstCategory;
  const calc = tx?.calculatedTax;
  return (
    tx?.validation?.status !== 'ERROR' &&
    cat !== 'CANCELLED' &&
    cat !== 'NEEDS_REVIEW' &&
    Boolean(calc && calc.totalTax !== null && calc.taxableValue !== null)
  );
}

function collectRateGroups(txs) {
  const bySku = new Map();
  const byHsn = new Map();

  for (const tx of txs) {
    if (!isReportableTx(tx)) continue;
    const rate = tx.gstRate;
    if (rate === null || rate === undefined || !Number.isFinite(Number(rate))) continue;
    const rNum = round2(Number(rate));
    const tv = Math.abs(Number(tx.calculatedTax?.taxableValue || 0));

    const sku = String(tx.sku || '').trim().toUpperCase();
    if (sku) {
      if (!bySku.has(sku)) bySku.set(sku, { rates: new Set(), totalTaxable: 0, invoices: [] });
      const entry = bySku.get(sku);
      entry.rates.add(rNum);
      entry.totalTaxable = round2(entry.totalTaxable + tv);
      entry.invoices.push(tx.invoiceNumber);
    }

    const hsn = String(tx.hsnCode || '').trim();
    if (hsn) {
      if (!byHsn.has(hsn)) byHsn.set(hsn, { rates: new Set(), totalTaxable: 0, invoices: [] });
      const entry = byHsn.get(hsn);
      entry.rates.add(rNum);
      entry.totalTaxable = round2(entry.totalTaxable + tv);
      entry.invoices.push(tx.invoiceNumber);
    }
  }

  return { bySku, byHsn };
}

function checkRateChanges(currentTxs, previousTxs) {
  const warnings = [];
  const currGroups = collectRateGroups(currentTxs);
  const prevGroups = collectRateGroups(previousTxs || []);

  // Check SKU rate changes vs previous period, or multiple rates within current period
  for (const [sku, curr] of currGroups.bySku.entries()) {
    const prev = prevGroups.bySku.get(sku);
    const currRates = Array.from(curr.rates).sort((a, b) => a - b);
    const prevRates = prev ? Array.from(prev.rates).sort((a, b) => a - b) : [];

    const changedAcrossMonths =
      prev &&
      (currRates.length !== prevRates.length ||
        currRates.some((r, idx) => r !== prevRates[idx]));

    if (changedAcrossMonths) {
      warnings.push({
        code: 'ANOMALY_RATE_CHANGE_ACROSS_PERIODS',
        severity: 'WARNING',
        dimension: 'SKU',
        key: sku,
        message: `SKU "${sku}" GST rate changed from [${prevRates.join('%, ')}%] in prior period to [${currRates.join('%, ')}%] across taxable value ${curr.totalTaxable}`,
        metrics: {
          sku,
          previousRates: prevRates,
          currentRates: currRates,
          currentTaxableValue: curr.totalTaxable,
          previousTaxableValue: prev.totalTaxable,
          affectedInvoices: curr.invoices.slice(0, 10)
        }
      });
    } else if (!prev && currRates.length > 1) {
      warnings.push({
        code: 'ANOMALY_RATE_CHANGE_ACROSS_PERIODS',
        severity: 'WARNING',
        dimension: 'SKU',
        key: sku,
        message: `SKU "${sku}" used ${currRates.length} distinct GST rates [${currRates.join('%, ')}%] within the same batch (taxable value ${curr.totalTaxable})`,
        metrics: {
          sku,
          previousRates: [],
          currentRates: currRates,
          currentTaxableValue: curr.totalTaxable,
          affectedInvoices: curr.invoices.slice(0, 10)
        }
      });
    }
  }

  // Check HSN rate changes vs previous period (or intra-batch variance when no SKU triggered)
  for (const [hsn, curr] of currGroups.byHsn.entries()) {
    const prev = prevGroups.byHsn.get(hsn);
    const currRates = Array.from(curr.rates).sort((a, b) => a - b);
    const prevRates = prev ? Array.from(prev.rates).sort((a, b) => a - b) : [];

    const changedAcrossMonths =
      prev &&
      (currRates.length !== prevRates.length ||
        currRates.some((r, idx) => r !== prevRates[idx]));

    if (changedAcrossMonths) {
      warnings.push({
        code: 'ANOMALY_RATE_CHANGE_ACROSS_PERIODS',
        severity: 'WARNING',
        dimension: 'HSN',
        key: hsn,
        message: `HSN "${hsn}" GST rate changed from [${prevRates.join('%, ')}%] in prior period to [${currRates.join('%, ')}%] across taxable value ${curr.totalTaxable}`,
        metrics: {
          hsnCode: hsn,
          previousRates: prevRates,
          currentRates: currRates,
          currentTaxableValue: curr.totalTaxable,
          previousTaxableValue: prev.totalTaxable,
          affectedInvoices: curr.invoices.slice(0, 10)
        }
      });
    } else if (!prev && currRates.length > 1) {
      warnings.push({
        code: 'ANOMALY_RATE_CHANGE_ACROSS_PERIODS',
        severity: 'WARNING',
        dimension: 'HSN',
        key: hsn,
        message: `HSN "${hsn}" appeared with ${currRates.length} distinct GST rates [${currRates.join('%, ')}%] in the same batch (taxable value ${curr.totalTaxable})`,
        metrics: {
          hsnCode: hsn,
          previousRates: [],
          currentRates: currRates,
          currentTaxableValue: curr.totalTaxable,
          affectedInvoices: curr.invoices.slice(0, 10)
        }
      });
    }
  }

  return warnings;
}

function checkInvoiceSequenceGaps(currentTxs, config) {
  const warnings = [];
  const gapThreshold = Math.max(1, Number(config.invoiceGapThreshold || 1));

  // Include reportable and legitimately cancelled SALE numbers so cancelled invoices don't cause false gaps.
  const seriesMap = new Map();

  for (const tx of currentTxs) {
    if (tx?.validation?.status === 'ERROR') continue;
    const rawType = tx.transactionType;
    if (rawType !== 'SALE' && rawType !== 'CANCELLED') continue;
    const inv = String(tx.invoiceNumber || '').trim();
    const match = inv.match(/^(.*?)(\d+)$/);
    if (!match) continue;

    const prefix = match[1];
    const numStr = match[2];
    const seqNum = Number(numStr);
    if (!Number.isSafeInteger(seqNum)) continue;

    if (!seriesMap.has(prefix)) {
      seriesMap.set(prefix, { padWidth: numStr.length, items: new Map() });
    }
    const series = seriesMap.get(prefix);
    series.padWidth = Math.max(series.padWidth, numStr.length);
    if (!series.items.has(seqNum)) {
      series.items.set(seqNum, inv);
    }
  }

  for (const [prefix, series] of seriesMap.entries()) {
    const sortedNums = Array.from(series.items.keys()).sort((a, b) => a - b);
    for (let i = 1; i < sortedNums.length; i += 1) {
      const prevSeq = sortedNums[i - 1];
      const nextSeq = sortedNums[i];
      const missingCount = nextSeq - prevSeq - 1;
      if (missingCount >= gapThreshold) {
        const missingPreview = [];
        for (let m = prevSeq + 1; m < nextSeq && missingPreview.length < 5; m += 1) {
          missingPreview.push(`${prefix}${String(m).padStart(series.padWidth, '0')}`);
        }
        const prevInv = series.items.get(prevSeq);
        const nextInv = series.items.get(nextSeq);
        warnings.push({
          code: 'ANOMALY_INVOICE_SEQUENCE_GAP',
          severity: 'WARNING',
          dimension: 'INVOICE_SEQUENCE',
          key: `${prevInv}..${nextInv}`,
          message: `Invoice sequence gap in series "${prefix || '(numeric)'}": ${missingCount} missing number(s) between ${prevInv} (${prevSeq}) and ${nextInv} (${nextSeq}); threshold >= ${gapThreshold} (${missingPreview.join(', ')}${missingCount > 5 ? ', …' : ''})`,
          metrics: {
            prefix,
            previousInvoice: prevInv,
            nextInvoice: nextInv,
            previousSequence: prevSeq,
            nextSequence: nextSeq,
            missingCount,
            thresholdGap: gapThreshold,
            missingSample: missingPreview
          }
        });
      }
    }
  }

  return warnings;
}

function checkLargeInvoices(currentTxs, config) {
  const warnings = [];
  const positiveSales = currentTxs.filter(
    (tx) =>
      isReportableTx(tx) &&
      tx.transactionType === 'SALE' &&
      Number(tx.calculatedTax?.taxableValue || 0) > 0
  );

  if (positiveSales.length === 0) return warnings;

  const sortedValues = positiveSales
    .map((tx) => Number(tx.calculatedTax.taxableValue))
    .sort((a, b) => a - b);
  const mid = Math.floor(sortedValues.length / 2);
  const median =
    sortedValues.length % 2 === 1
      ? sortedValues[mid]
      : round2((sortedValues[mid - 1] + sortedValues[mid]) / 2);

  const mult = Number(config.largeInvoiceMedianMultiplier || 5);
  const absLimit = Number(config.largeInvoiceAbsoluteInr || 100000);
  const minSample = Number(config.minSampleForMedian || 3);

  const thresholdUsed =
    positiveSales.length >= minSample
      ? round2(Math.min(median * mult, absLimit))
      : absLimit;

  for (const tx of positiveSales) {
    const tv = round2(Number(tx.calculatedTax.taxableValue));
    const exceedsMedianRatio = positiveSales.length >= minSample && median > 0 && tv > median * mult;
    const exceedsAbsolute = absLimit > 0 && tv >= absLimit;

    if (exceedsMedianRatio || exceedsAbsolute) {
      const ratio = median > 0 ? round2(tv / median) : null;
      warnings.push({
        code: 'ANOMALY_LARGE_INVOICE',
        severity: 'WARNING',
        dimension: 'INVOICE',
        key: tx.invoiceNumber,
        message: `Unusually large invoice ${tx.invoiceNumber}: taxable value ${tv} (median ${median}, ratio ${ratio}x; threshold ${exceedsAbsolute ? `>= ${absLimit}` : `> ${mult}x median`})`,
        metrics: {
          invoiceNumber: tx.invoiceNumber,
          rowIndex: tx.rowIndex,
          taxableValue: tv,
          totalTax: round2(Number(tx.calculatedTax.totalTax || 0)),
          medianTaxableValue: median,
          ratioToMedian: ratio,
          thresholdMedianMultiplier: mult,
          thresholdAbsoluteInr: absLimit,
          effectiveThresholdInr: thresholdUsed
        }
      });
    }
  }

  return warnings;
}

function checkHighReturnRate(currentTxs, config) {
  const warnings = [];
  let grossSaleTaxable = 0;
  let creditNoteTaxable = 0;
  let creditNoteCount = 0;

  for (const tx of currentTxs) {
    if (!isReportableTx(tx)) continue;
    const tv = Number(tx.calculatedTax?.taxableValue || 0);
    if (tx.transactionType === 'SALE' && tv > 0) {
      grossSaleTaxable = round2(grossSaleTaxable + tv);
    } else if (tx.transactionType === 'CREDIT_NOTE') {
      creditNoteCount += 1;
      creditNoteTaxable = round2(creditNoteTaxable + Math.abs(tv));
    }
  }

  const minGross = Number(config.highReturnMinGrossSaleInr ?? 1000);
  const thresholdPct = Number(config.highReturnRatePercent ?? 15);

  if (grossSaleTaxable > 0 && grossSaleTaxable >= minGross) {
    const returnRatePct = round2((creditNoteTaxable / grossSaleTaxable) * 100);
    if (returnRatePct > thresholdPct) {
      warnings.push({
        code: 'ANOMALY_HIGH_RETURN_RATE',
        severity: 'WARNING',
        dimension: 'RETURN_RATE',
        key: 'BATCH',
        message: `High return rate of ${returnRatePct}% exceeds configured threshold ${thresholdPct}% (credit notes ${creditNoteTaxable} across ${creditNoteCount} row(s) vs gross sales ${grossSaleTaxable})`,
        metrics: {
          returnRatePercent: returnRatePct,
          thresholdPercent: thresholdPct,
          creditNoteTaxable,
          grossSaleTaxable,
          creditNoteCount
        }
      });
    }
  }

  return warnings;
}

/**
 * Runs all deterministic GST anomaly checks (no AI/LLM).
 * Every anomaly returns severity 'WARNING' along with the exact triggering numbers.
 */
export function detectBatchAnomalies(
  currentTransactions = [],
  { previousTransactions = [], config = {} } = {}
) {
  const resolvedConfig = {
    ...DEFAULT_ANOMALY_CONFIG,
    ...(config || {})
  };

  const anomalies = [
    ...checkRateChanges(currentTransactions, previousTransactions),
    ...checkInvoiceSequenceGaps(currentTransactions, resolvedConfig),
    ...checkLargeInvoices(currentTransactions, resolvedConfig),
    ...checkHighReturnRate(currentTransactions, resolvedConfig)
  ];

  return {
    config: resolvedConfig,
    warningCount: anomalies.length,
    anomalies
  };
}
