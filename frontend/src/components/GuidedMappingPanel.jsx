import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { formatIndianAmount } from '../utils/formatters.js';

const FIELD_DEFS = [
  { key: 'sellerGstin', label: 'Seller GSTIN', type: 'gstin', required: true, group: 'fieldMap' },
  { key: 'invoiceNumber', label: 'Invoice number', type: 'string', required: true, group: 'fieldMap' },
  { key: 'invoiceDate', label: 'Invoice date', type: 'date', required: true, group: 'fieldMap' },
  { key: 'transactionType', label: 'Transaction type', type: 'string', required: true, group: 'fieldMap' },
  { key: 'hsnCode', label: 'HSN / SAC code', type: 'string', required: true, group: 'fieldMap' },
  { key: 'shipFromStateCode', label: 'Ship from state', type: 'state', required: true, group: 'fieldMap' },
  { key: 'placeOfSupplyCode', label: 'Ship to state (place of supply)', type: 'state', required: true, group: 'fieldMap' },
  { key: 'taxableValue', label: 'Taxable value', type: 'number', required: true, group: 'fieldMap', defaultValue: null },
  { key: 'buyerGstin', label: 'Buyer GSTIN', type: 'gstin', required: false, group: 'fieldMap' },
  { key: 'buyerName', label: 'Buyer name', type: 'string', required: false, group: 'fieldMap' },
  { key: 'sku', label: 'SKU', type: 'string', required: false, group: 'fieldMap' },
  { key: 'gstRateSingle', label: 'Combined GST rate (%)', type: 'number', required: false, group: 'gstRate' },
  { key: 'cgstRate', label: 'CGST rate (%)', type: 'number', required: false, group: 'gstRate' },
  { key: 'sgstRate', label: 'SGST rate (%)', type: 'number', required: false, group: 'gstRate' },
  { key: 'igstRate', label: 'IGST rate (%)', type: 'number', required: false, group: 'gstRate' },
  { key: 'igst', label: 'IGST tax amount', type: 'number', required: true, group: 'reportedTaxMap' },
  { key: 'cgst', label: 'CGST tax amount', type: 'number', required: true, group: 'reportedTaxMap' },
  { key: 'sgst', label: 'SGST tax amount', type: 'number', required: true, group: 'reportedTaxMap' },
  { key: 'total', label: 'Total tax amount', type: 'number', required: true, group: 'reportedTaxMap' },
  { key: 'creditNoteNumberColumn', label: 'Credit note number', type: 'string', required: false, group: 'creditNote' },
  { key: 'creditNoteDateColumn', label: 'Credit note date', type: 'date', required: false, group: 'creditNote' }
];

function buildInitialSelections(headers, baseTemplate) {
  const headerSet = new Set(headers);
  const initial = {};

  for (const def of FIELD_DEFS) {
    let candidate = '';
    if (def.group === 'fieldMap') {
      candidate = baseTemplate?.fieldMap?.[def.key]?.source || '';
    } else if (def.group === 'reportedTaxMap') {
      candidate = baseTemplate?.reportedTaxMap?.[def.key] || '';
    } else if (def.group === 'creditNote') {
      candidate = baseTemplate?.creditNoteConfig?.[def.key] || '';
    } else if (def.group === 'gstRate') {
      const rateCols = baseTemplate?.gstRateColumns || [];
      if (def.key === 'cgstRate' && rateCols.includes('Cgst Rate')) candidate = 'Cgst Rate';
      if (def.key === 'sgstRate' && rateCols.includes('Sgst Rate')) candidate = 'Sgst Rate';
      if (def.key === 'igstRate' && rateCols.includes('Igst Rate')) candidate = 'Igst Rate';
      if (def.key === 'gstRateSingle' && rateCols.length === 1) candidate = rateCols[0];
    }
    // Never auto-guess: keep only exact header matches from the selected template; unknown headers stay blank.
    initial[def.key] = candidate && headerSet.has(candidate) ? candidate : '';
  }

  return initial;
}

