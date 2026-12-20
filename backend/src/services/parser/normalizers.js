const MONTH_MAP = Object.freeze({
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12
});

/**
 * Normalizes a CSV header name for case- and whitespace-insensitive matching.
 */
export function normalizeHeader(header) {
  return String(header ?? '')
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * Checks whether a calendar date (year, month 1-12, day 1-31) is valid.
 */
function formatVerifiedIsoDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return null;
  }
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return `${year}-${mm}-${dd}`;
}

/**
 * Parses Indian numbers (e.g. "1,00,000.00", "₹1,23,456.78", "Rs. 500", "(1,000.00)")
 * and standard numeric strings into finite JS numbers.
 * Returns null for blank values, and NaN for invalid non-numeric values.
 */
export function parseIndianNumber(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : NaN;
  }

  const trimmed = String(value).trim();
  if (trimmed === '') {
    return null;
  }

  let working = trimmed;
  let isNegative = false;

  // Accounting-style parentheses e.g. "(1,180.00)"
  if (/^\(.*\)$/.test(working)) {
    isNegative = true;
    working = working.slice(1, -1).trim();
  }

  // Strip common INR currency markers
  working = working.replace(/^(₹|rs\.?|inr)\s*/i, '').trim();

  // Handle leading + or -
  if (working.startsWith('-')) {
    isNegative = !isNegative;
    working = working.slice(1).trim();
  } else if (working.startsWith('+')) {
    working = working.slice(1).trim();
  }

  // Strip currency marker if it appeared after sign (e.g. "-₹1,000.00")
  working = working.replace(/^(₹|rs\.?|inr)\s*/i, '').trim();

  // Remove commas (supports both 1,00,000.00 Indian grouping and 1,000.00 Western grouping)
  // Validate that remaining characters form a valid decimal number
  const withoutCommas = working.replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(withoutCommas)) {
    return NaN;
  }

  const num = Number(withoutCommas);
  if (!Number.isFinite(num)) {
    return NaN;
  }
  const signed = isNegative ? -num : num;
  return signed === 0 ? 0 : signed;
}

const ISO_TIMESTAMP_WITH_OFFSET_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * Parses non-ISO Indian date formats into YYYY-MM-DD while preserving full ISO
 * timestamps (with timezone offsets) so gst-engine's normalizeToIstDate converts
 * them to IST using their own offset:
 * - ISO timestamp with offset: preserved as-is ("2026-11-30T20:00:00+00:00")
 * - Plain ISO date: "2026-11-02" -> "2026-11-02"
 * - Indian DD-MM-YYYY / DD/MM/YYYY / DD.MM.YYYY: "02-11-2026", "02/11/2026"
 * - Textual month: "02-Nov-2026", "02 Nov 2026", "02/Nov/2026"
 *
 * Returns '' for empty values, or the trimmed raw string if unrecognized/invalid
 * so gst-engine flags INVALID_INVOICE_DATE rather than guessing.
 */
export function parseIndianDate(value) {
  if (value === null || value === undefined) {
    return '';
  }
  const trimmed = String(value).trim();
  if (trimmed === '') {
    return '';
  }

  // 1a. Full ISO timestamp with offset: pass through unchanged for IST conversion in gst-engine
  if (ISO_TIMESTAMP_WITH_OFFSET_REGEX.test(trimmed)) {
    return trimmed;
  }

  // 1b. Plain ISO YYYY-MM-DD (or date-time without offset)
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/);
  if (isoMatch) {
    const formatted = formatVerifiedIsoDate(
      Number(isoMatch[1]),
      Number(isoMatch[2]),
      Number(isoMatch[3])
    );
    return formatted ?? trimmed;
  }

  // 2. Indian DD-MM-YYYY, DD/MM/YYYY, or DD.MM.YYYY
  const dmyMatch = trimmed.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:\s.*)?$/);
  if (dmyMatch) {
    const formatted = formatVerifiedIsoDate(
      Number(dmyMatch[3]),
      Number(dmyMatch[2]),
      Number(dmyMatch[1])
    );
    return formatted ?? trimmed;
  }

  // 3. DD-MMM-YYYY or DD MMM YYYY (e.g. 02-Nov-2026, 2 Nov 2026)
  const textMonthMatch = trimmed.match(/^(\d{1,2})[-\s/]([A-Za-z]{3,9})[-\s/](\d{4})(?:\s.*)?$/);
  if (textMonthMatch) {
    const monthNum = MONTH_MAP[textMonthMatch[2].toLowerCase()];
    if (monthNum) {
      const formatted = formatVerifiedIsoDate(
        Number(textMonthMatch[3]),
        monthNum,
        Number(textMonthMatch[1])
      );
      return formatted ?? trimmed;
    }
  }

  return trimmed;
}
