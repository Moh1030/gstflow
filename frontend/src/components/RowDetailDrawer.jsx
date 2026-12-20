import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { StatusBadge } from './StatusBadge.jsx';
import {
  formatIndianAmount,
  formatSupplyType,
  formatFlagLabel,
  explainValidationIssue,
  isTxReportable
} from '../utils/formatters.js';

const EDITABLE_FIELD_OPTIONS = [
  { key: 'buyerGstin', label: 'Buyer GSTIN' },
  { key: 'placeOfSupplyCode', label: 'Place of supply (state code/name)' },
  { key: 'shipFromStateCode', label: 'Ship-from state' },
  { key: 'hsnCode', label: 'HSN / SAC code' },
  { key: 'gstRate', label: 'GST rate (%)' },
  { key: 'invoiceDate', label: 'Invoice date (YYYY-MM-DD)' },
  { key: 'originalInvoiceNumber', label: 'Original invoice number' },
  { key: 'transactionType', label: 'Transaction type (SALE, CREDIT_NOTE, CANCELLED)' }
];

function formatDiffCell(inFile, calculated) {
  if (
    inFile === null ||
    inFile === undefined ||
    calculated === null ||
    calculated === undefined ||
    !Number.isFinite(Number(inFile)) ||
    !Number.isFinite(Number(calculated))
  ) {
    return null;
  }
  const diff = Number((Number(inFile) - Number(calculated)).toFixed(2));
  if (Math.abs(diff) <= 0.01) return null;
  const sign = diff > 0 ? '+' : '-';
  return `${sign}${formatIndianAmount(Math.abs(diff))}`;
}