export function GuidedMappingPanel({
  uploadError,
  csvText,
  activeTemplate,
  onSaveTemplateAndRecheck
}) {
  const headers = uploadError?.headers || [];
  const sampleRows = uploadError?.sampleRows || [];
  const unrecognised = uploadError?.unrecognisedColumns || [];

  const [selections, setSelections] = useState(() =>
    buildInitialSelections(headers, activeTemplate)
  );
  const [displayName, setDisplayName] = useState(
    `${activeTemplate?.displayName || 'Amazon India MTR'} (custom mapping)`
  );
  const [marketplace, setMarketplace] = useState(activeTemplate?.marketplace || 'AMAZON_IN');
  const [previewResult, setPreviewResult] = useState(null);
  const [previewError, setPreviewError] = useState(null);
  const [busyPreview, setBusyPreview] = useState(false);

  const mappedHeadersSet = useMemo(
    () => new Set(Object.values(selections).filter(Boolean)),
    [selections]
  );

  const ignoredColumns = useMemo(
    () => headers.filter((h) => !mappedHeadersSet.has(h)),
    [headers, mappedHeadersSet]
  );

  const buildTemplatePayload = () => {
    const fieldMap = {};
    const gstRateColumns = [];
    const reportedTaxMap = {};
    let creditNoteNumberColumn = '';
    let creditNoteDateColumn = '';

    for (const def of FIELD_DEFS) {
      const chosen = selections[def.key];
      if (!chosen) continue;

      if (def.group === 'fieldMap') {
        fieldMap[def.key] = {
          source: chosen,
          type: def.type,
          ...(def.defaultValue !== undefined ? { defaultValue: def.defaultValue } : {})
        };
      } else if (def.group === 'gstRate') {
        gstRateColumns.push(chosen);
      } else if (def.group === 'reportedTaxMap') {
        reportedTaxMap[def.key] = chosen;
      } else if (def.key === 'creditNoteNumberColumn') {
        creditNoteNumberColumn = chosen;
      } else if (def.key === 'creditNoteDateColumn') {
        creditNoteDateColumn = chosen;
      }
    }

    if (fieldMap.transactionType) {
      fieldMap.rawTransactionType = {
        source: fieldMap.transactionType.source,
        type: 'string'
      };
    }

    const templateKey = (activeTemplate?.templateKey || 'CUSTOM_MTR')
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, '_');

    return {
      marketplace,
      templateKey,
      displayName: displayName.trim() || `${templateKey} custom mapping`,
      fieldMap,
      gstRateColumns,
      reportedTaxMap,
      creditNoteConfig: creditNoteNumberColumn
        ? {
            creditNoteNumberColumn,
            creditNoteDateColumn,
            originalInvoiceColumn: fieldMap.invoiceNumber?.source || ''
          }
        : null,
      ignoredColumns
    };
  };

  const handlePreview = async () => {
    setBusyPreview(true);
    setPreviewError(null);
    try {
      const templateConfig = buildTemplatePayload();
      const res = await fetch('/api/templates/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csvText, templateConfig })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setPreviewResult(null);
        setPreviewError(data.error?.message || 'Incomplete mapping configuration.');
      } else {
        setPreviewResult(data);
      }
    } catch {
      setPreviewError('Could not preview template mapping against backend API.');
    } finally {
      setBusyPreview(false);
    }
  };

  return (
    <div className="ledger-section">
      <div className="inline-notice warning" style={{ marginBottom: 14 }}>
        <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
        <div className="prose">
          <strong>Guided column mapping required</strong>
          <div style={{ marginTop: 2 }}>
            Unknown or missing columns were detected ({unrecognised.join(', ') || 'missing required columns'}).
            GSTFlow never auto-guesses columns. Assign each required field below, preview the parsed
            rows, and save a new template version (admin role required).
          </div>
        </div>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: 12,
          marginBottom: 14
        }}
      >
        <div>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
            New template version name
          </label>
          <input
            type="text"
            className="ledger-input"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </div>
        <div>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
            Marketplace
          </label>
          <input
            type="text"
            className="ledger-input"
            value={marketplace}
            onChange={(e) => setMarketplace(e.target.value)}
          />
        </div>
      </div>

      <div className="std-table-wrap" style={{ marginBottom: 14 }}>
        <table className="std-table">
          <thead>
            <tr>
              <th>GSTFlow field</th>
              <th>Requirement</th>
              <th>CSV source column</th>
              <th>First sample value</th>
            </tr>
          </thead>
          <tbody>
            {FIELD_DEFS.map((def) => {
              const selectedCol = selections[def.key] || '';
              const sampleVal = selectedCol && sampleRows[0] ? sampleRows[0][selectedCol] : '—';
              return (
                <tr key={def.key}>
                  <td style={{ fontWeight: 600 }}>{def.label}</td>
                  <td style={{ color: def.required ? 'var(--error)' : 'var(--slate)' }}>
                    {def.required ? 'Required' : 'Optional'}
                  </td>
                  <td>
                    <select
                      aria-label={def.label}
                      className="ledger-input"
                      value={selectedCol}
                      onChange={(e) => {
                        setSelections((prev) => ({ ...prev, [def.key]: e.target.value }));
                        setPreviewResult(null);
                      }}
                    >
                      <option value="">Select CSV column…</option>
                      {headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="tabular" style={{ color: 'var(--slate)' }}>
                    {sampleVal || '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {ignoredColumns.length > 0 && (
        <div style={{ fontSize: 12, color: 'var(--slate)', marginBottom: 12 }}>
          Unmapped columns explicitly acknowledged as ignored in this new template version:{' '}
          <strong>{ignoredColumns.join(', ')}</strong>
        </div>
      )}

      {previewError && (
        <div className="inline-notice error" role="alert" style={{ marginBottom: 12 }}>
          <div>{previewError}</div>
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busyPreview || !csvText}
          onClick={handlePreview}
        >
          {busyPreview ? 'Generating preview…' : 'Preview mapped rows'}
        </button>
        {previewResult?.ok && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onSaveTemplateAndRecheck(previewResult.templateConfig)}
          >
            Save new template version & apply
          </button>
        )}
      </div>

      {previewResult?.ok && (
        <div style={{ marginTop: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
            <CheckCircle2 size={16} color="var(--ok)" aria-hidden="true" />
            <span style={{ fontWeight: 600, fontSize: 13 }}>
              Mapped preview (first {previewResult.previewTransactions.length} rows)
            </span>
          </div>
          <div className="std-table-wrap">
            <table className="std-table">
              <thead>
                <tr>
                  <th>Invoice #</th>
                  <th>Date</th>
                  <th>Type</th>
                  <th>HSN</th>
                  <th>From / To</th>
                  <th className="num">Taxable</th>
                  <th className="num">Rate</th>
                  <th className="num">Reported tax</th>
                </tr>
              </thead>
              <tbody>
                {previewResult.previewTransactions.map((tx) => (
                  <tr key={tx.rowIndex}>
                    <td className="tabular">{tx.invoiceNumber || '—'}</td>
                    <td className="tabular">{tx.invoiceDate || '—'}</td>
                    <td>{tx.transactionType}</td>
                    <td className="tabular">{tx.hsnCode || '—'}</td>
                    <td className="tabular">
                      {tx.shipFromStateCode || '—'} / {tx.placeOfSupplyCode || '—'}
                    </td>
                    <td className="num">{formatIndianAmount(tx.taxableValue)}</td>
                    <td className="num">{tx.gstRate ?? '—'}%</td>
                    <td className="num">{formatIndianAmount(tx.reportedTax?.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
