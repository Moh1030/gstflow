import React, { useEffect, useState } from 'react';
import { formatIndianAmount } from '../utils/formatters.js';
import gstGlossary from '../i18n/gstGlossary.json';
import { ShareLinksPanel } from '../components/ShareLinksPanel.jsx';

export function SettingsView({ subView, onNavigate }) {
  const [rulesData, setRulesData] = useState(null);
  const [rulesError, setRulesError] = useState(null);

  // Stage 1 Business onboarding & health state
  const [supabaseConfigured, setSupabaseConfigured] = useState(null);
  const [legalName, setLegalName] = useState('');
  const [gstinInput, setGstinInput] = useState('');
  const [gstinLabel, setGstinLabel] = useState('');
  const [authToken, setAuthToken] = useState('');
  const [onboardingResult, setOnboardingResult] = useState(null);
  const [onboardingError, setOnboardingError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  // Stage 8 Data retention & self-deletion state
  const [retentionDays, setRetentionDays] = useState(365);
  const [autoDeleteEnabled, setAutoDeleteEnabled] = useState(false);
  const [deleteTypedConfirm, setDeleteTypedConfirm] = useState('');
  const [retentionMessage, setRetentionMessage] = useState(null);
  const [retentionError, setRetentionError] = useState(null);
  const [retentionBusy, setRetentionBusy] = useState(false);

  // Task A7 Active sessions & sign out everywhere
  const [sessions, setSessions] = useState([]);
  const [sessionsMessage, setSessionsMessage] = useState(null);
  const [sessionsError, setSessionsError] = useState(null);
  const [sessionsBusy, setSessionsBusy] = useState(false);

  const loadSessions = async () => {
    if (!authToken.trim()) return;
    setSessionsError(null);
    try {
      const res = await fetch('/api/auth/sessions', {
        headers: { Authorization: `Bearer ${authToken.trim()}` }
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setSessionsError(data.error?.message || 'Could not load active sessions.');
      } else {
        setSessions(data.sessions || []);
      }
    } catch {
      setSessionsError('Could not load active sessions.');
    }
  };

  const handleSignOutEverywhere = async () => {
    if (!authToken.trim()) return;
    setSessionsBusy(true);
    setSessionsError(null);
    setSessionsMessage(null);
    try {
      const res = await fetch('/api/auth/sign-out-everywhere', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken.trim()}`
        },
        body: JSON.stringify({})
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setSessionsError(data.error?.message || 'Could not sign out everywhere.');
      } else {
        setSessions([]);
        setSessionsMessage(`Signed out everywhere (${data.revokedCount || 0} session(s) revoked).`);
      }
    } catch {
      setSessionsError('Could not complete sign out everywhere.');
    } finally {
      setSessionsBusy(false);
    }
  };

  useEffect(() => {
    if (subView === 'business' && authToken.trim()) {
      loadSessions();
    }
  }, [subView, authToken]);

  useEffect(() => {
    if (subView === 'business' && supabaseConfigured === null) {
      fetch('/api/health')
        .then((res) => res.json())
        .then((data) => setSupabaseConfigured(Boolean(data.supabaseConfigured)))
        .catch(() => setSupabaseConfigured(false));
    }
  }, [subView, supabaseConfigured]);

  useEffect(() => {
    if (subView !== 'rules' || rulesData) return;
    fetch('/api/rules')
      .then((res) => res.json())
      .then((data) => {
        if (data.ok) setRulesData(data);
        else setRulesError('Could not load rule configuration from backend.');
      })
      .catch(() => setRulesError('Could not reach backend /api/rules endpoint.'));
  }, [subView, rulesData]);

  const handleOnboardSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setOnboardingError(null);
    setOnboardingResult(null);

    try {
      const res = await fetch('/api/businesses', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authToken.trim() ? { Authorization: `Bearer ${authToken.trim()}` } : {})
        },
        body: JSON.stringify({
          legalName,
          gstins: [
            {
              gstin: gstinInput,
              label: gstinLabel || undefined,
              isPrimary: true
            }
          ]
        })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setOnboardingError(data.error?.message || 'Could not create business.');
      } else {
        setOnboardingResult(data);
      }
    } catch {
      setOnboardingError('Could not reach backend /api/businesses endpoint.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveRetention = async (e) => {
    e.preventDefault();
    const bizId = onboardingResult?.business?.id;
    setRetentionError(null);
    setRetentionMessage(null);
    if (!bizId || !authToken.trim()) {
      setRetentionError('Onboard a business above with a session token to persist retention settings.');
      return;
    }
    setRetentionBusy(true);
    try {
      const res = await fetch(`/api/businesses/${bizId}/retention`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken.trim()}`
        },
        body: JSON.stringify({
          retentionDays: Number(retentionDays),
          autoDeleteEnabled
        })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setRetentionError(data.error?.message || 'Could not update retention policy.');
      } else {
        setRetentionMessage(
          `Saved: ${data.retention.retention_days}-day retention (scheduled purge ${data.retention.auto_delete_enabled ? 'enabled' : 'disabled'}).`
        );
      }
    } catch {
      setRetentionError('Could not reach backend retention endpoint.');
    } finally {
      setRetentionBusy(false);
    }
  };

  const handleDeleteMyData = async () => {
    const bizId = onboardingResult?.business?.id;
    setRetentionError(null);
    setRetentionMessage(null);
    if (deleteTypedConfirm.trim() !== 'DELETE MY DATA') {
      setRetentionError('Type "DELETE MY DATA" exactly to confirm permanent deletion.');
      return;
    }
    if (!bizId || !authToken.trim()) {
      setRetentionError('Onboard a business above with a session token to delete persisted workspace data.');
      return;
    }
    setRetentionBusy(true);
    try {
      const res = await fetch(`/api/businesses/${bizId}/delete-my-data`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken.trim()}`
        },
        body: JSON.stringify({ confirmationText: deleteTypedConfirm.trim() })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setRetentionError(data.error?.message || 'Could not delete business data.');
      } else {
        setDeleteTypedConfirm('');
        setRetentionMessage(
          `Deleted ${data.deleted.uploadsDeleted} upload(s), ${data.deleted.runsDeleted} run(s), ${data.deleted.transactionsDeleted} row(s), ${data.deleted.exportsDeleted} export(s), and ${data.deleted.filesDeleted} storage file(s). A minimal non-personal audit record was kept.`
        );
      }
    } catch {
      setRetentionError('Could not reach backend delete-my-data endpoint.');
    } finally {
      setRetentionBusy(false);
    }
  };

  if (subView === 'business') {
    return (
      <>
        <div className="page-header">
          <div>
            <h1 className="page-title">Business settings</h1>
            <p className="page-desc">
              Register your business name, GSTIN registrations, and team roles.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => onNavigate('upload')}
          >
            Upload report
          </button>
        </div>

        {supabaseConfigured === false && (
          <div className="inline-notice warning">
            <div className="prose">
              Supabase environment variables (SUPABASE_URL, SUPABASE_ANON_KEY) are not set in
              this workspace yet. Add them to your .env file and apply the SQL migrations in
              database/migrations/ to enable live persistence.
            </div>
          </div>
        )}

        {onboardingError && (
          <div className="inline-notice error" role="alert">
            <div className="prose">{onboardingError}</div>
          </div>
        )}

        <div className="ledger-panel">
          <form className="ledger-section" onSubmit={handleOnboardSubmit}>
            <h2 style={{ margin: '0 0 12px', fontSize: 16, fontWeight: 600 }}>
              Business onboarding
            </h2>

            <div
              style={{
                display: 'grid',
                gap: 12,
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))'
              }}
            >
              <div>
                <label
                  htmlFor="biz-legal-name"
                  style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}
                >
                  Legal name
                </label>
                <input
                  id="biz-legal-name"
                  type="text"
                  className="text-input"
                  style={{ width: '100%' }}
                  placeholder="Sample Traders Pvt Ltd"
                  value={legalName}
                  onChange={(e) => setLegalName(e.target.value)}
                  required
                />
              </div>

              <div>
                <label
                  htmlFor="biz-gstin"
                  style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}
                >
                  Primary GSTIN (15 characters)
                </label>
                <input
                  id="biz-gstin"
                  type="text"
                  className="text-input tabular"
                  style={{ width: '100%' }}
                  placeholder="19ABCDE1234F1ZX"
                  maxLength={15}
                  value={gstinInput}
                  onChange={(e) => setGstinInput(e.target.value.toUpperCase())}
                  required
                />
              </div>

              <div>
                <label
                  htmlFor="biz-gstin-label"
                  style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}
                >
                  Registration label
                </label>
                <input
                  id="biz-gstin-label"
                  type="text"
                  className="text-input"
                  style={{ width: '100%' }}
                  placeholder="West Bengal Principal"
                  value={gstinLabel}
                  onChange={(e) => setGstinLabel(e.target.value)}
                />
              </div>

              <div>
                <label
                  htmlFor="biz-jwt"
                  style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}
                >
                  Supabase session token
                </label>
                <input
                  id="biz-jwt"
                  type="password"
                  className="text-input"
                  style={{ width: '100%' }}
                  placeholder="Bearer JWT from Supabase Auth"
                  value={authToken}
                  onChange={(e) => setAuthToken(e.target.value)}
                />
              </div>
            </div>

            <div style={{ marginTop: 14 }}>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Saving…' : 'Save business'}
              </button>
            </div>
          </form>

          {onboardingResult && (
            <div className="ledger-section">
              <div style={{ fontWeight: 600, color: 'var(--ok)', marginBottom: 6 }}>
                Business created: {onboardingResult.business.legal_name}
              </div>
              <div className="tabular" style={{ fontSize: 13, color: 'var(--slate)' }}>
                Primary state code: {onboardingResult.business.primary_state_code} —
                GSTINs registered: {onboardingResult.gstins.length}
              </div>
            </div>
          )}

          <div className="ledger-section">
            <h2 style={{ margin: '0 0 8px', fontSize: 16, fontWeight: 600 }}>
              Role permissions
            </h2>
            <div className="std-table-wrap">
              <table className="std-table">
                <thead>
                  <tr>
                    <th>Role</th>
                    <th>View &amp; audit</th>
                    <th>Upload &amp; edit</th>
                    <th>Approve, invite &amp; delete</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td style={{ fontWeight: 600 }}>owner</td>
                    <td>Yes</td>
                    <td>Yes</td>
                    <td>Yes</td>
                  </tr>
                  <tr>
                    <td style={{ fontWeight: 600 }}>staff</td>
                    <td>Yes</td>
                    <td>Yes</td>
                    <td>No</td>
                  </tr>
                  <tr>
                    <td style={{ fontWeight: 600 }}>ca_readonly</td>
                    <td>Yes (approved exports only)</td>
                    <td>No</td>
                    <td>No</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div className="ledger-section">
            <h2 style={{ margin: '0 0 8px', fontSize: 16, fontWeight: 600 }}>
              CA access and share links
            </h2>
            <p className="prose" style={{ color: 'var(--slate)', margin: '0 0 10px' }}>
              Invite your Chartered Accountant via email with the <strong>ca_readonly</strong> role
              to allow direct read-only inspection of Review, History, and approved Excel / CA pack
              exports. Alternatively, business owners can issue time-limited single-run share links
              (SHA-256 hashed tokens, revocable anytime, B2C buyer personal details masked).
            </p>
            <ShareLinksPanel
              businessId={onboardingResult?.business?.id || ''}
              authToken={authToken.trim()}
            />
          </div>

          <div className="ledger-section">
            <h2 style={{ margin: '0 0 10px', fontSize: 16, fontWeight: 600 }}>
              Data retention and permanent deletion
            </h2>

            {retentionError && (
              <div className="inline-notice error" role="alert" style={{ marginBottom: 10 }}>
                <div>{retentionError}</div>
              </div>
            )}
            {retentionMessage && (
              <div className="inline-notice" role="status" style={{ marginBottom: 10 }}>
                <div>{retentionMessage}</div>
              </div>
            )}

            <form
              onSubmit={handleSaveRetention}
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'flex-end',
                gap: 12,
                marginBottom: 14
              }}
            >
              <div>
                <label
                  htmlFor="retention-days-select"
                  style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}
                >
                  Retain uploaded files &amp; rows for
                </label>
                <select
                  id="retention-days-select"
                  className="ledger-input"
                  value={retentionDays}
                  onChange={(e) => setRetentionDays(Number(e.target.value))}
                >
                  <option value={30}>30 days</option>
                  <option value={90}>90 days</option>
                  <option value={180}>180 days</option>
                  <option value={365}>365 days</option>
                </select>
              </div>

              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 13,
                  paddingBottom: 6
                }}
              >
                <input
                  type="checkbox"
                  checked={autoDeleteEnabled}
                  onChange={(e) => setAutoDeleteEnabled(e.target.checked)}
                />
                <span>Enable scheduled automatic deletion</span>
              </label>

              <button type="submit" className="btn btn-secondary" disabled={retentionBusy}>
                Save retention policy
              </button>
            </form>

            <div className="inline-notice warning" style={{ marginBottom: 14 }}>
              <div className="prose">
                <strong>Retention &amp; backup caveats:</strong>
                <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                  <li>
                    Uploaded CSV files, generated Excel/CA Pack objects in private storage, runs,
                    transaction rows, saved exports, and share links are deleted immediately when
                    retention sweeps run or on Delete my data.
                  </li>
                  <li>
                    One minimal non-personal audit record (timestamp and deleted counts only—zero
                    GSTINs, names, emails, or invoice details) remains in the append-only audit log.
                  </li>
                  <li>
                    Encrypted database infrastructure backups (point-in-time recovery snapshots)
                    cannot be selectively scrubbed per row and age out automatically at the end of
                    the hosting backup window (typically 7–30 days).
                  </li>
                </ul>
              </div>
            </div>

            <div
              style={{
                borderTop: '1px solid var(--rule)',
                paddingTop: 12,
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'flex-end',
                gap: 12
              }}
            >
              <div style={{ minWidth: 260, flex: '1 1 260px' }}>
                <label
                  htmlFor="delete-confirm-input"
                  style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}
                >
                  Type <strong>DELETE MY DATA</strong> to permanently erase uploaded files and rows
                </label>
                <input
                  id="delete-confirm-input"
                  type="text"
                  className="text-input"
                  style={{ width: '100%' }}
                  placeholder="DELETE MY DATA"
                  value={deleteTypedConfirm}
                  onChange={(e) => setDeleteTypedConfirm(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ color: 'var(--error)', borderColor: 'var(--error)' }}
                disabled={retentionBusy || deleteTypedConfirm.trim() !== 'DELETE MY DATA'}
                onClick={handleDeleteMyData}
              >
                Delete my data
              </button>
            </div>
          </div>

          <div className="ledger-section">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
              <div>
                <h2 style={{ margin: '0 0 4px', fontSize: 16, fontWeight: 600 }}>
                  Active sessions &amp; MFA security
                </h2>
                <p className="prose" style={{ color: 'var(--slate)', margin: 0 }}>
                  Owners and CA accounts require TOTP MFA (AAL2) and recent re-authentication before approving runs, issuing share links, changing roles, or deleting business data.
                </p>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={sessionsBusy || !authToken.trim()}
                  onClick={loadSessions}
                >
                  Refresh sessions
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ color: 'var(--error)', borderColor: 'var(--error)' }}
                  disabled={sessionsBusy || !authToken.trim()}
                  onClick={handleSignOutEverywhere}
                >
                  Sign out everywhere
                </button>
              </div>
            </div>

            {sessionsError && (
              <div className="inline-notice error" role="alert" style={{ marginBottom: 8 }}>
                {sessionsError}
              </div>
            )}
            {sessionsMessage && (
              <div className="inline-notice" style={{ marginBottom: 8 }}>
                {sessionsMessage}
              </div>
            )}

            {sessions.length > 0 ? (
              <div className="std-table-wrap">
                <table className="std-table">
                  <thead>
                    <tr>
                      <th>Session ID</th>
                      <th>MFA level</th>
                      <th>Last active</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sessions.map((s) => (
                      <tr key={s.id}>
                        <td className="tabular">{String(s.id).slice(0, 12)}…</td>
                        <td className="tabular">{s.aal || 'aal1'}</td>
                        <td className="tabular">{s.last_seen_at}</td>
                        <td>{s.is_current ? 'Current session' : 'Active'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="prose" style={{ color: 'var(--slate)' }}>
                {authToken.trim()
                  ? 'No active tracked sessions loaded yet.'
                  : 'Paste a session token above to inspect active sessions or sign out everywhere.'}
              </div>
            )}
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Rules and CA checklist</h1>
          <p className="page-desc">
            Read-only versioned GST slabs, thresholds, and items queued for CA sign-off.
          </p>
        </div>
      </div>

      {rulesError && (
        <div className="inline-notice error" role="alert">
          {rulesError}
        </div>
      )}

      {rulesData && (
        <div className="ledger-panel">
          <div className="ledger-section">
            <h2 style={{ margin: '0 0 10px', fontSize: 16, fontWeight: 600 }}>
              Versioned GST rule configurations
            </h2>
            <div className="std-table-wrap">
              <table className="std-table">
                <thead>
                  <tr>
                    <th>Rule ID</th>
                    <th>Valid from</th>
                    <th>Valid to</th>
                    <th>Allowed slabs</th>
                    <th className="num">B2CL threshold</th>
                    <th className="num">Tax tolerance</th>
                  </tr>
                </thead>
                <tbody>
                  {rulesData.taxRules.map((rule) => (
                    <tr key={rule.id}>
                      <td style={{ fontWeight: 600 }}>{rule.id}</td>
                      <td className="tabular">{rule.valid_from}</td>
                      <td className="tabular">{rule.valid_to || 'Open-ended'}</td>
                      <td className="tabular">{rule.allowedRates.join('%, ')}%</td>
                      <td className="num">{formatIndianAmount(rule.b2clThresholdInr)}</td>
                      <td className="num">
                        {formatIndianAmount(rule.taxComparisonToleranceInr)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="ledger-section prose">
            <strong>HSN rate lookup table:</strong> {rulesData.hsnRateTable.length}{' '}
            configured entries (kept empty until CA-verified tariff entries are supplied).
          </div>

          <div className="ledger-section">
            <h2 style={{ margin: '0 0 10px', fontSize: 16, fontWeight: 600 }}>
              CA review checklist ({rulesData.caChecklist.length} items)
            </h2>
            <div className="std-table-wrap">
              <table className="std-table">
                <thead>
                  <tr>
                    <th>Rule</th>
                    <th>Where in code</th>
                    <th>Current behaviour</th>
                    <th>Question for CA</th>
                  </tr>
                </thead>
                <tbody>
                  {rulesData.caChecklist.map((item) => (
                    <tr key={item.index}>
                      <td style={{ fontWeight: 600 }}>{item.title}</td>
                      <td className="tabular" style={{ fontSize: 12, color: 'var(--slate)' }}>
                        {item.codeLocation}
                      </td>
                      <td>{item.currentBehaviour}</td>
                      <td>{item.questionForCa}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="ledger-section">
            <h2 style={{ margin: '0 0 8px', fontSize: 16, fontWeight: 600 }}>
              Bilingual GST glossary (review before translating tax terms)
            </h2>
            <p className="prose" style={{ color: 'var(--slate)', marginBottom: 10 }}>
              {gstGlossary.policy}
            </p>
            <div className="std-table-wrap">
              <table className="std-table">
                <thead>
                  <tr>
                    <th>Term key</th>
                    <th>English label</th>
                    <th>Hindi status</th>
                    <th>Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {gstGlossary.terms.map((term) => (
                    <tr key={term.key}>
                      <td className="tabular" style={{ fontWeight: 600 }}>{term.key}</td>
                      <td>{term.en}</td>
                      <td>
                        {term.reviewed && term.hiReviewed
                          ? term.hiReviewed
                          : `${term.en} (Pending CA review)`}
                      </td>
                      <td style={{ color: 'var(--slate)', fontSize: 12 }}>{term.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
