import { round2 } from '@gstflow/gst-engine';

export const DISCLAIMER_TEXT =
  'Data preparation output. Not a GST return. Verify with your CA before filing.';

export const PREP_TABLE_BANNER =
  'Preparation table, NOT the official GSTN offline template — verify with your CA before filing.';

export const INR_CURRENCY_FORMAT = '₹#,##,##0.00;-₹#,##,##0.00;"₹0.00"';
export const INTEGER_FORMAT = '#,##0';
export const RATE_FORMAT = '0.00"%"';

export const FILLS = Object.freeze({
  HEADER: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } },
  SUBHEADER: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } },
  DISCLAIMER: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } },
  WARNING: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF9C3' } },
  ERROR: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } },
  TOTAL: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } }
});

export const FONTS = Object.freeze({
  TITLE: { bold: true, size: 14, color: { argb: 'FF0F172A' } },
  SECTION: { bold: true, size: 11, color: { argb: 'FF1E293B' } },
  HEADER: { bold: true, size: 10, color: { argb: 'FFFFFFFF' } },
  DISCLAIMER: { bold: true, size: 10, color: { argb: 'FF92400E' } },
  TOTAL: { bold: true, size: 10, color: { argb: 'FF0F172A' } },
  BODY: { size: 10, color: { argb: 'FF0F172A' } }
});

export const THIN_BORDER = Object.freeze({
  top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
});

/**
 * Rounds numeric values to 2 decimal places at the Excel boundary to prevent float drift.
 */
export function money(val) {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  if (!Number.isFinite(num)) return null;
  return round2(num);
}

/**
 * Converts a 1-based column index (e.g. 1 -> A, 27 -> AA) to an Excel column letter.
 */
export function colLetter(colNumber) {
  let n = colNumber;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

/**
 * Matches gst-engine's reportability rules: non-ERROR, non-CANCELLED, non-NEEDS_REVIEW, calculable.
 */
export function isTransactionReportable(tx) {
  const category = tx.classification?.gstCategory;
  const calc = tx.calculatedTax;
  const isCalculable = Boolean(calc && calc.totalTax !== null && calc.taxableValue !== null);
  return (
    tx.validation?.status !== 'ERROR' &&
    category !== 'CANCELLED' &&
    category !== 'NEEDS_REVIEW' &&
    isCalculable
  );
}

export function derivePeriodLabel(transactions, explicitPeriod) {
  if (explicitPeriod && String(explicitPeriod).trim() !== '') {
    return String(explicitPeriod).trim();
  }
  const dates = transactions
    .map((tx) => tx.invoiceDate)
    .filter((d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();

  if (dates.length === 0) {
    return 'Unspecified Period';
  }
  const months = Array.from(new Set(dates.map((d) => d.slice(0, 7))));
  if (months.length === 1) {
    return `${months[0]} (${dates[0]} to ${dates[dates.length - 1]})`;
  }
  return `${months[0]} to ${months[months.length - 1]} (${dates[0]} to ${dates[dates.length - 1]})`;
}

export function styleBannerRow(ws, rowIndex, colCount, text) {
  const row = ws.getRow(rowIndex);
  row.getCell(1).value = text;
  if (colCount > 1) {
    ws.mergeCells(rowIndex, 1, rowIndex, colCount);
  }
  const cell = row.getCell(1);
  cell.fill = FILLS.DISCLAIMER;
  cell.font = FONTS.DISCLAIMER;
  cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
  row.height = 24;
}

export function styleTableHeaderRow(row, colCount) {
  row.height = 22;
  for (let c = 1; c <= colCount; c += 1) {
    const cell = row.getCell(c);
    cell.fill = FILLS.HEADER;
    cell.font = FONTS.HEADER;
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    cell.border = THIN_BORDER;
  }
}

export function styleDataRow(row, colCount, currencyCols = [], statusFill = null) {
  for (let c = 1; c <= colCount; c += 1) {
    const cell = row.getCell(c);
    cell.font = FONTS.BODY;
    cell.border = THIN_BORDER;
    if (statusFill) {
      cell.fill = statusFill;
    }
    if (currencyCols.includes(c)) {
      cell.numFmt = INR_CURRENCY_FORMAT;
      cell.alignment = { vertical: 'middle', horizontal: 'right' };
    } else {
      cell.alignment = { vertical: 'middle', horizontal: 'left' };
    }
  }
}

export function styleTotalRow(row, colCount, currencyCols = []) {
  row.height = 20;
  for (let c = 1; c <= colCount; c += 1) {
    const cell = row.getCell(c);
    cell.fill = FILLS.TOTAL;
    cell.font = FONTS.TOTAL;
    cell.border = THIN_BORDER;
    if (currencyCols.includes(c)) {
      cell.numFmt = INR_CURRENCY_FORMAT;
      cell.alignment = { vertical: 'middle', horizontal: 'right' };
    }
  }
}

export function autoFitColumns(ws, minWidth = 10, maxWidth = 42) {
  ws.columns.forEach((column) => {
    let maxLen = minWidth;
    column.eachCell({ includeEmpty: false }, (cell) => {
      // Skip merged banner cells when measuring column widths
      if (cell.isMerged && cell.address !== cell.master.address) return;
      if (cell.isMerged && Number(cell.row) <= 2) return;

      const raw = cell.value;
      const text =
        raw && typeof raw === 'object' && 'result' in raw
          ? String(raw.result ?? '')
          : String(raw ?? '');
      const len = text.length + 3;
      if (len > maxLen) {
        maxLen = len;
      }
    });
    column.width = Math.min(maxLen, maxWidth);
  });
}
