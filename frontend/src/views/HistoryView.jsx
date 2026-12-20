import React, { useEffect, useMemo, useState } from 'react';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { formatInr, formatIndianAmount } from '../utils/formatters.js';

export function HistoryView({
  businessId,
  authToken,
  onOpenHistoricalRun,
  onNavigate
}) {
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const [baseRunId, setBaseRunId] = useState('');
  const [targetRunId, setTargetRunId] = useState('');
  const [diffResult, setDiffResult] = useState(null);
  const [diffError, setDiffError] = useState(null);
  const [comparing, setComparing] = useState(false);

  const loadHistory = async () => {
    if (!businessId || !authToken) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/businesses/${businessId}/history`, {
        headers: { Authorization: `Bearer ${authToken}` }
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error?.message || 'Could not load processing history.');
      } else {
        setHistory(data.history || []);
      }
    } catch {
      setError('Could not reach backend /history endpoint.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadHistory();
  }, [businessId, authToken]);

  const comparableRuns = useMemo(
    () => history.filter((item) => item.run && item.upload),
    [history]
  );

  const handleCompare = async (e) => {
    e.preventDefault();
    if (!baseRunId || !targetRunId) return;
    setComparing(true);
    setDiffError(null);
    setDiffResult(null);

    try {
      const params = new URLSearchParams({ baseRunId, targetRunId });
      const res = await fetch(
        `/api/businesses/${businessId}/versions/compare?${params.toString()}`,
        { headers: { Authorization: `Bearer ${authToken}` } }
      );
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setDiffError(data.error?.message || 'Could not compare selected versions.');
      } else {
        setDiffResult(data.diff);
      }
    } catch {
      setDiffError('Could not reach backend /versions/compare endpoint.');
    } finally {
      setComparing(false);
    }
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Processing history</h1>
          <p className="page-desc">
            Inspect uploaded versions per period, open superseded runs read-only, and compare
            changes between versions.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => onNavigate('upload')}
        >
          Upload report
        </button>
      </div>

      {!businessId || !authToken ? (
        <div className="ledger-panel">
          <div className="ledger-section prose">
            No active business session. Sign in and onboard your business under Settings to
            persist upload versions and compare periods.
          </div>
        </div>
      ) : (
        <>
          {error && (
            <div className="inline-notice error" role="alert">
              <div className="prose">{error}</div>
            </div>
          )}

          <div className="ledger-panel">
            {loading ? (
              <div className="ledger-section prose" style={{ color: 'var(--slate)' }}>
                Loading processing history…
              </div>
            ) : history.length === 0 ? (
              <div className="ledger-section prose">
                No persisted uploads yet for this business. Upload a CSV report to create
                version 1.
              </div>
            ) : (
              <div className="ledger-section">
                <div className="std-table-wrap">
                  <table className="std-table">
                    <thead>
                      <tr>
                        <th>Period</th>
                        <th>Version</th>
                        <th>File name</th>
                        <th>When</th>
                        <th>Who</th>
                        <th>Status</th>
                        <th className="num">Reportable / Excluded</th>
                        <th className="num">Taxable</th>
                        <th className="num">Total tax</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {history.map(({ upload, run }) => {
                        const counts = run?.counts_json || {};
                        return (
                          <tr key={upload.id}>
                            <td className="tabular">{upload.period}</td>
                            <td className="tabular" style={{ fontWeight: 600 }}>
                              v{upload.version}{' '}
                              <span style={{ fontWeight: 400, color: 'var(--slate)' }}>
                                {upload.is_current ? '(Current)' : '(Superseded)'}
                              </span>
                            </td>
                            <td>{upload.file_name}</td>
                            <td className="tabular">
                              {upload.created_at ? upload.created_at.slice(0, 10) : '—'}
                            </td>
                            <td>{upload.uploaded_by_email || upload.uploaded_by}</td>
                            <td>
                              <StatusBadge
                                status={upload.status === 'failed' ? 'ERROR' : 'VALID'}
                                label={upload.status}
                              />
                            </td>
                            <td className="num">
                              {counts.reportable ?? 0} / {counts.excluded ?? 0}
                            </td>
                            <td className="num">
                              {formatIndianAmount(
                                Number(run?.reportable_taxable_paise || 0) / 100
                              )}
                            </td>
                            <td className="num">
                              {formatIndianAmount(
                                Number(run?.reportable_total_tax_paise || 0) / 100
                              )}
                            </td>
                            <td>
                              {run && (
                                <button
                                  type="button"
                                  className="btn-link"
                                  onClick={() => onOpenHistoricalRun(run.id)}
                                >
                                  Open run
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {comparableRuns.length >= 2 && (
              <div className="ledger-section">
                <h2 className="section-heading" style={{ marginBottom: 10 }}>
                  Compare two versions
                </h2>

                <form
                  onSubmit={handleCompare}
                  style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}
                >
                  <select
                    aria-label="Base version"
                    className="select-input tabular"
                    value={baseRunId}
                    onChange={(e) => setBaseRunId(e.target.value)}
                  >
                    <option value="">Select base version</option>
                    {comparableRuns.map(({ upload, run }) => (
                      <option key={run.id} value={run.id}>
                        {upload.period} v{upload.version} — {upload.file_name}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label="Target version"
                    className="select-input tabular"
                    value={targetRunId}
                    onChange={(e) => setTargetRunId(e.target.value)}
                  >
                    <option value="">Select target version</option>
                    {comparableRuns.map(({ upload, run }) => (
                      <option key={run.id} value={run.id}>
                        {upload.period} v{upload.version} — {upload.file_name}
                      </option>
                    ))}
                  </select>

                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={comparing || !baseRunId || !targetRunId}
                  >
                    {comparing ? 'Comparing…' : 'Compare versions'}
                  </button>
                </form>

                {diffError && (
                  <div className="inline-notice error" style={{ marginTop: 12 }} role="alert">
                    {diffError}
                  </div>
                )}

                {diffResult && (
                  <div style={{ marginTop: 14, display: 'grid', gap: 12 }}>
                    <div className="tax-breakdown-inline tabular" style={{ fontSize: 13 }}>
                      <span>
                        <strong>Added:</strong> {diffResult.counts.added}
                      </span>
                      <span>
                        <strong>Removed:</strong> {diffResult.counts.removed}
                      </span>
                      <span>
                        <strong>Changed:</strong> {diffResult.counts.changed}
                      </span>
                      <span>
                        <strong>Unchanged:</strong> {diffResult.counts.unchanged}
                      </span>
                      <span>
                        <strong>Taxable delta:</strong>{' '}
                        {formatInr(diffResult.deltas.taxableDeltaPaise / 100)}
                      </span>
                      <span>
                        <strong>Tax delta:</strong>{' '}
                        {formatInr(diffResult.deltas.totalTaxDeltaPaise / 100)}
                      </span>
                    </div>

                    {diffResult.changed.length > 0 && (
                      <div className="std-table-wrap">
                        <table className="std-table">
                          <thead>
                            <tr>
                              <th>Changed invoice</th>
                              <th>Changes</th>
                            </tr>
                          </thead>
                          <tbody>
                            {diffResult.changed.map((c, idx) => (
                              <tr key={`${c.invoiceNumber}-${idx}`}>
                                <td className="tabular" style={{ fontWeight: 600 }}>
                                  {c.invoiceNumber || '(blank)'}
                                </td>
                                <td>
                                  {c.fieldDiffs
                                    .map((d) => `${d.label}: ${d.before} to ${d.after}`)
                                    .join('; ')}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}
