import { pathToFileURL } from 'node:url';
import { getEnvConfig, isSupabaseConfigured } from '../config/env.js';
import { createSupabaseFoundationStore } from '../db/supabaseFoundationStore.js';
import { createLogger } from '../middleware/observability.js';
import { runNightlyAuditVerification } from '../services/audit/auditChainService.js';

/**
 * Verifies every tenant's audit_log hash chain and alerts/exits non-zero if any tamper is detected.
 */
export async function runAuditVerificationCli({
  store = null,
  env = getEnvConfig(),
  logger = createLogger({ level: env.logLevel || 'info' }),
  onAlert = null
} = {}) {
  const activeStore = store || (isSupabaseConfigured(env) ? createSupabaseFoundationStore() : null);
  if (!activeStore) {
    const err = new Error(
      'Cannot verify audit log chains: SUPABASE_URL, SUPABASE_ANON_KEY, and SUPABASE_SERVICE_ROLE_KEY must be configured.'
    );
    err.code = 'SUPABASE_NOT_CONFIGURED';
    throw err;
  }

  const summary = await runNightlyAuditVerification(activeStore, { logger, onAlert });
  if (summary.valid) {
    logger.info(
      { verifiedAt: summary.verifiedAt, businessesChecked: summary.businessesChecked },
      'Audit log hash chain verification passed'
    );
  }
  return summary;
}

const isMainModule =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  runAuditVerificationCli()
    .then((summary) => {
      if (!summary.valid) {
        console.error(
          `ALERT: ${summary.brokenChains.length} business audit chain(s) failed verification.`
        );
        process.exit(2);
      }
      process.exit(0);
    })
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
