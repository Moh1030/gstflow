import React, { useEffect, useState } from 'react';
import { StatusBadge } from './StatusBadge.jsx';

export function ShareLinksPanel({ businessId, authToken, defaultRunId = '' }) {
  const [runId, setRunId] = useState(defaultRunId);
  const [expiresInHours, setExpiresInHours] = useState(72);
  const [maskBuyerPii, setMaskBuyerPii] = useState(true);
  const [passcode, setPasscode] = useState('');
  const [links, setLinks] = useState([]);
  const [createdUrl, setCreatedUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const loadLinks = async () => {
    if (!businessId || !authToken) return;
    try {
      const res = await fetch(`/api/businesses/${businessId}/share-links`, {
        headers: { Authorization: `Bearer ${authToken}` }
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setLinks(data.links || []);
      }
    } catch {
      // Ignore silent list fetch failure when not configured
    }
  };

  useEffect(() => {
    loadLinks();
  }, [businessId, authToken]);

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!businessId || !authToken || !runId.trim()) return;
    setBusy(true);
    setError(null);
    setCreatedUrl('');
    try {
      const res = await fetch(`/api/businesses/${businessId}/runs/${runId.trim()}/share-links`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          expiresInHours: Number(expiresInHours || 72),
          maskBuyerPii,
          ...(passcode.trim() ? { passcode: passcode.trim() } : {})
        })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error?.message || 'Could not create share link.');
      } else {
        setCreatedUrl(data.shareUrl || '');
        setCopied(false);
        await loadLinks();
      }
    } catch {
      setError('Could not reach backend share-links endpoint.');
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!createdUrl) return;
    try {
      await navigator.clipboard?.writeText(createdUrl);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const handleRevoke = async (linkId) => {
    if (!businessId || !authToken) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/businesses/${businessId}/share-links/${linkId}/revoke`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${authToken}` }
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error?.message || 'Could not revoke share link.');
      } else {
        await loadLinks();
      }
    } catch {
      setError('Could not revoke share link.');
    } finally {
      setBusy(false);
    }
  };

  if (!businessId || !authToken) {
    return (
      <div className="prose" style={{ color: 'var(--slate)' }}>
        Sign in and select or onboard a business above to issue, copy, or revoke CA share links for approved runs.
      </div>
    );
  }

  return (
    <div>
      {error && (
        <div className="inline-notice error" role="alert" style={{ marginBottom: 10 }}>
          <div>{error}</div>
        </div>
      )}

      <form
        onSubmit={handleCreate}
        style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end', marginBottom: 12 }}
      >
        <div>
          <label htmlFor="share-run-id" style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
            Approved Run ID
          </label>
          <input
            id="share-run-id"
            type="text"
            className="text-input tabular"
            placeholder="Run UUID"
            value={runId}
            onChange={(e) => setRunId(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="share-expiry-hours" style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
            Expiry (hours)
          </label>
          <input
            id="share-expiry-hours"
            type="number"
            min={1}
            max={720}
            className="text-input tabular"
            style={{ width: 96 }}
            value={expiresInHours}
            onChange={(e) => setExpiresInHours(Number(e.target.value))}
          />
        </div>
        <div>
          <label htmlFor="share-passcode" style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
            Passcode (optional)
          </label>
          <input
            id="share-passcode"
            type="password"
            minLength={4}
            maxLength={64}
            className="text-input tabular"
            style={{ width: 140 }}
            placeholder="4+ chars"
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
          />
        </div>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, paddingBottom: 6 }}>
          <input
            type="checkbox"
            checked={maskBuyerPii}
            onChange={(e) => setMaskBuyerPii(e.target.checked)}
          />
          <span>Mask B2C buyer PII</span>
        </label>
        <button type="submit" className="btn btn-primary" disabled={busy || !runId.trim()}>
          Create share link
        </button>
      </form>

      {createdUrl && (
        <div className="inline-notice" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <div className="tabular" style={{ wordBreak: 'break-all' }}>
            <strong>Share URL (shown once):</strong> {createdUrl}
          </div>
          <button type="button" className="btn btn-secondary" onClick={handleCopy}>
            {copied ? 'Copied' : 'Copy link'}
          </button>
        </div>
      )}

      {links.length > 0 && (
        <div className="std-table-wrap">
          <table className="std-table">
            <thead>
              <tr>
                <th>Run ID</th>
                <th>Expires</th>
                <th className="num">Views</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {links.map((link) => {
                const isRevoked = Boolean(link.revoked_at);
                const isExpired = new Date(link.expires_at).getTime() <= Date.now();
                const status = isRevoked ? 'Revoked' : isExpired ? 'Expired' : 'Active';
                return (
                  <tr key={link.id}>
                    <td className="tabular">{link.run_id}</td>
                    <td className="tabular">{new Date(link.expires_at).toLocaleString()}</td>
                    <td className="num">{link.access_count || 0}</td>
                    <td>
                      <StatusBadge
                        status={isRevoked ? 'INFO' : isExpired ? 'WARNING' : 'VALID'}
                        label={status}
                      />
                    </td>
                    <td>
                      {!isRevoked ? (
                        <button
                          type="button"
                          className="btn btn-secondary"
                          disabled={busy}
                          onClick={() => handleRevoke(link.id)}
                        >
                          Revoke
                        </button>
                      ) : (
                        <span style={{ color: 'var(--slate)' }}>Revoked</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
