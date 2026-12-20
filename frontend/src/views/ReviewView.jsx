import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, XCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { RowDetailDrawer } from '../components/RowDetailDrawer.jsx';
import { computeVisibleWindow } from '../utils/virtualWindow.js';
import {
  formatInr,
  formatIndianAmount,
  formatFlagLabel,
  isTxReportable
} from '../utils/formatters.js';

const ROW_HEIGHT = 36;

const FILTER_TITLES = {
  all: {
    title: 'Review transactions',
    desc: 'Inspect computed GST taxes, reconcile totals, and verify flagged rows before exporting.'
  },
  valid: {
    title: 'Valid transactions',
    desc: 'Rows that passed all GST classification and validation checks.'
  },
  warnings: {
    title: 'Warnings',
    desc: 'Reportable rows flagged for CA verification.'
  },
  errors: {
    title: 'Errors',
    desc: 'Rows excluded from reportable totals until errors are corrected in the source file.'
  },
  excluded: {
    title: 'Excluded rows',
    desc: 'Cancelled orders, duplicate lines, and error rows omitted from reportable totals.'
  }
};

function formatTripletAmounts(taxObj) {
  if (!taxObj) return '—';
  return `${formatIndianAmount(taxObj.cgst)} / ${formatIndianAmount(taxObj.sgst)} / ${formatIndianAmount(taxObj.igst)}`;
}

