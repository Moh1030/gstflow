import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { formatInr, formatIndianAmount, isTxReportable } from '../utils/formatters.js';

export function ExportView({
  processedData,
  exporting,
  approvalStatus = 'pending_review',
  lastExportMeta = null,
  selectedPeriod = 'ALL',
  featureFlags = { accountingExport: false },
  onMarkReviewed,
  onDownloadExcel,
  onDownloadCaPack,
  onDownloadAccountingExport,
  onNavigate
}) {
  const [acctFormat, setAcctFormat] = useState('tally_xml');
  const [salesLedger, setSalesLedger] = useState('Amazon GST Sales');
  const [b2cPartyLedger, setB2cPartyLedger] = useState('Amazon B2C Customer');
  if (!processedData) {
    return (
      <>
        <div className="page-header">
          <div>
            <h1 className="page-title">Export workbook</h1>
            <p className="page-desc">
              Download the Excel preparation workbook with formula-audited totals and CA notes.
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
            No report uploaded. Upload your Amazon tax report (CSV) to begin.
          </div>
        </div>
      </>
    );
  }

  const { transactions, summaries } = processedData.batch;
  const warningsCount = summaries.statusCounts?.WARNING || 0;
  const exportBlockedByApproval = warningsCount > 0 && approvalStatus !== 'reviewed';
  const reportableRows = transactions.filter(isTxReportable);
  const excludedCount = transactions.length - reportableRows.length;
  const flagCount = transactions.reduce(
    (acc, t) =>
      acc +
      (t.validation?.issues || []).filter(
        (i) => i.severity === 'ERROR' || i.severity === 'WARNING'
      ).length,
    0
  );

  const countByCat = (cats) =>
    reportableRows.filter((t) => cats.includes(t.classification?.gstCategory)).length;

  const manifestRows = [
    { name: 'Summary', purpose: 'Formula-audited totals and reconciliation check', rows: 1 },
    { name: 'Transactions', purpose: 'All rows with file vs calculated tax and flags', rows: transactions.length },
    { name: 'B2B', purpose: 'Registered buyer preparation table', rows: countByCat(['B2B']) },
    { name: 'B2CS', purpose: 'Unregistered buyer preparation table (incl. refunds)', rows: countByCat(['B2CS', 'B2CS_REFUND']) },
    { name: 'B2CL', purpose: 'Large interstate unregistered preparation table', rows: countByCat(['B2CL']) },
    { name: 'CDNR', purpose: 'Registered credit note preparation table', rows: countByCat(['CDNR']) },
    { name: 'CDNUR', purpose: 'Large unregistered credit note preparation table', rows: countByCat(['CDNUR']) },
    { name: 'HSN Summary', purpose: 'HSN and rate summary', rows: summaries.hsnSummary.length },
    { name: 'State Summary', purpose: 'Place of supply summary', rows: summaries.stateSummary.length },
    { name: 'Tax-Rate Summary', purpose: 'GST slab summary', rows: summaries.taxRateSummary.length },
    { name: 'Errors & Warnings', purpose: 'One row per validation flag with amounts', rows: flagCount },
    { name: 'Excluded', purpose: 'Cancelled, duplicate, and error rows with reasons', rows: excludedCount },
    { name: 'Assumptions', purpose: 'CA review checklist items', rows: 17 }
  ].filter((sheet) => {
    if (['B2B', 'B2CS', 'B2CL', 'CDNR', 'CDNUR'].includes(sheet.name)) {
      return sheet.rows > 0;
    }
    return true;
  });

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Export workbook</h1>
          <p className="page-desc">
            Download the multi-sheet Excel preparation file with formula-audited totals and CA
            notes.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {onDownloadCaPack && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={exporting || exportBlockedByApproval}
              onClick={onDownloadCaPack}
            >
              Download CA pack
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={exporting || exportBlockedByApproval}
            onClick={onDownloadExcel}
          >
            {exporting ? 'Preparing Excel…' : 'Download Excel'}
          </button>
        </div>
      </div>

      {exportBlockedByApproval ? (
        <div
          className="inline-notice warning"
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}
        >
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
            <div className="prose">
              {approvalStatus === 'reopened'
                ? `Approval was re-opened after a row edit. Review ${warningsCount} warning(s) and mark this run as reviewed before downloading Excel.`
                : `Export requires owner approval because ${warningsCount} warning row(s) are present. Verify the warnings and mark this run as reviewed.`}
            </div>
          </div>
          {onMarkReviewed && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ flexShrink: 0 }}
              onClick={onMarkReviewed}
            >
              Mark as reviewed
            </button>
          )}
        </div>
      ) : (
        <div className="inline-notice warning">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
          <div className="prose">
            Category sheets are preparation tables, not the official GSTN offline template.
            Verify all figures with your CA before filing.
          </div>
        </div>
      )}

      <div className="ledger-panel">
        <div className="summary-band">
          <div>
            <div className="summary-label">Total tax (reportable)</div>
            <div className="summary-primary-figure tabular">
              {formatInr(summaries.reportableTotals.totalTax)}
            </div>
            <div className="tax-breakdown-inline tabular">
              <span>IGST {formatInr(summaries.reportableTotals.igst)}</span>
              <span>CGST {formatInr(summaries.reportableTotals.cgst)}</span>
              <span>SGST {formatInr(summaries.reportableTotals.sgst)}</span>
            </div>
          </div>

          <div className="summary-secondary-group">
            <div>
              <div className="summary-label">Taxable value</div>
              <div className="summary-secondary-figure tabular">
                {formatInr(summaries.reportableTotals.taxableValue)}
              </div>
            </div>
            <div>
              <div className="summary-label">Reconciliation</div>
              <div style={{ marginTop: 4 }}>
                <span
                  className={`recon-status-pill ${summaries.reconciliation.isReconciled ? 'ok' : 'error'}`}
                >
                  <CheckCircle2 size={14} aria-hidden="true" />
                  <span>
                    {summaries.reconciliation.isReconciled
                      ? 'Reconciled'
                      : 'Does not reconcile'}
                  </span>
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Workbook Sheet Manifest */}
        <div className="ledger-section">
          <h2 style={{ margin: '0 0 10px', fontSize: 16, fontWeight: 600 }}>
            Workbook sheets ({manifestRows.length})
          </h2>
          <div className="std-table-wrap">
            <table className="std-table">
              <thead>
                <tr>
                  <th>Sheet</th>
                  <th>Contents</th>
                  <th className="num">Rows</th>
                </tr>
              </thead>
              <tbody>
                {manifestRows.map((sheet) => (
                  <tr key={sheet.name}>
                    <td style={{ fontWeight: 600 }}>{sheet.name}</td>
                    <td style={{ color: 'var(--slate)' }}>{sheet.purpose}</td>
                    <td className="num">{sheet.rows}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* HSN & State Summary Previews */}
        <div className="ledger-section">
          <h2 style={{ margin: '0 0 10px', fontSize: 16, fontWeight: 600 }}>
            HSN summary
          </h2>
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
                {summaries.hsnSummary.map((row) => (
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

        <div className="ledger-section">
          <h2 style={{ margin: '0 0 10px', fontSize: 16, fontWeight: 600 }}>
            Export & rules metadata
          </h2>
          <div className="std-table-wrap">
            <table className="std-table">
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Value</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td style={{ fontWeight: 600 }}>Business</td>
                  <td>{lastExportMeta?.businessName || 'Stateless Session'}</td>
                </tr>
                <tr>
                  <td style={{ fontWeight: 600 }}>GSTIN</td>
                  <td className="tabular">
                    {lastExportMeta?.gstin ||
                      transactions.find((t) => t.sellerGstin)?.sellerGstin ||
                      '—'}
                  </td>
                </tr>
                <tr>
                  <td style={{ fontWeight: 600 }}>Period</td>
                  <td className="tabular">{lastExportMeta?.period || selectedPeriod || 'ALL'}</td>
                </tr>
                <tr>
                  <td style={{ fontWeight: 600 }}>Run ID</td>
                  <td className="tabular">{lastExportMeta?.runId || 'stateless-session'}</td>
                </tr>
                <tr>
                  <td style={{ fontWeight: 600 }}>Approval status</td>
                  <td>
                    {approvalStatus === 'reviewed'
                      ? 'Reviewed'
                      : approvalStatus === 'reopened'
                        ? 'Re-opened (needs review)'
                        : 'Pending review'}
                  </td>
                </tr>
                <tr>
                  <td style={{ fontWeight: 600 }}>Engine version</td>
                  <td className="tabular">{lastExportMeta?.engineVersion || '1.0.0'}</td>
                </tr>
                <tr>
                  <td style={{ fontWeight: 600 }}>Rules version</td>
                  <td className="tabular">{lastExportMeta?.rulesVersion || '2026.04.1'}</td>
                </tr>
                <tr>
                  <td style={{ fontWeight: 600 }}>Exported timestamp</td>
                  <td className="tabular">
                    {lastExportMeta?.exportedAt || 'Generated on download'}
                  </td>
                </tr>
                <tr>
                  <td style={{ fontWeight: 600 }}>Exported by</td>
                  <td>{lastExportMeta?.exportedBy || 'Stateless User'}</td>
                </tr>
                <tr>
                  <td style={{ fontWeight: 600 }}>Checksum (SHA-256)</td>
                  <td className="tabular" style={{ wordBreak: 'break-all' }}>
                    {lastExportMeta?.checksum || 'Computed deterministically on download'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div className="ledger-section">
          <h2 style={{ margin: '0 0 10px', fontSize: 16, fontWeight: 600 }}>
            Place of supply summary
          </h2>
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
                {summaries.stateSummary.map((row) => (
                  <tr key={`${row.stateCode}-${row.supplyType}`}>
                    <td>
                      {row.stateName} ({row.stateCode})
                    </td>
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

        <div className="ledger-section">
          <h2 style={{ margin: '0 0 8px', fontSize: 16, fontWeight: 600 }}>
            Accounting software export (Tally / Zoho / Busy)
          </h2>
          {!featureFlags?.accountingExport ? (
            <div className="inline-notice warning">
              <div className="prose">
                Gated behind feature flag <strong>FEATURE_ACCOUNTING_EXPORT</strong> (off by default).
                Review <code>docs/export-formats.md</code> with your CA and set{' '}
                <code>FEATURE_ACCOUNTING_EXPORT=true</code> in <code>.env</code> to enable Tally XML,
                Zoho Books India CSV, and Busy Excel downloads.
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
              <div>
                <label
                  htmlFor="acct-format-select"
                  style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}
                >
                  Target accounting format
                </label>
                <select
                  id="acct-format-select"
                  className="select-input"
                  value={acctFormat}
                  onChange={(e) => setAcctFormat(e.target.value)}
                >
                  <option value="tally_xml">TallyPrime XML (.xml)</option>
                  <option value="zoho_csv">Zoho Books India CSV (.zip)</option>
                  <option value="busy_xlsx">Busy Accounting Excel (.xlsx)</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="acct-sales-ledger"
                  style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}
                >
                  Sales ledger name
                </label>
                <input
                  id="acct-sales-ledger"
                  type="text"
                  className="text-input"
                  value={salesLedger}
                  onChange={(e) => setSalesLedger(e.target.value)}
                />
              </div>
              <div>
                <label
                  htmlFor="acct-b2c-party"
                  style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}
                >
                  B2C party ledger name
                </label>
                <input
                  id="acct-b2c-party"
                  type="text"
                  className="text-input"
                  value={b2cPartyLedger}
                  onChange={(e) => setB2cPartyLedger(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={exporting || exportBlockedByApproval}
                onClick={() =>
                  onDownloadAccountingExport &&
                  onDownloadAccountingExport({
                    format: acctFormat,
                    ledgerConfig: { salesLedger, b2cPartyLedger }
                  })
                }
              >
                Download accounting export
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
