import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, ShieldAlert, XCircle } from 'lucide-react';
import { formatInr, formatIndianAmount, isTxReportable } from '../utils/formatters.js';

const SHARE_TABS = [
  { id: 'summary', label: 'Summary' },
  { id: 'b2b', label: 'B2B' },
  { id: 'b2cs', label: 'B2CS' },
  { id: 'b2cl', label: 'B2CL' },
  { id: 'cdn', label: 'CDNR/CDNUR' },
  { id: 'hsn', label: 'HSN' },
  { id: 'state', label: 'State' },
  { id: 'rate', label: 'Rate' },
  { id: 'issues', label: 'Warnings/Errors' }
];

function renderFriendlyError(err) {
  const code = err?.code || 'SHARE_LINK_NOT_FOUND';
  if (code === 'SHARE_LINK_EXPIRED') {
    return {
      title: 'Share link expired',
      detail: 'This CA review link has passed its expiry date. Ask the business owner to issue a new share link.'
    };
  }
  if (code === 'SHARE_LINK_REVOKED') {
    return {
      title: 'Share link revoked',
      detail: 'The business owner revoked access for this share link. No snapshot data is available.'
    };
  }
  if (code === 'APPROVAL_REQUIRED') {
    return {
      title: 'Run awaiting re-approval',
      detail: 'This run was edited or re-opened after sharing and is not currently in Reviewed state.'
    };
  }
  return {
    title: 'Invalid or unavailable share link',
    detail: err?.message || 'Check the link URL with the business owner or request a fresh share link.'
  };
}

