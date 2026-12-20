export const ALLOWED_RETENTION_DAYS = Object.freeze([30, 90, 180, 365]);
export const DELETE_CONFIRMATION_PHRASE = 'DELETE MY DATA';

export const RETENTION_CAVEATS = Object.freeze([
  'Deleting data or running scheduled retention immediately deletes uploaded CSV files, generated Excel/CA Pack objects in storage, processing runs, transactions, inline edits, saved exports, and active CA share links.',
  'A minimal non-personal audit record (action type, timestamp, and row/file counts—with zero GSTINs, names, emails, or invoice data) is kept in the append-only audit log for compliance traceability.',
  'Automated infrastructure database backups (PostgreSQL point-in-time recovery snapshots managed by the cloud host) cannot be selectively edited row-by-row and naturally expire only at the end of the hosting backup window (typically 7–30 days).'
]);

/**
 * Executes a scheduled retention purge across all businesses with auto_delete_enabled = true.
 */
export async function runScheduledRetentionSweep(store, { asOfDate = new Date() } = {}) {
  const results = [];
  const enabledPolicies = await store.listEnabledRetentionSettings();
  const asOfMs = asOfDate instanceof Date ? asOfDate.getTime() : new Date(asOfDate).getTime();

  for (const policy of enabledPolicies) {
    const cutoffIso = new Date(
      asOfMs - Number(policy.retention_days || 365) * 24 * 60 * 60 * 1000
    ).toISOString();

    const deleted = await store.purgeExpiredBusinessData({
      businessId: policy.business_id,
      cutoffIso,
      retentionDays: policy.retention_days
    });
    results.push({
      businessId: policy.business_id,
      retentionDays: policy.retention_days,
      cutoffIso,
      ...deleted
    });
  }

  return {
    ranAt: new Date(asOfMs).toISOString(),
    businessesChecked: enabledPolicies.length,
    results
  };
}

/**
 * Creates a lightweight non-blocking interval scheduler for retention sweeps.
 */
export function createRetentionScheduler({ store, intervalMs = 6 * 60 * 60 * 1000 } = {}) {
  let timer = null;

  return {
    async runOnce(opts = {}) {
      return runScheduledRetentionSweep(store, opts);
    },
    start() {
      if (timer) return;
      timer = setInterval(() => {
        runScheduledRetentionSweep(store).catch(() => {});
      }, intervalMs);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }
    },
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    }
  };
}
