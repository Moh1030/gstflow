import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, FileCheck2, ShieldQuestion, XCircle } from 'lucide-react';

const STATUS_META = {
  authentic: {
    pillClass: 'recon-status-pill ok',
    label: 'Authentic',
    heading: 'Signature and checksum verified',
    detail: 'This file was signed with a trusted GSTFlow Ed25519 key and has not been altered since export.',
    Icon: CheckCircle2
  },
  modified: {
    pillClass: 'recon-status-pill error',
    label: 'Modified',
    heading: 'File contents do not match signature',
    detail: 'The recomputed checksum or Ed25519 signature does not match the signed manifest embedded in this file.',
    Icon: XCircle
  },
  unknown: {
    pillClass: 'recon-status-pill',
    label: 'Unknown',
    heading: 'Signature missing or key unrecognized',
    detail: 'This file has no GSTFlow Ed25519 signature or was signed by a key ID not in this server’s public key ring.',
    Icon: ShieldQuestion
  }
};

export function VerifyFileView() {
  const [selectedFile, setSelectedFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);

  const handleVerify = async (e) => {
    e.preventDefault();
    if (!selectedFile) {
      setError('Select an exported .xlsx workbook or .zip CA Pack first.');
      return;
    }

    setBusy(true);
    setError(null);
    setResult(null);

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);

      const res = await fetch('/api/verify-file', {
        method: 'POST',
        body: formData
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error?.message || 'Verification failed.');
      }
      setResult(json);
    } catch (err) {
      setError(err?.message || 'Could not reach /api/verify-file.');
    } finally {
      setBusy(false);
    }
  };

  const statusMeta = result ? STATUS_META[result.status] || STATUS_META.unknown : null;
  const StatusIcon = statusMeta?.Icon || FileCheck2;

  return (
    <div style={{ minHeight: '100vh', background: 'var(--paper)', color: 'var(--ink)' }}>
      <header className="top-bar">
        <div className="breadcrumbs" aria-label="Breadcrumb">
          <span>GSTFlow</span>
          <span className="breadcrumb-sep">/</span>
          <span className="crumb-current">Verify export signature</span>
        </div>
        <div style={{ fontSize: 13, color: 'var(--slate)' }}>Public Ed25519 verification</div>
      </header>

      <div className="disclaimer-banner" role="note">
        Prepared data, not a GST return. File verification runs in memory — uploaded files are never stored.
      </div>

      <main className="main-content" style={{ maxWidth: 820, margin: '0 auto' }}>
        <div className="page-header">
          <div>
            <h1 className="page-title">Verify signed GSTFlow export</h1>
            <p className="page-desc">
              Upload a GSTFlow Excel (.xlsx) workbook or CA Pack (.zip) to recompute its SHA-256 digest and verify the embedded Ed25519 signature.
            </p>
          </div>
          <a className="btn btn-secondary" href="/">
            Open GSTFlow workspace
          </a>
        </div>

        <form className="ledger-section" onSubmit={handleVerify}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <label htmlFor="verify-file-input" style={{ fontWeight: 600, fontSize: 13 }}>
              Exported file (.xlsx or .zip)
            </label>
            <input
              id="verify-file-input"
              type="file"
              accept=".xlsx,.zip,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/zip"
              onChange={(e) => {
                setSelectedFile(e.target.files?.[0] || null);
                setError(null);
                setResult(null);
              }}
            />
            {selectedFile && (
              <div style={{ fontSize: 13, color: 'var(--slate)' }}>
                Selected: <strong>{selectedFile.name}</strong> ({selectedFile.size} bytes)
              </div>
            )}
            <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
              <button type="submit" className="btn btn-primary" disabled={busy || !selectedFile}>
                {busy ? 'Verifying…' : 'Verify signature'}
              </button>
            </div>
          </div>
        </form>

        {error && (
          <div className="ledger-section" role="alert" style={{ borderColor: 'var(--error)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--error)', fontWeight: 600 }}>
              <AlertTriangle size={16} aria-hidden="true" />
              <span>{error}</span>
            </div>
          </div>
        )}

        {result && statusMeta && (
          <div className="ledger-section" data-testid="verify-result">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
              <div>
                <h2 style={{ fontSize: 16, fontWeight: 600, margin: 0 }}>{statusMeta.heading}</h2>
                <p style={{ fontSize: 13, color: 'var(--slate)', margin: '6px 0 0' }}>{statusMeta.detail}</p>
              </div>
              <span className={statusMeta.pillClass}>
                <StatusIcon size={15} aria-hidden="true" />
                <span>{statusMeta.label}</span>
              </span>
            </div>

            <div className="summary-band" style={{ marginTop: 16 }}>
              <div>
                <div className="summary-label">File type</div>
                <div style={{ fontSize: 14, fontWeight: 600 }}>{result.fileType || '—'}</div>
              </div>
              <div>
                <div className="summary-label">Signing Key ID</div>
                <div className="tabular" style={{ fontSize: 14 }}>{result.keyId || '—'}</div>
              </div>
              <div>
                <div className="summary-label">Reason</div>
                <div className="tabular" style={{ fontSize: 14 }}>{result.reason || 'Verified match'}</div>
              </div>
              {result.metadata?.business && (
                <div>
                  <div className="summary-label">Business / Period</div>
                  <div style={{ fontSize: 14 }}>
                    {result.metadata.business} ({result.metadata.period || '—'})
                  </div>
                </div>
              )}
              {result.recomputedDigest && (
                <div style={{ gridColumn: '1 / -1' }}>
                  <div className="summary-label">Recomputed Content Digest (SHA-256)</div>
                  <div className="tabular" style={{ fontSize: 12, color: 'var(--slate)', wordBreak: 'break-all' }}>
                    {result.recomputedDigest}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
