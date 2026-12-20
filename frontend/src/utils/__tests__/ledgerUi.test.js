import { describe, it, expect } from 'vitest';
import {
  formatIndianAmount,
  formatInr,
  formatParserError,
  explainValidationIssue
} from '../formatters.js';
import { computeVisibleWindow } from '../virtualWindow.js';

describe('ledger formatters and error copy', () => {
  it('formats Indian grouping and negative values with minus sign', () => {
    expect(formatIndianAmount(100000)).toBe('1,00,000.00');
    expect(formatIndianAmount(-1000)).toBe('-1,000.00');
    expect(formatInr(312100)).toBe('₹3,12,100.00');
    expect(formatInr(-180)).toBe('-₹180.00');
  });

  it('produces plain actionable error messages without apologies', () => {
    const missingMsg = formatParserError({
      code: 'MISSING_REQUIRED_COLUMNS',
      missingColumns: ['Hsn/sac']
    });
    expect(missingMsg).toBe(
      "Column 'Hsn/sac' is missing. Export the Amazon tax report again with all columns."
    );

    expect(explainValidationIssue({ code: 'INVALID_BUYER_GSTIN', message: 'raw' })).toBe(
      'Buyer GSTIN is not valid. Check all 15 characters and the last check digit.'
    );
  });
});

describe('5,000-row register virtual windowing', () => {
  it('slices a bounded window across 5,000 rows at 36px row height', () => {
    const first = computeVisibleWindow({
      totalCount: 5000,
      scrollTop: 0,
      viewportHeight: 540,
      rowHeight: 36,
      overscan: 10
    });
    expect(first.startIndex).toBe(0);
    expect(first.endIndex).toBe(25);
    expect(first.topSpacerHeight).toBe(0);
    expect(first.bottomSpacerHeight).toBe((5000 - 25) * 36);

    const mid = computeVisibleWindow({
      totalCount: 5000,
      scrollTop: 2500 * 36,
      viewportHeight: 540,
      rowHeight: 36,
      overscan: 10
    });
    expect(mid.startIndex).toBe(2490);
    expect(mid.endIndex).toBe(2525);
    expect(mid.endIndex - mid.startIndex).toBe(35);
    expect(mid.topSpacerHeight).toBe(2490 * 36);
  });
});