export function ShareView({ token }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [snapshot, setSnapshot] = useState(null);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [submittedPasscode, setSubmittedPasscode] = useState('');
  const [activeTab, setActiveTab] = useState('summary');
  const [reconFilter, setReconFilter] = useState('ALL');

  const fetchSnapshot = (pass = '') => {
    setLoading(true);
    setError(null);
    const headers = pass ? { 'X-Share-Passcode': pass } : {};
    return fetch(`/api/share/${encodeURIComponent(token)}`, { headers })
      .then(async (res) => {
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) {
          throw data?.error || { code: 'SHARE_LINK_NOT_FOUND', message: 'Share link not found or unavailable.' };
        }
        return data;
      });
  };

  useEffect(() => {
    let cancelled = false;
    fetchSnapshot('')
      .then((data) => {
        if (!cancelled) setSnapshot(data);
      })
      .catch((err) => {
        if (!cancelled) setError(err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const handleUnlockWithPasscode = (e) => {
    e.preventDefault();
    const pass = passcodeInput.trim();
    if (!pass) return;
    fetchSnapshot(pass)
      .then((data) => {
        setSubmittedPasscode(pass);
        setSnapshot(data);
      })
      .catch((err) => setError(err))
      .finally(() => setLoading(false));
  };

  const handleDownloadPackWithPasscode = async () => {
    const res = await fetch(`/api/share/${encodeURIComponent(token)}/ca-pack`, {
      headers: { 'X-Share-Passcode': submittedPasscode }
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gstflow-ca-pack-${snapshot?.run?.period || 'export'}.zip`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const transactions = snapshot?.transactions || [];
  const summaries = snapshot?.run?.summaries || {};

  const buckets = useMemo(() => {
    const reportable = transactions.filter(isTxReportable);
    const excluded = transactions.filter((t) => !isTxReportable(t));
    const sumTaxable = (arr) =>
      arr.reduce((acc, t) => acc + Number(t.calculatedTax?.taxableValue || 0), 0);

    return {
      total: transactions.length,
      reportableCount: reportable.length,
      excludedCount: excluded.length,
      reportableTaxable: sumTaxable(reportable),
      excludedTaxable: sumTaxable(excluded),
      b2b: reportable.filter((t) => t.classification?.gstCategory === 'B2B'),
      b2cs: reportable.filter((t) => ['B2CS', 'B2CS_REFUND'].includes(t.classification?.gstCategory)),
      b2cl: reportable.filter((t) => t.classification?.gstCategory === 'B2CL'),
      cdn: reportable.filter((t) => ['CDNR', 'CDNUR'].includes(t.classification?.gstCategory)),
      issues: transactions.filter((t) => ['WARNING', 'ERROR'].includes(t.validation?.status))
    };
  }, [transactions]);

  const renderTxTable = (rows, emptyMsg) => {
    const scoped =
      reconFilter === 'REPORTABLE'
        ? rows.filter(isTxReportable)
        : reconFilter === 'EXCLUDED'
          ? rows.filter((t) => !isTxReportable(t))
          : rows;

    if (scoped.length === 0) {
      return (
        <div className="ledger-section prose" style={{ color: 'var(--slate)' }}>
          {emptyMsg}
        </div>
      );
    }

    return (
      <div className="ledger-section">
        <div className="std-table-wrap">
          <table className="std-table">
            <thead>
              <tr>
                <th>Invoice / CN</th>
                <th>Date</th>
                <th>Category</th>
                <th>Buyer GSTIN</th>
                <th>Buyer</th>
                <th>HSN</th>
                <th className="num">Rate</th>
                <th className="num">Taxable</th>
                <th className="num">Total tax</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {scoped.map((tx, idx) => (
                <tr key={`${tx.invoiceNumber || idx}-${tx.rowIndex || idx}`}>
                  <td className="tabular" style={{ fontWeight: 600 }}>
                    {tx.invoiceNumber || '—'}
                  </td>
                  <td className="tabular">{tx.invoiceDate || '—'}</td>
                  <td>{tx.classification?.gstCategory || '—'}</td>
                  <td className="tabular">{tx.buyerGstin || '—'}</td>
                  <td>{tx.buyerName || '—'}</td>
                  <td className="tabular">{tx.hsnCode || '—'}</td>
                  <td className="num">{tx.gstRate ?? '—'}%</td>
                  <td className="num">{formatIndianAmount(tx.calculatedTax?.taxableValue)}</td>
                  <td className="num">{formatIndianAmount(tx.calculatedTax?.totalTax)}</td>
                  <td>{tx.validation?.status || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  return (
    <div style={{ minHeight: '100vh', background: 'var(--paper)' }}>
      <header className="topbar">
        <div className="topbar-left">
          <span style={{ fontWeight: 600, fontSize: 15 }}>GSTFlow</span>
          <span style={{ color: 'var(--slate)', fontSize: 13 }}>Read-only CA snapshot</span>
        </div>
        {snapshot &&
          (submittedPasscode ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleDownloadPackWithPasscode}
            >
              <Download size={15} aria-hidden="true" />
              <span>Download CA Pack</span>
            </button>
          ) : (
            <a
              href={`/api/share/${encodeURIComponent(token)}/ca-pack`}
              className="btn btn-primary"
              style={{ textDecoration: 'none' }}
            >
              <Download size={15} aria-hidden="true" />
              <span>Download CA Pack</span>
            </a>
          ))}
      </header>

      <div className="notice-bar" role="note">
        Prepared data, not a GST return. Verify with your CA before filing.
      </div>

      <main className="main-area" style={{ maxWidth: 1200, margin: '0 auto' }}>
        {loading && (
          <div className="ledger-panel">
            <div className="ledger-section prose">Loading read-only CA snapshot…</div>
          </div>
        )}

        {!loading && error && (error.code === 'PASSCODE_REQUIRED' || error.code === 'INVALID_PASSCODE') && (
          <div className="ledger-panel">
            <form className="ledger-section" onSubmit={handleUnlockWithPasscode}>
              <h1 style={{ margin: '0 0 6px', fontSize: 20, fontWeight: 600 }}>Passcode required</h1>
              <p className="prose" style={{ margin: '0 0 12px', color: 'var(--slate)' }}>
                {error.code === 'INVALID_PASSCODE'
                  ? 'Incorrect passcode. Verify the share passcode with the business owner.'
                  : 'Enter the owner-set passcode to view this read-only CA snapshot.'}
              </p>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type="password"
                  className="text-input tabular"
                  placeholder="Enter passcode"
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                />
                <button type="submit" className="btn btn-primary">
                  Unlock snapshot
                </button>
              </div>
            </form>
          </div>
        )}

        {!loading && error && error.code !== 'PASSCODE_REQUIRED' && error.code !== 'INVALID_PASSCODE' && (() => {
          const info = renderFriendlyError(error);
          return (
            <div className="ledger-panel">
              <div className="ledger-section" style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                <ShieldAlert size={20} color="var(--error)" style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
                <div>
                  <h1 style={{ margin: '0 0 6px', fontSize: 20, fontWeight: 600 }}>{info.title}</h1>
                  <p className="prose" style={{ margin: 0, color: 'var(--slate)' }}>{info.detail}</p>
                </div>
              </div>
            </div>
          );
        })()}

        {!loading && snapshot && (
          <>
            <div className="page-header">
              <div>
                <h1 className="page-title">{snapshot.business.legalName}</h1>
                <p className="page-desc tabular">
                  GSTIN {snapshot.business.gstin} | Period {snapshot.run.period} | Run v{snapshot.run.uploadVersion} | Rules {snapshot.run.rulesVersion} | Approval: {snapshot.run.approvalStatus}
                </p>
              </div>
              <a
                href={`/api/share/${encodeURIComponent(token)}/ca-pack`}
                className="btn btn-primary"
                style={{ textDecoration: 'none' }}
              >
                <Download size={15} aria-hidden="true" />
                <span>Download CA Pack</span>
              </a>
            </div>

            {snapshot.shareLink.maskBuyerPii && (
              <div className="inline-notice" style={{ marginBottom: 12 }}>
                <div className="prose">
                  Buyer personal details on unregistered (B2C) rows are masked for privacy. Registered B2B GSTINs remain visible.
                </div>
              </div>
            )}

            <div className="ledger-panel">
              {/* Summary Band */}
              <div className="summary-band">
                <div>
                  <div className="summary-label">Total tax (reportable)</div>
                  <div className="summary-primary-figure tabular">
                    {formatInr(summaries.reportableTotals?.totalTax)}
                  </div>
                  <div className="tax-breakdown-inline tabular">
                    <span>IGST {formatInr(summaries.reportableTotals?.igst)}</span>
                    <span>CGST {formatInr(summaries.reportableTotals?.cgst)}</span>
                    <span>SGST {formatInr(summaries.reportableTotals?.sgst)}</span>
                  </div>
                </div>
                <div className="summary-secondary-group">
                  <div>
                    <div className="summary-label">Taxable value</div>
                    <div className="summary-secondary-figure tabular">
                      {formatInr(summaries.reportableTotals?.taxableValue)}
                    </div>
                  </div>
                  <div>
                    <div className="summary-label">Checksum (SHA-256)</div>
                    <div className="tabular" style={{ fontSize: 12, color: 'var(--slate)', wordBreak: 'break-all', maxWidth: 260 }}>
                      {snapshot.run.checksum || '—'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Reconciliation Strip */}
              <div className="reconciliation-strip">
                <div className="recon-equation">
                  <button
                    type="button"
                    className={`recon-segment-btn ${reconFilter === 'ALL' ? 'active' : ''}`}
                    onClick={() => setReconFilter('ALL')}
                  >
                    {buckets.total} rows in snapshot
                  </button>
                  <span style={{ color: 'var(--slate)' }}>=</span>
                  <button
                    type="button"
                    className={`recon-segment-btn ${reconFilter === 'REPORTABLE' ? 'active' : ''}`}
                    onClick={() => setReconFilter((p) => (p === 'REPORTABLE' ? 'ALL' : 'REPORTABLE'))}
                  >
                    {buckets.reportableCount} reportable ({formatInr(buckets.reportableTaxable)})
                  </button>
                  <span style={{ color: 'var(--slate)' }}>+</span>
                  <button
                    type="button"
                    className={`recon-segment-btn ${reconFilter === 'EXCLUDED' ? 'active' : ''}`}
                    onClick={() => setReconFilter((p) => (p === 'EXCLUDED' ? 'ALL' : 'EXCLUDED'))}
                  >
                    {buckets.excludedCount} excluded ({formatInr(buckets.excludedTaxable)})
                  </button>
                </div>

                <span className={`recon-status-pill ${summaries.reconciliation?.isReconciled ? 'ok' : 'error'}`}>
                  {summaries.reconciliation?.isReconciled ? (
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

              {/* Tabs */}
              <div className="filter-bar" role="tablist" aria-label="Snapshot sections">
                <div className="filter-controls" style={{ flexWrap: 'wrap' }}>
                  {SHARE_TABS.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={activeTab === tab.id}
                      className={`btn ${activeTab === tab.id ? 'btn-primary' : 'btn-secondary'}`}
                      onClick={() => setActiveTab(tab.id)}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {activeTab === 'summary' && (
                <div className="ledger-section">
                  <div className="std-table-wrap">
                    <table className="std-table">
                      <thead>
                        <tr>
                          <th>Category</th>
                          <th className="num">Rows</th>
                          <th className="num">Taxable value</th>
                          <th className="num">IGST</th>
                          <th className="num">CGST</th>
                          <th className="num">SGST</th>
                          <th className="num">Total tax</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(summaries.byCategory || {}).map(([cat, bucket]) => (
                          <tr key={cat}>
                            <td style={{ fontWeight: 600 }}>{cat}</td>
                            <td className="num">{bucket.count || 0}</td>
                            <td className="num">{formatIndianAmount(bucket.taxableValue)}</td>
                            <td className="num">{formatIndianAmount(bucket.igst)}</td>
                            <td className="num">{formatIndianAmount(bucket.cgst)}</td>
                            <td className="num">{formatIndianAmount(bucket.sgst)}</td>
                            <td className="num">{formatIndianAmount(bucket.totalTax)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {activeTab === 'b2b' && renderTxTable(buckets.b2b, 'No B2B rows in this run.')}
              {activeTab === 'b2cs' && renderTxTable(buckets.b2cs, 'No B2CS rows in this run.')}
              {activeTab === 'b2cl' && renderTxTable(buckets.b2cl, 'No B2CL rows in this run.')}
              {activeTab === 'cdn' && renderTxTable(buckets.cdn, 'No CDNR/CDNUR rows in this run.')}

              {activeTab === 'hsn' && (
                <div className="ledger-section">
                  <div className="std-table-wrap">
                    <table className="std-table">
                      <thead>
                        <tr>
                          <th>HSN</th>
                          <th className="num">Rate</th>
                          <th className="num">Rows</th>
                          <th className="num">Taxable value</th>
                          <th className="num">Total tax</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(summaries.hsnSummary || []).map((row) => (
                          <tr key={`${row.hsnCode}-${row.gstRate}`}>
                            <td className="tabular">{row.hsnCode}</td>
                            <td className="num">{row.gstRate}%</td>
                            <td className="num">{row.count}</td>
                            <td className="num">{formatIndianAmount(row.taxableValue)}</td>
                            <td className="num">{formatIndianAmount(row.totalTax)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {activeTab === 'state' && (
                <div className="ledger-section">
                  <div className="std-table-wrap">
                    <table className="std-table">
                      <thead>
                        <tr>
                          <th>State</th>
                          <th>Supply type</th>
                          <th className="num">Rows</th>
                          <th className="num">Taxable value</th>
                          <th className="num">Total tax</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(summaries.stateSummary || []).map((row) => (
                          <tr key={`${row.stateCode}-${row.supplyType}`}>
                            <td>{row.stateName} ({row.stateCode})</td>
                            <td>{row.supplyType}</td>
                            <td className="num">{row.count}</td>
                            <td className="num">{formatIndianAmount(row.taxableValue)}</td>
                            <td className="num">{formatIndianAmount(row.totalTax)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {activeTab === 'rate' && (
                <div className="ledger-section">
                  <div className="std-table-wrap">
                    <table className="std-table">
                      <thead>
                        <tr>
                          <th className="num">GST rate</th>
                          <th className="num">Rows</th>
                          <th className="num">Taxable value</th>
                          <th className="num">Total tax</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(summaries.taxRateSummary || []).map((row) => (
                          <tr key={row.gstRate}>
                            <td className="num">{row.gstRate}%</td>
                            <td className="num">{row.count}</td>
                            <td className="num">{formatIndianAmount(row.taxableValue)}</td>
                            <td className="num">{formatIndianAmount(row.totalTax)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {activeTab === 'issues' && (
                <div className="ledger-section">
                  {buckets.issues.length === 0 ? (
                    <div className="prose" style={{ color: 'var(--ok)' }}>
                      No warnings or errors in this snapshot.
                    </div>
                  ) : (
                    <div className="std-table-wrap">
                      <table className="std-table">
                        <thead>
                          <tr>
                            <th>Status</th>
                            <th>Invoice</th>
                            <th>Details</th>
                          </tr>
                        </thead>
                        <tbody>
                          {buckets.issues.map((tx, idx) => (
                            <tr key={`${tx.invoiceNumber || idx}-${idx}`}>
                              <td style={{ whiteSpace: 'nowrap' }}>
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: tx.validation?.status === 'ERROR' ? 'var(--error)' : 'var(--flag)', fontWeight: 600 }}>
                                  <AlertTriangle size={14} aria-hidden="true" />
                                  <span>{tx.validation?.status}</span>
                                </span>
                              </td>
                              <td className="tabular">{tx.invoiceNumber || '—'}</td>
                              <td className="prose">
                                {(tx.validation?.issues || []).map((i) => i.message).join('; ')}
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
          </>
        )}
      </main>
    </div>
  );
}
