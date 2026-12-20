/**
 * Versioned HSN-to-GST-Rate lookup configuration.
 *
 * Each entry must include `valid_from`, `valid_to` (null if open-ended),
 * and CA verification metadata.
 *
 * Expected entry shape:
 * {
 *   hsnCode: '85183000',
 *   allowedRates: [18], // array of permitted GST % slabs for this HSN
 *   valid_from: '2017-07-01',
 *   valid_to: null,
 *   caVerification: 'TODO: verify with CA'
 * }
 *
 * Intentionally shipped empty so no unverified tariff rates are invented.
 * Add only CA-verified entries provided for the seller's catalog.
 */
export const HSN_RATE_TABLE = Object.freeze([]);

/**
 * Finds the active HSN-to-rate rule for a given HSN code and ISO invoice date.
 * Returns null when no rule is configured or active for that date.
 */
export function getHsnRateRule(hsnCode, invoiceDate, hsnRateTable = HSN_RATE_TABLE) {
  const normalizedHsn = String(hsnCode || '').trim();
  if (!normalizedHsn || !Array.isArray(hsnRateTable) || hsnRateTable.length === 0) {
    return null;
  }

  for (const entry of hsnRateTable) {
    if (!entry || String(entry.hsnCode || '').trim() !== normalizedHsn) {
      continue;
    }
    if (invoiceDate) {
      if (entry.valid_from && invoiceDate < entry.valid_from) {
        continue;
      }
      if (entry.valid_to !== null && entry.valid_to !== undefined && invoiceDate > entry.valid_to) {
        continue;
      }
    }
    return entry;
  }

  return null;
}