export function ReviewView({
  filterMode,
  processedData,
  selectedPeriod,
  onNavigate,
  onDownloadExcel,
  exporting,
  onClearToast,
  onRevalidateRow,
  revalidating,
  lastRevalidation,
  editError
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [reconSlice, setReconSlice] = useState('ALL'); // ALL | REPORTABLE | EXCLUDED
  const [selectedTx, setSelectedTx] = useState(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(520);
  const [filterName, setFilterName] = useState('');
  const [savedFilters, setSavedFilters] = useState(() => {
    try {
      const raw = typeof localStorage !== 'undefined' && localStorage.getItem('gstflow_saved_filters_v1');
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  const scrollContainerRef = useRef(null);
  const searchInputRef = useRef(null);

  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = document.activeElement?.tagName?.toLowerCase();
      const inInput = tag === 'input' || tag === 'textarea' || tag === 'select';

      if (e.key === '/' && !inInput) {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'Escape' && selectedTx) {
        setSelectedTx(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedTx]);

  useEffect(() => {
    setReconSlice('ALL');
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
      setScrollTop(0);
    }
  }, [filterMode, selectedPeriod]);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    setViewportHeight(el.clientHeight || 520);
    const observer = new ResizeObserver(() => {
      setViewportHeight(el.clientHeight || 520);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [processedData]);

  const meta = FILTER_TITLES[filterMode] || FILTER_TITLES.all;
  const transactions = processedData?.batch?.transactions || [];
  const summary = processedData?.batch?.summaries;

  const periodScoped = useMemo(() => {
    if (selectedPeriod === 'ALL') return transactions;
    return transactions.filter(
      (tx) => tx.invoiceDate && tx.invoiceDate.startsWith(selectedPeriod)
    );
  }, [transactions, selectedPeriod]);

  const reconCounts = useMemo(() => {
    const total = periodScoped.length;
    const reportableRows = periodScoped.filter(isTxReportable);
    const excludedRows = periodScoped.filter((t) => !isTxReportable(t));
    const sumTaxable = (arr) =>
      arr.reduce((acc, t) => acc + Number(t.calculatedTax?.taxableValue || 0), 0);

    return {
      total,
      reportable: reportableRows.length,
      excluded: excludedRows.length,
      reportableTaxable: sumTaxable(reportableRows),
      excludedTaxable: sumTaxable(excludedRows)
    };
  }, [periodScoped]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();

    return periodScoped.filter((tx) => {
      if (filterMode === 'valid' && tx.validation?.status !== 'VALID') return false;
      if (filterMode === 'warnings' && tx.validation?.status !== 'WARNING') return false;
      if (filterMode === 'errors' && tx.validation?.status !== 'ERROR') return false;
      if (filterMode === 'excluded' && isTxReportable(tx)) return false;

      if (reconSlice === 'REPORTABLE' && !isTxReportable(tx)) return false;
      if (reconSlice === 'EXCLUDED' && isTxReportable(tx)) return false;

      if (
        categoryFilter !== 'ALL' &&
        tx.classification?.gstCategory !== categoryFilter
      ) {
        return false;
      }

      if (q !== '') {
        const hay = [
          tx.invoiceNumber,
          tx.originalInvoiceNumber,
          tx.hsnCode,
          tx.sku,
          tx.buyerGstin,
          tx.buyerName
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });
  }, [periodScoped, filterMode, reconSlice, categoryFilter, search]);

  const categories = useMemo(() => {
    const set = new Set(
      periodScoped.map((t) => t.classification?.gstCategory).filter(Boolean)
    );
    return Array.from(set).sort();
  }, [periodScoped]);

  const windowSlice = computeVisibleWindow({
    totalCount: filtered.length,
    scrollTop,
    viewportHeight,
    rowHeight: ROW_HEIGHT,
    overscan: 12
  });

  const visibleRows = filtered.slice(windowSlice.startIndex, windowSlice.endIndex);

  const handleRowKeyDown = (e, idx, tx) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (onClearToast) onClearToast();
      setSelectedTx(tx);
      return;
    }
    if ((e.key === 'ArrowDown' || e.key === 'j') && idx + 1 < filtered.length) {
      e.preventDefault();
      const nextRow = scrollContainerRef.current?.querySelector(
        `tr[data-row-idx="${idx + 1}"]`
      );
      nextRow?.focus();
    } else if ((e.key === 'ArrowUp' || e.key === 'k') && idx > 0) {
      e.preventDefault();
      const prevRow = scrollContainerRef.current?.querySelector(
        `tr[data-row-idx="${idx - 1}"]`
      );
      prevRow?.focus();
    }
  };

  const persistSavedFilters = (next) => {
    setSavedFilters(next);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('gstflow_saved_filters_v1', JSON.stringify(next));
      }
    } catch {
      // Ignore storage quota errors
    }
  };

  const handleSaveCurrentFilter = (e) => {
    e.preventDefault();
    const trimmed = filterName.trim();
    if (!trimmed) return;
    const entry = {
      id: `${Date.now()}`,
      name: trimmed,
      filterMode,
      categoryFilter,
      reconSlice,
      search
    };
    const next = [entry, ...savedFilters.filter((f) => f.name !== trimmed)].slice(0, 12);
    persistSavedFilters(next);
    setFilterName('');
  };

  const handleApplySavedFilter = (preset) => {
    setSearch(preset.search || '');
    setCategoryFilter(preset.categoryFilter || 'ALL');
    setReconSlice(preset.reconSlice || 'ALL');
    if (preset.filterMode && preset.filterMode !== filterMode) {
      onNavigate(`review:${preset.filterMode}`);
    }
  };

  const handleDeleteSavedFilter = (id) => {
    persistSavedFilters(savedFilters.filter((f) => f.id !== id));
  };

  const handleReconClick = (slice) => {
    if (filterMode !== 'all' && slice === 'ALL') {
      onNavigate('review:all');
      return;
    }
    if (slice === 'EXCLUDED' && filterMode !== 'excluded') {
      onNavigate('review:excluded');
      return;
    }
    if (slice === 'REPORTABLE' && filterMode !== 'all') {
      onNavigate('review:all');
    }
    setReconSlice((prev) => (prev === slice ? 'ALL' : slice));
  };

  if (!processedData) {
    return (
      <>
        <div className="page-header">
          <div>
            <h1 className="page-title">{meta.title}</h1>
            <p className="page-desc">{meta.desc}</p>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onNavigate('upload')}
          >
            Upload report
          </button>
        </div>

        <div className="ledger-panel">
          <div className="ledger-section prose">
            No report uploaded. Upload your Amazon tax report (CSV) to begin.
          </div>
        </div>
      </>
    );
  }

  const isReconciled = Boolean(summary?.reconciliation?.isReconciled);
  const versionInfo = processedData?.versionInfo || null;
  const activeSelectedTx = selectedTx
    ? transactions.find((t) => t.rowIndex === selectedTx.rowIndex) || selectedTx
    : null;
  const canEdit = !versionInfo || Boolean(versionInfo.isCurrent);

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">{meta.title}</h1>
          <p className="page-desc">{meta.desc}</p>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={exporting}
          onClick={onDownloadExcel}
        >
          {exporting ? 'Preparing Excel…' : 'Download Excel'}
        </button>
      </div>

      {versionInfo && !versionInfo.isCurrent && (
        <div className="inline-notice warning" role="note">
          <div>
            Viewing read-only version v{versionInfo.version} for {versionInfo.period}{' '}
            (superseded). Totals from this historical version are excluded from active
            reporting.
          </div>
        </div>
      )}

      <div className="ledger-panel">
        {/* Single Summary Band (hierarchy over uniform KPI cards) */}
        <div className="summary-band">
          <div>
            <div className="summary-label">Total tax (reportable)</div>
            <div className="summary-primary-figure tabular">
              {formatInr(summary.reportableTotals.totalTax)}
            </div>
            <div className="tax-breakdown-inline tabular">
              <span>IGST {formatInr(summary.reportableTotals.igst)}</span>
              <span>CGST {formatInr(summary.reportableTotals.cgst)}</span>
              <span>SGST {formatInr(summary.reportableTotals.sgst)}</span>
            </div>
          </div>

          <div className="summary-secondary-group">
            <div>
              <div className="summary-label">Taxable value</div>
              <div className="summary-secondary-figure tabular">
                {formatInr(summary.reportableTotals.taxableValue)}
              </div>
            </div>
            <div>
              <div className="summary-label">Invoice total</div>
              <div className="summary-secondary-figure tabular">
                {formatInr(summary.reportableTotals.invoiceTotal)}
              </div>
            </div>
          </div>
        </div>

        {/* Bold Reconciliation Strip (clickable filters) */}
        <div className="reconciliation-strip" aria-label="Reconciliation strip">
          <div className="recon-equation">
            <button
              type="button"
              className={`recon-segment-btn ${filterMode === 'all' && reconSlice === 'ALL' ? 'active' : ''}`}
              onClick={() => handleReconClick('ALL')}
            >
              {reconCounts.total} rows in file
            </button>
            <span className="recon-op">=</span>
            <button
              type="button"
              className={`recon-segment-btn ${reconSlice === 'REPORTABLE' ? 'active' : ''}`}
              onClick={() => handleReconClick('REPORTABLE')}
              title={`Reportable taxable value ${formatInr(reconCounts.reportableTaxable)}`}
            >
              {reconCounts.reportable} reportable ({formatInr(reconCounts.reportableTaxable)})
            </button>
            <span className="recon-op">+</span>
            <button
              type="button"
              className={`recon-segment-btn ${filterMode === 'excluded' || reconSlice === 'EXCLUDED' ? 'active' : ''}`}
              onClick={() => handleReconClick('EXCLUDED')}
              title={`Excluded taxable value ${formatInr(reconCounts.excludedTaxable)}`}
            >
              {reconCounts.excluded} excluded ({formatInr(reconCounts.excludedTaxable)})
            </button>
          </div>

          <span className={`recon-status-pill ${isReconciled ? 'ok' : 'error'}`}>
            {isReconciled ? (
              <>
                <CheckCircle2 size={15} aria-hidden="true" />
                <span>Reconciled</span>
              </>
            ) : (
              <>
                <XCircle size={15} aria-hidden="true" />
                <span>Does not reconcile</span>
              </>
            )}
          </span>
        </div>

        {/* Filter Bar */}
        <div className="filter-bar">
          <div className="filter-controls">
            <input
              ref={searchInputRef}
              type="search"
              className="text-input"
              style={{ width: 240 }}
              placeholder="Search invoice, HSN, GSTIN"
              aria-label="Search transactions"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select
              className="select-input"
              aria-label="Filter by GST category"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
            >
              <option value="ALL">All categories</option>
              {categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>

            <form
              onSubmit={handleSaveCurrentFilter}
              style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}
            >
              <input
                type="text"
                className="text-input"
                style={{ width: 140 }}
                placeholder={t('review.saveFilterPlaceholder')}
                aria-label={t('actions.saveFilter')}
                value={filterName}
                onChange={(e) => setFilterName(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn-secondary"
                disabled={!filterName.trim()}
              >
                {t('actions.saveFilter')}
              </button>
            </form>
          </div>

          <div className="tabular" style={{ fontSize: 13, color: 'var(--slate)' }}>
            Showing {filtered.length} of {periodScoped.length} rows
          </div>
        </div>

        {(savedFilters.length > 0 || filtered.length > 0) && (
          <div className="saved-filters-strip">
            <span style={{ fontSize: 12, color: 'var(--slate)' }}>{t('review.shortcutsHint')}</span>
            {savedFilters.length > 0 && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>{t('review.savedFilters')}:</span>
                {savedFilters.map((preset) => (
                  <span key={preset.id} className="saved-filter-chip">
                    <button
                      type="button"
                      className="saved-filter-apply"
                      onClick={() => handleApplySavedFilter(preset)}
                    >
                      {preset.name}
                    </button>
                    <button
                      type="button"
                      className="saved-filter-del"
                      aria-label={`Delete saved filter ${preset.name}`}
                      onClick={() => handleDeleteSavedFilter(preset.id)}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Mobile Read-Only Summary (shown cleanly on narrow viewports <= 900px) */}
        <div className="mobile-readonly-summary" aria-label={t('review.mobileReadOnlyTitle')}>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
            {t('review.mobileReadOnlyTitle')}
          </div>
          <div className="std-table-wrap">
            <table className="std-table">
              <tbody>
                <tr>
                  <td>{t('glossary.taxableValue')}</td>
                  <td className="num">{formatInr(summary.reportableTotals.taxableValue)}</td>
                </tr>
                <tr>
                  <td>{t('glossary.totalTax')}</td>
                  <td className="num">{formatInr(summary.reportableTotals.totalTax)}</td>
                </tr>
                <tr>
                  <td>{t('glossary.igst')} / {t('glossary.cgst')} / {t('glossary.sgst')}</td>
                  <td className="num tabular">
                    {formatIndianAmount(summary.reportableTotals.igst)} /{' '}
                    {formatIndianAmount(summary.reportableTotals.cgst)} /{' '}
                    {formatIndianAmount(summary.reportableTotals.sgst)}
                  </td>
                </tr>
                <tr>
                  <td>Reportable / Excluded rows</td>
                  <td className="num tabular">
                    {reconCounts.reportable} / {reconCounts.excluded}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* Virtualized Register Table */}
        {filtered.length === 0 ? (
          <div className="ledger-section prose" style={{ color: 'var(--slate)' }}>
            No matching rows. Clear the search text or category filter to see all rows.
          </div>
        ) : (
          <div
            ref={scrollContainerRef}
            className="register-scroll"
            onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          >
            <table className="register-table">
              <colgroup>
                <col style={{ width: 42 }} />
                <col style={{ width: 92 }} />
                <col style={{ width: 148 }} />
                <col style={{ width: 98 }} />
                <col style={{ width: 116 }} />
                <col style={{ width: 76 }} />
                <col style={{ width: 98 }} />
                <col style={{ width: 54 }} />
                <col style={{ width: 88 }} />
                <col style={{ width: 88 }} />
                <col style={{ width: 96 }} />
                <col style={{ width: 196 }} />
              </colgroup>
              <thead>
                <tr>
                  <th>Row</th>
                  <th>Status</th>
                  <th>Invoice</th>
                  <th>Date</th>
                  <th>Category</th>
                  <th>Route</th>
                  <th className="num">Taxable</th>
                  <th className="num">Rate</th>
                  <th className="num">In file tax</th>
                  <th className="num">Calc. tax</th>
                  <th className="num">Total</th>
                  <th>Flags</th>
                </tr>
              </thead>
              <tbody>
                {windowSlice.topSpacerHeight > 0 && (
                  <tr aria-hidden="true">
                    <td
                      colSpan={12}
                      style={{ height: windowSlice.topSpacerHeight, padding: 0, border: 'none' }}
                    />
                  </tr>
                )}

                {visibleRows.map((tx, offsetIdx) => {
                  const absoluteIdx = windowSlice.startIndex + offsetIdx;
                  const status = tx.validation?.status || 'VALID';
                  const isSelected = selectedTx?.rowIndex === tx.rowIndex;
                  const rowCls = [
                    'register-row',
                    status === 'ERROR'
                      ? 'row-error'
                      : status === 'WARNING'
                        ? 'row-warning'
                        : '',
                    isSelected ? 'selected' : ''
                  ]
                    .filter(Boolean)
                    .join(' ');
                  const issues = tx.validation?.issues || [];

                  return (
                    <tr
                      key={`${tx.rowIndex}-${tx.invoiceNumber}`}
                      data-row-idx={absoluteIdx}
                      tabIndex={0}
                      className={rowCls}
                      onClick={() => {
                        if (onClearToast) onClearToast();
                        setSelectedTx(tx);
                      }}
                      onKeyDown={(e) => handleRowKeyDown(e, absoluteIdx, tx)}
                    >
                      <td className="num">{tx.rowIndex}</td>
                      <td>
                        <StatusBadge status={status} />
                      </td>
                      <td className="tabular" style={{ fontWeight: 500 }}>
                        {tx.invoiceNumber || '(blank)'}
                      </td>
                      <td className="tabular">{tx.invoiceDate || '—'}</td>
                      <td>{tx.classification?.gstCategory}</td>
                      <td className="tabular">
                        {tx.supplierStateCode || '?'} to {tx.placeOfSupplyCode || '?'}
                      </td>
                      <td className="num">
                        {formatIndianAmount(tx.calculatedTax?.taxableValue)}
                      </td>
                      <td className="num">
                        {tx.gstRate !== null && tx.gstRate !== undefined
                          ? `${tx.gstRate}%`
                          : '—'}
                      </td>
                      <td className="num">
                        {formatIndianAmount(tx.reportedTax?.total)}
                      </td>
                      <td className="num">
                        {formatIndianAmount(tx.calculatedTax?.totalTax)}
                      </td>
                      <td className="num">
                        {formatIndianAmount(tx.calculatedTax?.invoiceTotal)}
                      </td>
                      <td>
                        {tx.isEdited && <span className="flag-chip">Edited</span>}
                        {issues.length === 0 ? (
                          !tx.isEdited && <span style={{ color: 'var(--slate)' }}>—</span>
                        ) : (
                          issues.map((issue, idx) => (
                            <span
                              key={`${issue.code}-${idx}`}
                              className="flag-chip"
                              title={issue.code}
                            >
                              {formatFlagLabel(issue.code)}
                            </span>
                          ))
                        )}
                      </td>
                    </tr>
                  );
                })}

                {windowSlice.bottomSpacerHeight > 0 && (
                  <tr aria-hidden="true">
                    <td
                      colSpan={12}
                      style={{ height: windowSlice.bottomSpacerHeight, padding: 0, border: 'none' }}
                    />
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <RowDetailDrawer
        tx={activeSelectedTx}
        canEdit={canEdit}
        revalidating={revalidating}
        lastRevalidation={lastRevalidation}
        editError={editError}
        onRevalidateRow={onRevalidateRow}
        onClose={() => setSelectedTx(null)}
      />
    </>
  );
}
