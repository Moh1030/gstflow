import React, { useEffect, useMemo, useState } from 'react';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { formatInr, isTxReportable } from '../utils/formatters.js';

function StepState({ done, pendingLabel, doneLabel }) {
  return (
    <StatusBadge
      status={done ? 'VALID' : 'INFO'}
      label={done ? doneLabel : pendingLabel}
    />
  );
}

export function DashboardView({
  processedData,
  approvalStatus,
  lastExportMeta,
  selectedPeriod,
  authToken = '',
  onSelectPeriod,
  onNavigate,
  onLoadSample,
  busy
}) {
  const [reminders, setReminders] = useState([]);
  const [reminderError, setReminderError] = useState(null);

  useEffect(() => {
    if (!authToken) {
      setReminders([]);
      setReminderError(null);
      return undefined;
    }
    let cancelled = false;
    fetch('/api/reminders', {
      headers: { Authorization: `Bearer ${authToken}` }
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.ok && Array.isArray(data.reminders)) {
          setReminders(data.reminders);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReminderError('Could not load filing reminder calendar.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [authToken]);

  const periodRows = useMemo(() => {
    const txs = processedData?.batch?.transactions || [];
    const periods = processedData?.periods || [];
    if (!txs.length || !periods.length) return [];

    return periods.map((period) => {
      const scoped = txs.filter((tx) => tx.invoiceDate && tx.invoiceDate.startsWith(period));
      const errors = scoped.filter((tx) => tx.validation?.status === 'ERROR').length;
      const warnings = scoped.filter((tx) => tx.validation?.status === 'WARNING').length;
      const reportable = scoped.filter(isTxReportable).length;
      const taxableRupees = scoped
        .filter((tx) => isTxReportable(tx) || tx.classification?.reportable)
        .reduce(
          (acc, tx) =>
            acc +
            Number(
              tx.calculatedTax?.taxableValue ??
                (tx.taxableValuePaise ? Number(tx.taxableValuePaise) / 100 : 0)
            ),
          0
        );

      const warningsResolved = errors === 0 && warnings === 0;
      const isReviewed = approvalStatus === 'reviewed';
      const isExported =
        Boolean(lastExportMeta) &&
        (lastExportMeta.period === 'ALL' || lastExportMeta.period === period);
      const portalMatch = reminders.find(
        (r) => String(r.period || '').startsWith(period)
      );

      let nextRoute = 'review:all';
      let nextLabel = 'Open register';
      if (errors > 0 || warnings > 0) {
        nextRoute = errors > 0 ? 'review:errors' : 'review:warnings';
        nextLabel =
          errors > 0
            ? `Review ${errors} error${errors === 1 ? '' : 's'}`
            : `Review ${warnings} warning${warnings === 1 ? '' : 's'}`;
      } else if (!isReviewed) {
        nextRoute = 'export';
        nextLabel = 'Mark reviewed';
      } else if (!isExported) {
        nextRoute = 'export';
        nextLabel = 'Export workbook';
      }

      return {
        period,
        rowCount: scoped.length,
        reportable,
        errors,
        warnings,
        taxableRupees,
        warningsResolved,
        isReviewed,
        isExported,
        sharedWithCa: false,
        dueDate: portalMatch?.due_date || null,
        nextRoute,
        nextLabel
      };
    });
  }, [processedData, approvalStatus, lastExportMeta, reminders]);

  const totalIssueCount = useMemo(() => {
    const txs = processedData?.batch?.transactions || [];
    return txs.filter(
      (tx) => tx.validation?.status === 'ERROR' || tx.validation?.status === 'WARNING'
    ).length;
  }, [processedData]);

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Preparation ledger</h1>
          <p className="page-desc">
            Track each return period from CSV upload through reconciliation, CA review, and export.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {!processedData && onLoadSample && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={onLoadSample}
            >
              Load sample report
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onNavigate('upload')}
          >
            Upload report
          </button>
        </div>
      </div>

      {/* Period-by-period preparation checklist */}
      <section className="ledger-panel" aria-label="Period preparation checklist">
        <div className="ledger-section" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h2 className="section-heading">Period checklist</h2>
            <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 3 }}>
              {processedData
                ? totalIssueCount > 0
                  ? `${totalIssueCount} row${totalIssueCount === 1 ? '' : 's'} need attention before final review.`
                  : 'All active periods reconcile with zero errors or warnings.'
                : 'No GST report loaded yet. Upload a marketplace CSV or load the sample report to start.'}
            </div>
          </div>
          {processedData && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => onNavigate('review:all')}
            >
              Open full register
            </button>
          )}
        </div>

        <div className="std-table-wrap">
          {periodRows.length === 0 ? (
            <div className="ledger-section" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
              <div className="prose" style={{ fontSize: 13, color: 'var(--muted)' }}>
                Upload an Amazon B2B/B2C tax CSV report in Upload, or inspect the built-in SAMPLE dataset to walk through reconciliation, row overlays, and signed CA exports.
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                {onLoadSample && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy}
                    onClick={onLoadSample}
                  >
                    Load sample report
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onNavigate('upload')}
                >
                  Go to Upload
                </button>
              </div>
            </div>
          ) : (
            <table className="std-table">
              <thead>
                <tr>
                  <th>Period</th>
                  <th className="num">Rows (reportable)</th>
                  <th className="num">Reportable taxable</th>
                  <th>Uploaded</th>
                  <th>Warnings resolved</th>
                  <th>Reviewed</th>
                  <th>Exported</th>
                  <th>Shared with CA</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {periodRows.map((row) => {
                  const isFocused = selectedPeriod === row.period;
                  return (
                    <tr key={row.period}>
                      <td style={{ fontWeight: isFocused ? 600 : 500 }} className="tabular">
                        {row.period}
                      </td>
                      <td className="num">
                        {row.rowCount} ({row.reportable})
                      </td>
                      <td className="num">{formatInr(row.taxableRupees)}</td>
                      <td>
                        <StepState done pendingLabel="Pending" doneLabel="Uploaded" />
                      </td>
                      <td>
                        {row.errors > 0 ? (
                          <StatusBadge
                            status="ERROR"
                            label={`${row.errors} error${row.errors === 1 ? '' : 's'}`}
                          />
                        ) : row.warnings > 0 ? (
                          <StatusBadge
                            status="WARNING"
                            label={`${row.warnings} warning${row.warnings === 1 ? '' : 's'}`}
                          />
                        ) : (
                          <StatusBadge status="VALID" label="Clean" />
                        )}
                      </td>
                      <td>
                        <StepState
                          done={row.isReviewed}
                          pendingLabel="Pending review"
                          doneLabel="Reviewed"
                        />
                      </td>
                      <td>
                        <StepState
                          done={row.isExported}
                          pendingLabel="Not exported"
                          doneLabel="Exported"
                        />
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn-link"
                          onClick={() => {
                            if (onSelectPeriod) onSelectPeriod(row.period);
                            onNavigate('settings:business');
                          }}
                        >
                          Manage CA links
                        </button>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn-link"
                          onClick={() => {
                            if (onSelectPeriod) onSelectPeriod(row.period);
                            onNavigate(row.nextRoute);
                          }}
                        >
                          {row.nextLabel}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* Due-date reminders (always labelled verify on the GST portal) */}
      <section
        className="ledger-panel"
        style={{ marginTop: 18 }}
        aria-label="GST portal filing calendar"
      >
        <div className="ledger-section" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h2 className="section-heading">Portal due-date schedule</h2>
            <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 3 }}>
              Admin-managed reference schedule. Dates can be extended by notification — always verify on the GST portal.
            </div>
          </div>
          <span className="recon-status-label">Verify on the GST portal</span>
        </div>

        <div className="std-table-wrap">
          {reminderError ? (
            <div className="ledger-section" style={{ fontSize: 13, color: 'var(--muted)' }}>
              {reminderError}
            </div>
          ) : !authToken ? (
            <div className="ledger-section" style={{ fontSize: 13, color: 'var(--muted)' }}>
              Sign in under Settings → Business to load workspace-specific reminders. Always verify filing due dates directly on the GST portal.
            </div>
          ) : reminders.length === 0 ? (
            <div className="ledger-section" style={{ fontSize: 13, color: 'var(--muted)' }}>
              No filing reminders configured yet. Verify filing due dates directly on the GST portal.
            </div>
          ) : (
            <table className="std-table">
              <thead>
                <tr>
                  <th>Return</th>
                  <th>Period</th>
                  <th>Reference due date</th>
                  <th>Status note</th>
                </tr>
              </thead>
              <tbody>
                {reminders.map((rem, idx) => (
                  <tr key={rem.id || `${rem.return_type}-${rem.period}-${idx}`}>
                    <td style={{ fontWeight: 600 }}>{rem.return_type || 'GSTR-1'}</td>
                    <td className="tabular">{rem.period || '—'}</td>
                    <td className="tabular">{rem.due_date || '—'}</td>
                    <td style={{ color: 'var(--muted)' }}>
                      {rem.note || 'Verify on the GST portal'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}
