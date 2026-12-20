/**
 * Computes the visible row slice for a fixed-row-height virtualized table.
 * Keeps DOM size constant regardless of whether the table holds 20 or 5,000+ rows.
 */
export function computeVisibleWindow({
  totalCount,
  scrollTop,
  viewportHeight,
  rowHeight = 36,
  overscan = 10
}) {
  if (totalCount <= 0) {
    return {
      startIndex: 0,
      endIndex: 0,
      topSpacerHeight: 0,
      bottomSpacerHeight: 0
    };
  }

  const safeViewport = Math.max(viewportHeight || 480, rowHeight);
  const firstVisible = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const visibleCount = Math.ceil(safeViewport / rowHeight);

  const startIndex = Math.max(0, firstVisible - overscan);
  const endIndex = Math.min(totalCount, firstVisible + visibleCount + overscan);

  return {
    startIndex,
    endIndex,
    topSpacerHeight: startIndex * rowHeight,
    bottomSpacerHeight: Math.max(0, (totalCount - endIndex) * rowHeight)
  };
}