export function RowDetailDrawer({
  tx,
  canEdit = true,
  revalidating = false,
  lastRevalidation = null,
  editError = null,
  onRevalidateRow,
  onClose
}) {
  const closeBtnRef = useRef(null);
  const [fieldName, setFieldName] = useState('buyerGstin');
  const [afterValue, setAfterValue] = useState('');
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (!tx) return undefined;
    closeBtnRef.current?.focus();

    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tx, onClose]);

  useEffect(() => {
    if (!tx) return;
    const rawVal = tx[fieldName];
    setAfterValue(rawVal === null || rawVal === undefined ? '' : String(rawVal));
  }, [tx, fieldName]);

  if (!tx) return null;

  const rep = tx.reportedTax || null;
  const calc = tx.calculatedTax || {};
  const issues = tx.validation?.issues || [];
  const reportable = isTxReportable(tx);

  const comparisonRows = [
    {
      label: 'Taxable value',
      inFile: tx.taxableValue,
      calculated: calc.taxableValue
    },
    {
      label: 'CGST',
      inFile: rep ? rep.cgst : null,
      calculated: calc.cgst
    },
    {
      label: 'SGST',
      inFile: rep ? rep.sgst : null,
      calculated: calc.sgst
    },
    {
      label: 'IGST',
      inFile: rep ? rep.igst : null,
      calculated: calc.igst
    },
    {
      label: 'Total tax',
      inFile: rep ? rep.total : null,
      calculated: calc.totalTax
    },
    {
      label: 'Invoice total',
      inFile:
        tx.taxableValue !== null && rep
          ? Number(tx.taxableValue) + Number(rep.total || 0)
          : null,
      calculated: calc.invoiceTotal
    }
  ];

  const handleSubmitEdit = (e) => {
    e.preventDefault();
    if (!onRevalidateRow) return;
    onRevalidateRow({
      rowIndex: tx.rowIndex,
      action: 'edit',
      fieldName,
      afterValue,
      reason
    });
  };

  const handleRevert = () => {
    if (!onRevalidateRow) return;
    onRevalidateRow({
      rowIndex: tx.rowIndex,
      action: 'revert',
      reason: reason.trim().length >= 3 ? reason : 'Revert to source file value'
    });
  };

  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="drawer-invoice-title"
      onClick={onClose}
    >
      <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <div>
            <h2 id="drawer-invoice-title" className="drawer-title tabular">
              {tx.invoiceNumber || 'Blank invoice number'}
            </h2>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                flexWrap: 'wrap',
                marginTop: 6
              }}
            >
              <StatusBadge status={tx.validation?.status} />
              <span style={{ fontSize: 13, color: 'var(--slate)' }}>
                {tx.classification?.gstCategory}
              </span>
              <span style={{ fontSize: 13, color: 'var(--slate)' }}>
                {formatSupplyType(tx.classification?.supplyType)}
              </span>
              <span style={{ fontSize: 13, color: 'var(--slate)' }}>
                {reportable ? 'Reportable' : 'Excluded'}
              </span>
              {tx.isEdited && <span className="flag-chip">Edited</span>}
            </div>
          </div>

          <button
            ref={closeBtnRef}
            type="button"
            className="btn btn-secondary"
            onClick={onClose}
            aria-label="Close transaction drawer"
          >
            <X size={15} aria-hidden="true" />
            <span>Close</span>
          </button>
        </div>

        <div className="drawer-body">
          {/* Metadata table */}
          <div className="std-table-wrap">
            <table className="std-table">
              <tbody>
                <tr>
                  <th style={{ width: 150 }}>Row number</th>
                  <td className="tabular">{tx.rowIndex}</td>
                </tr>
                <tr>
                  <th>Invoice date (IST)</th>
                  <td className="tabular">{tx.invoiceDate || '—'}</td>
                </tr>
                <tr>
                  <th>Original invoice</th>
                  <td className="tabular">{tx.originalInvoiceNumber || '—'}</td>
                </tr>
                <tr>
                  <th>Supplier to POS</th>
                  <td className="tabular">
                    {tx.supplierStateCode || '—'} to {tx.placeOfSupplyCode || '—'} (Ship-from{' '}
                    {tx.shipFromStateCode || '—'})
                  </td>
                </tr>
                <tr>
                  <th>Buyer GSTIN</th>
                  <td className="tabular">{tx.buyerGstin || 'Unregistered (B2C)'}</td>
                </tr>
                <tr>
                  <th>HSN / SKU / Rate</th>
                  <td className="tabular">
                    {tx.hsnCode || '—'} / {tx.sku || '—'} /{' '}
                    {tx.gstRate !== null && tx.gstRate !== undefined ? `${tx.gstRate}%` : '—'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Side-by-side comparison: In the file vs Calculated */}
          <div>
            <h3 className="drawer-section-title">In the file vs Calculated</h3>
            <div className="ledger-panel std-table-wrap">
              <table className="std-table">
                <thead>
                  <tr>
                    <th>Component</th>
                    <th className="num">In the file</th>
                    <th className="num">Calculated</th>
                    <th className="num">Difference</th>
                  </tr>
                </thead>
                <tbody>
                  {comparisonRows.map((row) => {
                    const diff = formatDiffCell(row.inFile, row.calculated);
                    return (
                      <tr key={row.label}>
                        <td>{row.label}</td>
                        <td className="num">{formatIndianAmount(row.inFile)}</td>
                        <td className="num">{formatIndianAmount(row.calculated)}</td>
                        <td className={`num ${diff ? 'diff-mark' : ''}`}>
                          {diff || '0.00'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Edit and Re-validate (allowed fields only; computed tax never editable) */}
          {canEdit && onRevalidateRow && (
            <div>
              <h3 className="drawer-section-title">Edit allowed field and re-validate</h3>
              <form
                onSubmit={handleSubmitEdit}
                className="ledger-panel"
                style={{ padding: 12, display: 'grid', gap: 10 }}
              >
                <div>
                  <label
                    htmlFor="edit-field-select"
                    style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}
                  >
                    Field
                  </label>
                  <select
                    id="edit-field-select"
                    className="select-input"
                    style={{ width: '100%' }}
                    value={fieldName}
                    onChange={(e) => setFieldName(e.target.value)}
                  >
                    {EDITABLE_FIELD_OPTIONS.map((opt) => (
                      <option key={opt.key} value={opt.key}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="edit-after-value"
                    style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}
                  >
                    New value
                  </label>
                  <input
                    id="edit-after-value"
                    type="text"
                    className="text-input tabular"
                    style={{ width: '100%' }}
                    value={afterValue}
                    onChange={(e) => setAfterValue(e.target.value)}
                    placeholder="Leave blank to clear optional field"
                  />
                </div>

                <div>
                  <label
                    htmlFor="edit-reason-input"
                    style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}
                  >
                    Reason (required)
                  </label>
                  <input
                    id="edit-reason-input"
                    type="text"
                    className="text-input"
                    style={{ width: '100%' }}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Fixed buyer GSTIN typo per invoice PDF"
                    required
                    minLength={3}
                  />
                </div>

                {editError && (
                  <div className="inline-notice error" style={{ marginBottom: 0 }} role="alert">
                    {editError}
                  </div>
                )}

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={revalidating || reason.trim().length < 3}
                  >
                    {revalidating ? 'Re-validating…' : 'Re-validate'}
                  </button>

                  {tx.isEdited && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={revalidating}
                      onClick={handleRevert}
                    >
                      Revert to source
                    </button>
                  )}
                </div>
              </form>

              {lastRevalidation && lastRevalidation.rowIndex === tx.rowIndex && (
                <div className="flag-explain-box" style={{ marginTop: 10 }}>
                  <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 4 }}>
                    Re-validation result (Before to After)
                  </div>
                  <div className="tabular" style={{ fontSize: 13 }}>
                    Status: {lastRevalidation.before.status} to{' '}
                    <strong>{lastRevalidation.after.validation?.status}</strong> — Category:{' '}
                    {lastRevalidation.before.category} to{' '}
                    <strong>{lastRevalidation.after.classification?.gstCategory}</strong>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Flags & plain explanations */}
          <div>
            <h3 className="drawer-section-title">Validation flags</h3>
            {issues.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--slate)' }}>
                No validation flags on this row.
              </div>
            ) : (
              <div style={{ display: 'grid', gap: 8 }}>
                {issues.map((issue, idx) => (
                  <div key={`${issue.code}-${idx}`} className="flag-explain-box">
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        marginBottom: 6
                      }}
                    >
                      <StatusBadge status={issue.severity} />
                      <span className="flag-chip" title={issue.code}>
                        {formatFlagLabel(issue.code)}
                      </span>
                    </div>
                    <div className="prose" style={{ fontSize: 13, color: 'var(--ink)' }}>
                      {explainValidationIssue(issue)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
