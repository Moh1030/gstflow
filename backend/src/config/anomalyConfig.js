import { DEFAULT_ANOMALY_CONFIG } from '@gstflow/gst-engine';

export function getAnomalyConfig(overrides = {}) {
  const fromEnv = {
    largeInvoiceAbsoluteInr: process.env.ANOMALY_LARGE_INVOICE_INR
      ? Number(process.env.ANOMALY_LARGE_INVOICE_INR)
      : DEFAULT_ANOMALY_CONFIG.largeInvoiceAbsoluteInr,
    largeInvoiceMedianMultiplier: process.env.ANOMALY_LARGE_INVOICE_MULTIPLIER
      ? Number(process.env.ANOMALY_LARGE_INVOICE_MULTIPLIER)
      : DEFAULT_ANOMALY_CONFIG.largeInvoiceMedianMultiplier,
    invoiceGapThreshold: process.env.ANOMALY_INVOICE_GAP_THRESHOLD
      ? Number(process.env.ANOMALY_INVOICE_GAP_THRESHOLD)
      : DEFAULT_ANOMALY_CONFIG.invoiceGapThreshold,
    highReturnRatePercent: process.env.ANOMALY_HIGH_RETURN_RATE_PCT
      ? Number(process.env.ANOMALY_HIGH_RETURN_RATE_PCT)
      : DEFAULT_ANOMALY_CONFIG.highReturnRatePercent,
    highReturnMinGrossSaleInr: process.env.ANOMALY_HIGH_RETURN_MIN_SALES_INR
      ? Number(process.env.ANOMALY_HIGH_RETURN_MIN_SALES_INR)
      : DEFAULT_ANOMALY_CONFIG.highReturnMinGrossSaleInr,
    minSampleForMedian: process.env.ANOMALY_MIN_SAMPLE_FOR_MEDIAN
      ? Number(process.env.ANOMALY_MIN_SAMPLE_FOR_MEDIAN)
      : DEFAULT_ANOMALY_CONFIG.minSampleForMedian
  };

  const cleanOverrides = {};
  for (const [k, v] of Object.entries(overrides || {})) {
    if (v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v))) {
      cleanOverrides[k] = Number(v);
    }
  }

  return {
    ...fromEnv,
    ...cleanOverrides
  };
}
