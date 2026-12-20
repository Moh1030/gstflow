import React, { useState } from 'react';
import { StatusBadge } from '../components/StatusBadge.jsx';

const STATUS_META = {
  authentic: {
    badgeStatus: 'VALID',
    label: 'Authentic',
    heading: 'Signature and checksum verified',
    detail: 'This file was signed with a trusted GSTFlow Ed25519 key and has not been altered since export.'
  },
  modified: {
    badgeStatus: 'ERROR',
    label: 'Modified',
    heading: 'File contents do not match signature',
    detail: 'The recomputed checksum or Ed25519 signature does not match the signed manifest embedded in this file.'
  },
  unknown: {
    badgeStatus: 'WARNING',
    label: 'Unknown',
    heading: 'Signature missing or key unrecognized',
    detail: 'This file has no GSTFlow Ed25519 signature or was signed by a key ID not in this server’s public key ring.'
  }
};

export function VerifyFileView({ embedded = false, theme = 'light', onToggleTheme }) {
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

  const content = (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Verify signed GSTFlow export</h1>
          <p className="page-desc">
            Upload a GSTFlow Excel (.xlsx) workbook or CA Pack (.zip) to recompute its SHA-256 digest and verify the embedded Ed25519 signature.
          </p>
        </div>
        {!embedded && (
          <a className="btn btn-secondary" href="/">
            Open GSTFlow workspace
          </a>
        )}
      </div>

      <section className="ledger-panel">
        <form className="ledger-section" onSubmit={handleVerify}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <label htmlFor="verify-file-input" style={{ fontWeight: 600, fontSize: 13 }}>
              Exported file (.xlsx or .zip)
            </label>
            <input
              id="verify-file-input"
              type="file"
              className="ledger-input"
              style={{ paddingTop: 5, height: 'auto', paddingBottom: 5 }}
              accept=".xlsx,.zip,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/zip"
              onChange={(e) => {
                setSelectedFile(e.target.files?.[0] || null);
                setError(null);
                setResult(null);
              }}
            />
            {selectedFile && (
              <div style={{ fontSize: 13, color: 'var(--muted)' }}>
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
          <div className="ledger-section" role="alert">
            <div className="inline-notice error" style={{ marginBottom: 0 }}>
              <StatusBadge status="ERROR" label="Verification error" />
              <span>{error}</span>
            </div>
          </div>
        )}

        {result && statusMeta && (
          <div className="ledger-section" data-testid="verify-result">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 12,
                paddingBottom: 14,
                borderBottom: '1px solid var(--rule)'
              }}
            >
              <div>
                <h2 className="section-heading">{statusMeta.heading}</h2>
                <p style={{ fontSize: 13, color: 'var(--muted)', margin: '4px 0 0' }}>
                  {statusMeta.detail}
                </p>
              </div>
              <StatusBadge status={statusMeta.badgeStatus} label={statusMeta.label} />
            </div>

            <table className="std-table" style={{ marginTop: 10 }}>
              <tbody>
                <tr>
                  <th style={{ width: '28%' }}>File type</th>
                  <td style={{ fontWeight: 600 }}>{result.fileType || '—'}</td>
                </tr>
                <tr>
                  <th>Signing Key ID</th>
                  <td className="mono tabular">{result.keyId || '—'}</td>
                </tr>
                <tr>
                  <th>Reason</th>
                  <td className="tabular">{result.reason || 'Verified match'}</td>
                </tr>
                {result.metadata?.business && (
                  <tr>
                    <th>Business / Period</th>
                    <td>
                      {result.metadata.business} ({result.metadata.period || '—'})
                    </td>
                  </tr>
                )}
                {result.recomputedDigest && (
                  <tr>
                    <th>Recomputed Content Digest (SHA-256)</th>
                    <td className="mono tabular" style={{ fontSize: 12, color: 'var(--muted)', wordBreak: 'break-all' }}>
                      {result.recomputedDigest}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );

  if (embedded) {
    return <div>{content}</div>;
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--paper)', color: 'var(--ink)' }}>
      <header className="top-bar">
        <div className="breadcrumbs" aria-label="Breadcrumb">
          <span>GSTFlow</span>
          <span className="breadcrumb-sep">/</span>
          <span className="crumb-current">Verify export signature</span>
        </div>
        <div className="topbar-actions">
          <span>Public Ed25519 verification</span>
          {onToggleTheme && (
            <button
              type="button"
              className="topbar-utility-btn"
              onClick={onToggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {theme === 'dark' ? 'Light' : 'Dark'}
            </button>
          )}
        </div>
      </header>

      <div className="disclaimer-banner" role="note">
        Prepared data, not a GST return. File verification runs in memory — uploaded files are never stored.
      </div>

      <main className="main-content" style={{ maxWidth: 860, margin: '0 auto' }}>
        {content}
      </main>
    </div>
  );
}
