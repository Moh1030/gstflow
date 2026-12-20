import { pathToFileURL } from 'node:url';
import { getEnvConfig, isSupabaseConfigured } from '../config/env.js';
import { createSupabaseFoundationStore } from '../db/supabaseFoundationStore.js';
import { createLogger } from '../middleware/observability.js';
import { runScheduledRetentionSweep } from '../services/retention/retentionService.js';

/**
 * Runs one retention sweep pass across all businesses with auto_delete_enabled = true.
 * Safe to invoke from cron, GitHub Actions, Kubernetes CronJob, or a worker entrypoint.
 */
export async function runRetentionSweepCli({
  store = null,
  env = getEnvConfig(),
  asOfDate = new Date(),
  logger = createLogger({ level: env.logLevel || 'info' })
} = {}) {
  const activeStore = store || (isSupabaseConfigured(env) ? createSupabaseFoundationStore() : null);
  if (!activeStore) {
    const err = new Error(
      'Cannot run retention sweep: SUPABASE_URL, SUPABASE_ANON_KEY, and SUPABASE_SERVICE_ROLE_KEY must be configured.'
    );
    err.code = 'SUPABASE_NOT_CONFIGURED';
    throw err;
  }

  const summary = await runScheduledRetentionSweep(activeStore, { asOfDate });
  const totals = summary.results.reduce(
    (acc, item) => ({
      uploadsDeleted: acc.uploadsDeleted + (item.uploadsDeleted || 0),
      runsDeleted: acc.runsDeleted + (item.runsDeleted || 0),
      transactionsDeleted: acc.transactionsDeleted + (item.transactionsDeleted || 0),
      exportsDeleted: acc.exportsDeleted + (item.exportsDeleted || 0),
      shareLinksDeleted: acc.shareLinksDeleted + (item.shareLinksDeleted || 0),
      filesDeleted: acc.filesDeleted + (item.filesDeleted || 0)
    }),
    {
      uploadsDeleted: 0,
      runsDeleted: 0,
      transactionsDeleted: 0,
      exportsDeleted: 0,
      shareLinksDeleted: 0,
      filesDeleted: 0
    }
  );

  logger.info(
    {
      ranAt: summary.ranAt,
      businessesChecked: summary.businessesChecked,
      totals
    },
    'Retention sweep completed'
  );

  return { ...summary, totals };
}

const isMainModule =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  runRetentionSweepCli()
    .then(() => {
      process.exit(0);
    })
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
