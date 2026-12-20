import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { formatInr, formatIndianAmount } from '../utils/formatters.js';

function formatDeltaAmount(val) {
  const num = Number(val || 0);
  if (num > 0) return `+${formatIndianAmount(num)}`;
  return formatIndianAmount(num);
}

function formatDeltaPct(pct) {
  if (pct === null || pct === undefined) return 'New';
  const num = Number(pct);
  return `${num > 0 ? '+' : ''}${num}%`;
}

export function InsightsView({ processedData, onNavigate }) {
  const periods = processedData?.periods || [];
  const [prevPeriod, setPrevPeriod] = useState('');
  const [currPeriod, setCurrPeriod] = useState('');

  const [config, setConfig] = useState({
    largeInvoiceAbsoluteInr: 100000,
    largeInvoiceMedianMultiplier: 5,
    invoiceGapThreshold: 1,
    highReturnRatePercent: 15
  });

  const [analysis, setAnalysis] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [dimensionTab, setDimensionTab] = useState('category');

  useEffect(() => {
    if (periods.length >= 2) {
      setPrevPeriod(periods[periods.length - 2]);
      setCurrPeriod(periods[periods.length - 1]);
    } else if (periods.length === 1) {
      setPrevPeriod('');
      setCurrPeriod(periods[0]);
    } else {
      setPrevPeriod('');
      setCurrPeriod('ALL');
    }
  }, [periods.join(',')]);

  const runAnalysis = async (targetCurr = currPeriod, targetPrev = prevPeriod, cfg = config) => {
    const txs = processedData?.batch?.transactions;
    if (!txs || txs.length === 0) return;

    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/analyze-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transactions: txs,
          currentPeriod: targetCurr || 'ALL',
          previousPeriod: targetPrev || null,
          config: cfg
        })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error?.message || 'Could not compute deterministic comparison and anomalies.');
      } else {
        setAnalysis(data);
      }
    } catch {
      setError('Could not reach backend /api/analyze-batch.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (processedData?.batch?.transactions?.length && currPeriod) {
      runAnalysis(currPeriod, prevPeriod, config);
    }
  }, [processedData, currPeriod, prevPeriod]);

  if (!processedData) {
    return (
      <>
        <div className="page-header">
          <div>
            <h1 className="page-title">Compare & anomaly checks</h1>
            <p className="page-desc">
              Deterministic month-over-month deltas and rule-based GST anomaly warnings.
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

        <div className="ledger-panel">
          <div className="ledger-section prose">
            No report uploaded. Upload your report (CSV) to inspect month comparison and anomaly
            checks.
          </div>
        </div>
      </>
    );
  }

  const comparison = analysis?.comparison || null;
  const anomalies = analysis?.anomalies?.anomalies || [];

  const activeDimRows =
    dimensionTab === 'category'
      ? comparison?.byCategory || []
      : dimensionTab === 'state'
        ? comparison?.byState || []
        : comparison?.byTaxRate || [];

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Compare & anomaly checks</h1>
          <p className="page-desc">
            Deterministic month-over-month deltas and configurable threshold warnings (no AI).
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={loading}
          onClick={() => runAnalysis(currPeriod, prevPeriod, config)}
        >
          {loading ? 'Checking…' : 'Run checks'}
        </button>
      </div>

      {error && (
        <div className="inline-notice error" role="alert">
          <div>{error}</div>
        </div>
      )}

      <div className="ledger-panel">
        {/* Controls strip */}
        <div className="ledger-section">
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
              gap: 10
            }}
          >
            <div>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                Previous period
              </label>
              <select
                className="ledger-input"
                value={prevPeriod}
                onChange={(e) => setPrevPeriod(e.target.value)}
              >
                <option value="">None (single period)</option>
                {periods.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                Current period
              </label>
              <select
                className="ledger-input"
                value={currPeriod}
                onChange={(e) => setCurrPeriod(e.target.value)}
              >
                <option value="ALL">All periods</option>
                {periods.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                High return rate threshold (%)
              </label>
              <input
                type="number"
                className="ledger-input tabular"
                value={config.highReturnRatePercent}
                onChange={(e) =>
                  setConfig((c) => ({ ...c, highReturnRatePercent: Number(e.target.value || 15) }))
                }
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                Large invoice threshold (₹)
              </label>
              <input
                type="number"
                className="ledger-input tabular"
                value={config.largeInvoiceAbsoluteInr}
                onChange={(e) =>
                  setConfig((c) => ({
                    ...c,
                    largeInvoiceAbsoluteInr: Number(e.target.value || 100000)
                  }))
                }
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                Invoice median multiplier (x)
              </label>
              <input
                type="number"
                className="ledger-input tabular"
                value={config.largeInvoiceMedianMultiplier}
                onChange={(e) =>
                  setConfig((c) => ({
                    ...c,
                    largeInvoiceMedianMultiplier: Number(e.target.value || 5)
                  }))
                }
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                Sequence gap threshold
              </label>
              <input
                type="number"
                min={1}
                className="ledger-input tabular"
                value={config.invoiceGapThreshold}
                onChange={(e) =>
                  setConfig((c) => ({ ...c, invoiceGapThreshold: Number(e.target.value || 1) }))
                }
              />
            </div>
          </div>
        </div>

        {/* Anomaly checks output */}
        <div className="ledger-section">
          <h2 style={{ margin: '0 0 10px', fontSize: 16, fontWeight: 600 }}>
            Anomaly checks ({anomalies.length} warning{anomalies.length === 1 ? '' : 's'})
          </h2>
          {anomalies.length === 0 ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--ok)', fontSize: 13 }}>
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>No deterministic anomaly thresholds exceeded for this scope.</span>
            </div>
          ) : (
            <div className="std-table-wrap">
              <table className="std-table">
                <thead>
                  <tr>
                    <th>Severity</th>
                    <th>Check</th>
                    <th>Scope</th>
                    <th>Trigger details (exact numbers)</th>
                  </tr>
                </thead>
                <tbody>
                  {anomalies.map((item, idx) => (
                    <tr key={`${item.code}-${item.key}-${idx}`}>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            color: 'var(--flag)',
                            fontWeight: 600
                          }}
                        >
                          <AlertTriangle size={14} aria-hidden="true" />
                          <span>Warning</span>
                        </span>
                      </td>
                      <td className="tabular" style={{ fontSize: 12 }}>
                        {item.code}
                      </td>
                      <td className="tabular">{item.key}</td>
                      <td className="prose">{item.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Month-over-Month comparison */}
        <div className="ledger-section">
          <h2 style={{ margin: '0 0 10px', fontSize: 16, fontWeight: 600 }}>
            Month-over-month comparison
          </h2>

          {!comparison ? (
            <div className="prose" style={{ color: 'var(--slate)' }}>
              Select both a previous period and a current period (with rows in both months) to view
              month-over-month deltas and top contributing invoices/SKUs.
            </div>
          ) : (
            <>
              <div className="summary-band" style={{ marginBottom: 14 }}>
                <div>
                  <div className="summary-label">
                    Total tax change ({comparison.previousPeriod} vs {comparison.currentPeriod})
                  </div>
                  <div className="summary-primary-figure tabular">
                    {formatDeltaAmount(comparison.overall.totalTax.delta)}
                  </div>
                  <div className="tax-breakdown-inline tabular">
                    <span>Prev {formatInr(comparison.overall.totalTax.previous)}</span>
                    <span>Curr {formatInr(comparison.overall.totalTax.current)}</span>
                    <span>Change {formatDeltaPct(comparison.overall.totalTax.deltaPercent)}</span>
                  </div>
                </div>
                <div className="summary-secondary-group">
                  <div>
                    <div className="summary-label">Net taxable delta</div>
                    <div className="summary-secondary-figure tabular">
                      {formatDeltaAmount(comparison.overall.taxableValue.delta)}
                    </div>
                  </div>
                  <div>
                    <div className="summary-label">Credit notes / returns delta</div>
                    <div className="summary-secondary-figure tabular">
                      {formatDeltaAmount(comparison.overall.creditNoteAmount.delta)}
                    </div>
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                {[
                  { id: 'category', label: 'By category' },
                  { id: 'state', label: 'By state' },
                  { id: 'rate', label: 'By tax rate' }
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    className={`btn ${dimensionTab === tab.id ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => setDimensionTab(tab.id)}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="std-table-wrap" style={{ marginBottom: 14 }}>
                <table className="std-table">
                  <thead>
                    <tr>
                      <th>Segment</th>
                      <th className="num">Prev taxable</th>
                      <th className="num">Curr taxable</th>
                      <th className="num">Taxable delta</th>
                      <th className="num">Tax delta</th>
                      <th>Top contributing invoices / SKUs</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeDimRows.map((row) => (
                      <tr key={row.key}>
                        <td style={{ fontWeight: 600 }}>{row.label}</td>
                        <td className="num">{formatIndianAmount(row.previous.taxableValue)}</td>
                        <td className="num">{formatIndianAmount(row.current.taxableValue)}</td>
                        <td className="num">{formatDeltaAmount(row.deltas.taxableValue.delta)}</td>
                        <td className="num">{formatDeltaAmount(row.deltas.totalTax.delta)}</td>
                        <td className="tabular" style={{ fontSize: 12 }}>
                          {row.topContributingSkus
                            .slice(0, 2)
                            .map((s) => `${s.sku || s.key} (${formatDeltaAmount(s.deltaTaxable)})`)
                            .join(', ') ||
                            row.topContributingInvoices
                              .slice(0, 2)
                              .map((inv) => `${inv.invoiceNumber} (${formatIndianAmount(inv.taxableValue)})`)
                              .join(', ') ||
                            '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <h3 style={{ margin: '0 0 8px', fontSize: 14, fontWeight: 600 }}>
                Top contributing invoices overall
              </h3>
              <div className="std-table-wrap">
                <table className="std-table">
                  <thead>
                    <tr>
                      <th>Period side</th>
                      <th>Invoice #</th>
                      <th>Type</th>
                      <th>Category</th>
                      <th>SKU / HSN</th>
                      <th className="num">Taxable value</th>
                      <th className="num">Total tax</th>
                    </tr>
                  </thead>
                  <tbody>
                    {comparison.topContributingInvoices.map((inv, idx) => (
                      <tr key={`${inv.side}-${inv.invoiceNumber}-${idx}`}>
                        <td>{inv.side === 'curr' ? comparison.currentPeriod : comparison.previousPeriod}</td>
                        <td className="tabular">{inv.invoiceNumber}</td>
                        <td>{inv.transactionType}</td>
                        <td>{inv.gstCategory}</td>
                        <td className="tabular">{inv.sku || inv.hsnCode || '—'}</td>
                        <td className="num">{formatIndianAmount(inv.taxableValue)}</td>
                        <td className="num">{formatIndianAmount(inv.totalTax)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
