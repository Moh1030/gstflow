const DANGEROUS_FORMULA_PREFIX = /^[=+\-@\t\r]/;

/**
 * Neutralizes CSV/Excel formula injection payloads on untrusted string cells by prepending
 * an apostrophe when a cell begins with =, +, -, @, tab (\t), or carriage return (\r).
 * Intentional ExcelJS formula objects ({ formula, result }) and numbers are left untouched.
 */
export function sanitizeSpreadsheetCell(value) {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'string') return value;
  if (value.length === 0) return value;
  if (DANGEROUS_FORMULA_PREFIX.test(value)) {
    return `'${value}`;
  }
  return value;
}

export function sanitizeRowValues(values) {
  return values.map((v) => sanitizeSpreadsheetCell(v));
}

export function sanitizeSpreadsheetRow(rowObj) {
  const safe = {};
  for (const [k, v] of Object.entries(rowObj || {})) {
    safe[k] = sanitizeSpreadsheetCell(v);
  }
  return safe;
}
