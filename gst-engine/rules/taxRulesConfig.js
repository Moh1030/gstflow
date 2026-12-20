/**
 * Versioned GST Rule Configuration.
 *
 * Rules are selected deterministically using invoiceDate (`valid_from` <= date <= `valid_to`)
 * rather than being hardcoded inside classification or calculation logic.
 *
 * TODO: CA verification — Verify rate slabs, B2CL threshold, and any period-specific
 * notifications (for example, GST Council rate changes effective after a specific date)
 * before using in live statutory preparation.
 */

export const TAX_RULES_VERSIONS = Object.freeze([
  {
    id: 'IN_GST_2017_V1',
    description: 'Standard Indian GST baseline rules (GSTR-1 structure)',
    valid_from: '2017-07-01',
    valid_to: '2025-09-21',
    // TODO: verify with CA — Confirm applicable GST rate slabs for seller's HSNs under CBIC notifications
    allowedRates: Object.freeze([0, 0.25, 3, 5, 12, 18, 28]),
    // TODO: verify with CA — Confirm GSTR-1 Table 5 (B2CL) invoice value threshold notified by CBIC/GSTN
    b2clThresholdInr: 250000,
    // TODO: verify with CA — Confirm acceptable rounding tolerance (INR) for reported vs computed tax comparison
    taxComparisonToleranceInr: 0.01,
    taxMismatchToleranceInr: 1.0
  },
  {
    id: 'IN_GST_2025_V2',
    description: 'Post-Sep 2025 versioned slot (update slabs/thresholds per verified CBIC notification)',
    valid_from: '2025-09-22',
    valid_to: null,
    // TODO: verify with CA — Update allowedRates if new CBIC rate notifications apply for this period
    allowedRates: Object.freeze([0, 0.25, 3, 5, 12, 18, 28, 40]),
    // TODO: verify with CA — Confirm current B2CL threshold for this filing period
    b2clThresholdInr: 250000,
    // TODO: verify with CA — Confirm acceptable rounding tolerance (INR) for reported vs computed tax comparison
    taxComparisonToleranceInr: 0.01,
    taxMismatchToleranceInr: 1.0
  }
]);

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIMESTAMP_WITH_OFFSET_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})$/i;
const IST_OFFSET_MINUTES = 330; // UTC+05:30

/**
 * Validates an ISO YYYY-MM-DD date string strictly (including calendar validity like Feb 30).
 */
export function isValidIsoDate(dateStr) {
  if (typeof dateStr !== 'string' || !ISO_DATE_REGEX.test(dateStr)) {
    return false;
  }
  const [year, month, day] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Converts a date or ISO timestamp with timezone offset to its IST (UTC+05:30)
 * calendar date (YYYY-MM-DD) using the timestamp's own offset.
 *
 * Plain YYYY-MM-DD values are returned as-is if calendar-valid.
 * Invalid values are returned trimmed (un-coerced) so validation flags them.
 */
export function normalizeToIstDate(dateInput) {
  if (dateInput === null || dateInput === undefined) {
    return '';
  }
  const trimmed = String(dateInput).trim();
  if (trimmed === '') {
    return '';
  }

  if (ISO_DATE_REGEX.test(trimmed)) {
    return trimmed;
  }

  const tsMatch = trimmed.match(ISO_TIMESTAMP_WITH_OFFSET_REGEX);
  if (!tsMatch) {
    return trimmed;
  }

  const year = Number(tsMatch[1]);
  const month = Number(tsMatch[2]);
  const day = Number(tsMatch[3]);
  const hour = Number(tsMatch[4]);
  const minute = Number(tsMatch[5]);
  const second = Number(tsMatch[6]);
  const offsetToken = tsMatch[7].toUpperCase();

  // Validate source calendar date & time components strictly before shifting
  const datePart = `${tsMatch[1]}-${tsMatch[2]}-${tsMatch[3]}`;
  if (!isValidIsoDate(datePart) || hour > 23 || minute > 59 || second > 59) {
    return trimmed;
  }

  let offsetMinutes = 0;
  if (offsetToken !== 'Z') {
    const sign = offsetToken.startsWith('-') ? -1 : 1;
    const digits = offsetToken.slice(1).replace(':', '');
    const offHours = Number(digits.slice(0, 2));
    const offMins = Number(digits.slice(2, 4));
    if (offHours > 14 || offMins > 59) {
      return trimmed;
    }
    offsetMinutes = sign * (offHours * 60 + offMins);
  }

  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second) - offsetMinutes * 60_000;
  const istDate = new Date(utcMs + IST_OFFSET_MINUTES * 60_000);

  const istYear = istDate.getUTCFullYear();
  const istMonth = String(istDate.getUTCMonth() + 1).padStart(2, '0');
  const istDay = String(istDate.getUTCDate()).padStart(2, '0');
  return `${istYear}-${istMonth}-${istDay}`;
}

/**
 * Selects the active GST rule configuration for a given ISO invoice date.
 * Returns null if the date is invalid or predates GST implementation.
 */
export function getActiveRuleConfig(invoiceDate, rules = TAX_RULES_VERSIONS) {
  if (!isValidIsoDate(invoiceDate)) {
    return null;
  }

  for (const rule of rules) {
    const afterStart = invoiceDate >= rule.valid_from;
    const beforeEnd = rule.valid_to === null || invoiceDate <= rule.valid_to;
    if (afterStart && beforeEnd) {
      return rule;
    }
  }

  return null;
}

/**
 * Deterministic rounding to 2 decimal places (paise precision).
 */
export function round2(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return NaN;
  }
  const sign = value < 0 ? -1 : 1;
  const abs = Math.abs(value);
  const rounded = Math.round((abs + 1e-12) * 100) / 100;
  const result = sign * rounded;
  return result === 0 ? 0 : result;
}
