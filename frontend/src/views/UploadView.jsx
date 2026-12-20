import React, { useRef, useState } from 'react';
import { Upload, AlertCircle, CheckCircle2 } from 'lucide-react';
import { formatInr, formatParserError } from '../utils/formatters.js';
import { GuidedMappingPanel } from '../components/GuidedMappingPanel.jsx';

const STEPS = [
  { num: 1, id: 'upload', label: 'Upload' },
  { num: 2, id: 'check', label: 'Check columns' },
  { num: 3, id: 'process', label: 'Process' },
  { num: 4, id: 'review', label: 'Review' },
  { num: 5, id: 'export', label: 'Export' }
];

export function UploadView({
  stepIndex,
  columnCheck,
  uploadError,
  busy,
  processedData,
  templates = [],
  selectedTemplateKeyVersion = '',
  selectedCsvText = '',
  onSelectTemplate,
  onSaveTemplateAndRecheck,
  onSelectFile,
  onCheckSample,
  onProcessCurrent,
  onNavigate
}) {
  const fileInputRef = useRef(null);
  const [dragging, setDragging] = useState(false);

  const activeTemplate =
    templates.find((t) => `${t.templateKey}:${t.version}` === selectedTemplateKeyVersion) ||
    templates[0] ||
    null;

  const handleDrop = (e) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) onSelectFile(file);
  };

  const renderPrimaryAction = () => {
    if (columnCheck?.ok && !processedData) {
      return (
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={onProcessCurrent}
        >
          {busy ? 'Processing…' : 'Process report'}
        </button>
      );
    }
    if (processedData) {
      return (
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => onNavigate('review:all')}
        >
          Review transactions
        </button>
      );
    }
    return (
      <button
        type="button"
        className="btn btn-primary"
        disabled={busy}
        onClick={onCheckSample}
      >
        {busy ? 'Loading…' : 'Load sample report'}
      </button>
    );
  };

  const summary = processedData?.batch?.summaries;

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Upload report</h1>
          <p className="page-desc">
            Upload your Amazon India tax report (CSV) to verify columns and compute GST totals.
          </p>
        </div>
        {renderPrimaryAction()}
      </div>

      {/* Numbered 5-step sequence (only numbered element in the UI) */}
      <div className="stepper" aria-label="Upload sequence">
        {STEPS.map((step, idx) => {
          const isDone = idx < stepIndex;
          const isActive = idx === stepIndex;
          return (
            <React.Fragment key={step.id}>
              <div className={`step-item ${isDone ? 'done' : isActive ? 'active' : ''}`}>
                <span className="step-num" aria-hidden="true">
                  {step.num}
                </span>
                <span>{step.label}</span>
              </div>
              {idx < STEPS.length - 1 && <div className="step-rule" aria-hidden="true" />}
            </React.Fragment>
          );
        })}
      </div>

      {uploadError && !uploadError.needsGuidedMapping && (
        <div className="inline-notice error" role="alert">
          <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
          <div>
            <strong>Column check failed</strong>
            <div className="prose" style={{ marginTop: 2 }}>
              {formatParserError(uploadError)}
            </div>
            {Array.isArray(uploadError.unrecognisedColumns) &&
              uploadError.unrecognisedColumns.length > 0 && (
                <div style={{ marginTop: 6, color: 'var(--ink)' }}>
                  Unrecognised headers found: {uploadError.unrecognisedColumns.join(', ')}
                </div>
              )}
          </div>
        </div>
      )}

      <div className="ledger-panel">
        <div className="ledger-section">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              marginBottom: 12
            }}
          >
            <div>
              <label
                htmlFor="mapping-template-select"
                style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}
              >
                Marketplace mapping template
              </label>
              <select
                id="mapping-template-select"
                className="ledger-input"
                value={selectedTemplateKeyVersion}
                onChange={(e) => onSelectTemplate && onSelectTemplate(e.target.value)}
              >
                {templates.map((tpl) => (
                  <option
                    key={`${tpl.templateKey}:${tpl.version}`}
                    value={`${tpl.templateKey}:${tpl.version}`}
                  >
                    {tpl.marketplace} — {tpl.displayName} (v{tpl.version})
                  </option>
                ))}
              </select>
            </div>
            <div style={{ fontSize: 12, color: 'var(--slate)' }}>
              Old files stay pinned to the template version they were parsed with. Creating or editing
              templates requires admin access.
            </div>
          </div>

          <div
            className={`upload-box ${dragging ? 'dragging' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
          >
            <div className="prose">
              <div style={{ fontWeight: 600, fontSize: 15, color: 'var(--ink)' }}>
                Select CSV report
              </div>
              <div style={{ color: 'var(--slate)', fontSize: 13, marginTop: 3 }}>
                Drop an Amazon India GST Merchant Tax Report (.csv, max 10 MB) here, or load
                the anonymized sample file to inspect the workflow.
              </div>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onSelectFile(file);
                e.target.value = '';
              }}
            />

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={15} aria-hidden="true" />
                <span>Choose CSV file</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={onCheckSample}
              >
                Load sample report
              </button>
            </div>
          </div>
        </div>

        {uploadError?.needsGuidedMapping && selectedCsvText && (
          <GuidedMappingPanel
            uploadError={uploadError}
            csvText={selectedCsvText}
            activeTemplate={activeTemplate}
            onSaveTemplateAndRecheck={onSaveTemplateAndRecheck}
          />
        )}

        {columnCheck?.ok && (
          <div className="ledger-section">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
                marginBottom: 12
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <CheckCircle2 size={17} color="var(--ok)" aria-hidden="true" />
                <span style={{ fontWeight: 600, color: 'var(--ink)' }}>
                  {columnCheck.meta.reportDisplayName} (v
                  {columnCheck.meta.mappingTemplateVersion || 1})
                </span>
              </div>
              <div className="tabular" style={{ fontSize: 13, color: 'var(--slate)' }}>
                {columnCheck.fileName} — {columnCheck.meta.totalParsedRows} data rows,{' '}
                {columnCheck.meta.skippedBlankRows} blank rows skipped
              </div>
            </div>

            <div className="std-table-wrap">
              <table className="std-table">
                <thead>
                  <tr>
                    <th>Required source columns</th>
                    <th>Mapping status</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>{columnCheck.requiredColumns.join(', ')}</td>
                    <td style={{ color: 'var(--ok)', fontWeight: 600, whiteSpace: 'nowrap' }}>
                      Verified ({columnCheck.requiredColumns.length} of{' '}
                      {columnCheck.requiredColumns.length})
                    </td>
                  </tr>
                  {columnCheck.meta.extraColumns?.length > 0 && (
                    <tr>
                      <td>Extra columns: {columnCheck.meta.extraColumns.join(', ')}</td>
                      <td style={{ color: 'var(--slate)', whiteSpace: 'nowrap' }}>
                        Ignored safely
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {!processedData && (
              <div style={{ marginTop: 14, display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={onProcessCurrent}
                >
                  {busy ? 'Processing…' : 'Process report'}
                </button>
              </div>
            )}
          </div>
        )}

        {summary && (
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
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => onNavigate('review:warnings')}
                >
                  Review warnings
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onNavigate('export')}
                >
                  Open export
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
