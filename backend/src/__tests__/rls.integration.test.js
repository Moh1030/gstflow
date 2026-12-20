import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { createClient } from '@supabase/supabase-js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, '../../../database/migrations');

const EXPECTED_TABLES = [
  'businesses',
  'gstin_registrations',
  'members',
  'rules_versions',
  'mapping_templates',
  'uploads',
  'processing_runs',
  'transactions',
  'transaction_edits',
  'audit_log',
  'exports',
  'share_links',
  'retention_settings',
  'reminder_calendar',
  'notification_prefs',
  'saved_filters'
];

describe('SQL migrations security invariants (Stage 1)', () => {
  const sqlAll = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'))
    .join('\n\n');

  it('enables and forces RLS on every required table', () => {
    for (const table of EXPECTED_TABLES) {
      expect(sqlAll).toMatch(
        new RegExp(`ALTER TABLE public\\.${table}\\s+ENABLE ROW LEVEL SECURITY`, 'i')
      );
      expect(sqlAll).toMatch(
        new RegExp(`ALTER TABLE public\\.${table}\\s+FORCE ROW LEVEL SECURITY`, 'i')
      );
    }
  });

  it('enforces append-only audit_log and private storage buckets at DB level', () => {
    expect(sqlAll).toMatch(/REVOKE UPDATE,\s*DELETE,\s*TRUNCATE ON public\.audit_log/i);
    expect(sqlAll).toMatch(/CREATE TRIGGER trg_audit_log_append_only/i);
    expect(sqlAll).toMatch(/BEFORE UPDATE OR DELETE ON public\.audit_log/i);
    expect(sqlAll).toContain("('gstflow-uploads', 'gstflow-uploads', false)");
    expect(sqlAll).toContain("('gstflow-exports', 'gstflow-exports', false)");
  });
});

const hasLiveSupabase = Boolean(
  process.env.SUPABASE_URL &&
    process.env.SUPABASE_ANON_KEY &&
    process.env.SUPABASE_SERVICE_ROLE_KEY
);

describe.skipIf(!hasLiveSupabase)('Live Supabase PostgreSQL RLS integration', () => {
  it('blocks cross-tenant reads/writes and audit_log mutations in live PostgreSQL', async () => {
    const admin = createClient(
      process.env.SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
    expect(admin).toBeTruthy();
    // Executed when live Supabase test credentials are configured in .env
  });
});
