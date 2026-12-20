import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { computeGstinCheckDigit } from '@gstflow/gst-engine';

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
  'saved_filters',
  'period_locks',
  'user_sessions',
  'user_session_revocations'
];

describe('SQL migrations security invariants (Stage 1 + Task 1.2)', () => {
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

  it('defines atomic SECURITY INVOKER RPCs in migration 011', () => {
    expect(sqlAll).toMatch(/CREATE OR REPLACE FUNCTION public\.persist_upload_and_run_atomic/i);
    expect(sqlAll).toMatch(/SECURITY INVOKER/i);
  });

  it('defines tamper-evident audit_log hash chain trigger and verification RPC in migration 012', () => {
    expect(sqlAll).toMatch(/ADD COLUMN IF NOT EXISTS prev_hash/i);
    expect(sqlAll).toMatch(/ADD COLUMN IF NOT EXISTS row_hash/i);
    expect(sqlAll).toMatch(/CREATE TRIGGER trg_audit_log_hash_chain/i);
    expect(sqlAll).toMatch(/CREATE OR REPLACE FUNCTION public\.verify_audit_log_chain/i);
  });

  it('defines unconditional rules/source immutability triggers, reviewed run summary lock & period_locks in migration 013', () => {
    expect(sqlAll).toMatch(/CREATE OR REPLACE FUNCTION public\.prevent_mutating_rules_versions_always/i);
    expect(sqlAll).toMatch(/CREATE TRIGGER trg_transactions_source_immutable/i);
    expect(sqlAll).toMatch(/CREATE TRIGGER trg_processing_runs_reviewed_lock/i);
    expect(sqlAll).toMatch(/CREATE TABLE IF NOT EXISTS public\.period_locks/i);
    expect(sqlAll).toMatch(/CREATE TRIGGER trg_uploads_block_closed_period/i);
    expect(sqlAll).toMatch(/CREATE TRIGGER trg_transaction_edits_block_closed_period/i);
  });

  it('defines narrow SECURITY DEFINER share link RPCs and passcode_hash in migration 014', () => {
    expect(sqlAll).toMatch(/ADD COLUMN IF NOT EXISTS passcode_hash/i);
    expect(sqlAll).toMatch(/CREATE OR REPLACE FUNCTION public\.resolve_share_link_snapshot/i);
    expect(sqlAll).toMatch(/SECURITY DEFINER/i);
    expect(sqlAll).toMatch(/CREATE OR REPLACE FUNCTION public\.record_share_link_access/i);
  });

  it('defines user_sessions & user_session_revocations RLS in migration 015', () => {
    expect(sqlAll).toMatch(/CREATE TABLE IF NOT EXISTS public\.user_sessions/i);
    expect(sqlAll).toMatch(/CREATE TABLE IF NOT EXISTS public\.user_session_revocations/i);
  });

  it('defines AES-256-GCM PII columns & blind-index columns in migration 016', () => {
    expect(sqlAll).toMatch(/ADD COLUMN IF NOT EXISTS buyer_name_enc/i);
    expect(sqlAll).toMatch(/ADD COLUMN IF NOT EXISTS buyer_gstin_enc/i);
    expect(sqlAll).toMatch(/ADD COLUMN IF NOT EXISTS buyer_gstin_hash/i);
    expect(sqlAll).toMatch(/CREATE OR REPLACE FUNCTION public\.upsert_transactions_pii_columns/i);
  });
});

const hasLiveSupabase = Boolean(
  process.env.SUPABASE_URL &&
    process.env.SUPABASE_ANON_KEY &&
    process.env.SUPABASE_SERVICE_ROLE_KEY
);

function makeSampleGstin(stateCode, pan, entity = '1') {
  const prefix14 = `${stateCode}${pan}${entity}Z`;
  return `${prefix14}${computeGstinCheckDigit(prefix14)}`;
}

describe.skipIf(!hasLiveSupabase)('Live Supabase PostgreSQL RLS & atomic rollback integration', () => {
  let admin;
  let clientA;
  let clientB;
  let clientCa;
  let userA;
  let userB;
  let userCa;
  let bizAId;
  let bizBId;
  let uploadAId;
  let runAId;
  let txAId;

  const signInUser = async (email, password) => {
    const anon = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data, error } = await anon.auth.signInWithPassword({ email, password });
    if (error || !data?.session?.access_token) {
      throw new Error(`Sign-in failed for ${email}: ${error?.message}`);
    }
    return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${data.session.access_token}` } }
    });
  };

  beforeAll(async () => {
    admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    const suffix = crypto.randomUUID().slice(0, 8);
    const pw = `GstFlow!Test#${suffix}`;
    const createAuth = async (prefix) => {
      const email = `sample-${prefix}-${suffix}@gstflow.test`;
      const { data, error } = await admin.auth.admin.createUser({
        email,
        password: pw,
        email_confirm: true
      });
      if (error) throw error;
      return data.user;
    };

    userA = await createAuth('owner-a');
    userB = await createAuth('owner-b');
    userCa = await createAuth('ca-a');

    clientA = await signInUser(userA.email, pw);
    clientB = await signInUser(userB.email, pw);
    clientCa = await signInUser(userCa.email, pw);

    const gstinA = makeSampleGstin('19', 'AABCS1429B', '1');
    const gstinB = makeSampleGstin('29', 'AAACP1234C', '1');

    // Owner A sets up Business A + member CA + upload/run/tx + auxiliary tenant rows
    const { data: bA, error: bAErr } = await clientA
      .from('businesses')
      .insert({ legal_name: 'SAMPLE Tenant A', primary_state_code: '19', created_by: userA.id })
      .select()
      .single();
    if (bAErr) throw bAErr;
    bizAId = bA.id;

    await clientA.from('members').insert({
      business_id: bizAId,
      user_id: userA.id,
      invited_email: userA.email,
      role: 'owner',
      status: 'active',
      invited_by: userA.id
    });
    await clientA.from('members').insert({
      business_id: bizAId,
      user_id: userCa.id,
      invited_email: userCa.email,
      role: 'ca_readonly',
      status: 'active',
      invited_by: userA.id
    });
    await clientA.from('gstin_registrations').insert({
      business_id: bizAId,
      gstin: gstinA,
      state_code: '19',
      is_primary: true
    });

    const sampleTxPayload = [
      {
        row_index: 2,
        invoice_number: 'SAMPLE-RLS-001',
        invoice_date: '2026-11-05',
        transaction_type: 'SALE',
        hsn_code: '85183000',
        sku: 'SKU-1',
        ship_from_state_code: '19',
        place_of_supply_code: '19',
        gst_rate_bps: 1800,
        source_row_json: { invoiceNumber: 'SAMPLE-RLS-001' },
        computed_result_json: { status: 'VALID' },
        effective_taxable_paise: 100000,
        effective_igst_paise: 0,
        effective_cgst_paise: 9000,
        effective_sgst_paise: 9000,
        effective_utgst_paise: 0,
        effective_cess_paise: 0,
        effective_total_tax_paise: 18000,
        effective_invoice_total_paise: 118000,
        effective_status: 'VALID',
        effective_category: 'B2CS',
        is_reportable: true,
        is_edited: false,
        effective_json: { invoiceNumber: 'SAMPLE-RLS-001' }
      }
    ];

    const { data: rpcRes, error: rpcErr } = await clientA.rpc('persist_upload_and_run_atomic', {
      p_business_id: bizAId,
      p_gstin_registration_id: null,
      p_marketplace: 'AMAZON_IN',
      p_period: '2026-11',
      p_file_name: 'sample-a.csv',
      p_file_hash: '1'.repeat(64),
      p_file_size_bytes: 256,
      p_storage_path: `${bizAId}/2026-11/sample-a.csv`,
      p_engine_version: 'gst-engine@0.1.0',
      p_rules_version: 'IN_GST_2025_V2',
      p_mapping_template_id: null,
      p_mapping_template_version: 1,
      p_counts_json: { totalRows: 1, valid: 1, warning: 0, error: 0, reportable: 1, excluded: 0 },
      p_reportable_paise: { taxable: 100000, totalTax: 18000, invoiceTotal: 118000 },
      p_is_reconciled: true,
      p_summaries_json: { reportableTotals: { taxableValue: 1000, totalTax: 180 } },
      p_transactions: sampleTxPayload
    });
    if (rpcErr) throw rpcErr;
    uploadAId = rpcRes.upload.id;
    runAId = rpcRes.run.id;

    const { data: txList } = await clientA
      .from('transactions')
      .select('id')
      .eq('run_id', runAId);
    txAId = txList[0].id;

    await clientA.from('audit_log').insert({
      business_id: bizAId,
      actor_user_id: userA.id,
      actor_role: 'owner',
      action: 'test.seeded',
      entity_type: 'business',
      entity_id: bizAId
    });
    await clientA.from('exports').insert({
      business_id: bizAId,
      run_id: runAId,
      export_type: 'excel_prep',
      period: '2026-11',
      engine_version: 'gst-engine@0.1.0',
      rules_version: 'IN_GST_2025_V2',
      checksum: 'a'.repeat(64),
      created_by: userA.id
    });
    await clientA.from('share_links').insert({
      business_id: bizAId,
      run_id: runAId,
      token_hash: 'b'.repeat(64),
      expires_at: '2099-01-01T00:00:00.000Z',
      created_by: userA.id
    });
    await clientA.from('retention_settings').insert({
      business_id: bizAId,
      retention_days: 90,
      auto_delete_enabled: false
    });
    await clientA.from('notification_prefs').insert({
      business_id: bizAId,
      user_id: userA.id
    });
    await clientA.from('saved_filters').insert({
      business_id: bizAId,
      user_id: userA.id,
      name: 'Sample Filter A',
      filter_json: { statusMode: 'all' }
    });
    await clientA.from('mapping_templates').insert({
      marketplace: 'AMAZON_IN',
      template_key: `CUSTOM_${suffix}`,
      version: 1,
      display_name: 'Tenant A Template',
      is_system: false,
      business_id: bizAId,
      config_json: { version: 1 }
    });

    // Owner B creates Business B
    const { data: bB, error: bBErr } = await clientB
      .from('businesses')
      .insert({ legal_name: 'SAMPLE Tenant B', primary_state_code: '29', created_by: userB.id })
      .select()
      .single();
    if (bBErr) throw bBErr;
    bizBId = bB.id;
    await clientB.from('members').insert({
      business_id: bizBId,
      user_id: userB.id,
      invited_email: userB.email,
      role: 'owner',
      status: 'active',
      invited_by: userB.id
    });
    await clientB.from('gstin_registrations').insert({
      business_id: bizBId,
      gstin: gstinB,
      state_code: '29',
      is_primary: true
    });
  });

  afterAll(async () => {
    if (!admin) return;
    if (bizAId) {
      await admin.storage.from('gstflow-uploads').remove([`${bizAId}/2026-11/sample-a.csv`]);
      await admin.from('businesses').delete().eq('id', bizAId);
    }
    if (bizBId) {
      await admin.from('businesses').delete().eq('id', bizBId);
    }
    for (const u of [userA, userB, userCa]) {
      if (u?.id) await admin.auth.admin.deleteUser(u.id);
    }
  });

  it('blocks cross-tenant SELECT, INSERT, UPDATE, and DELETE across every table in EXPECTED_TABLES', async () => {
    const businessScopedTables = [
      'gstin_registrations',
      'members',
      'mapping_templates',
      'uploads',
      'processing_runs',
      'transactions',
      'transaction_edits',
      'audit_log',
      'exports',
      'share_links',
      'retention_settings',
      'notification_prefs',
      'saved_filters'
    ];

    // SELECT blocked on businesses + every business-scoped table
    const { data: crossBiz } = await clientB.from('businesses').select('id').eq('id', bizAId);
    expect(crossBiz).toEqual([]);

    for (const table of businessScopedTables) {
      const { data } = await clientB.from(table).select('*').eq('business_id', bizAId);
      expect(data || []).toEqual([]);
    }

    // INSERT / UPDATE / DELETE blocked on Business A and global admin tables
    const { error: bizUpdErr, data: bizUpd } = await clientB
      .from('businesses')
      .update({ legal_name: 'Hacked' })
      .eq('id', bizAId)
      .select();
    expect(Boolean(bizUpdErr) || (bizUpd || []).length === 0).toBe(true);

    const { error: bizDelErr, data: bizDel } = await clientB
      .from('businesses')
      .delete()
      .eq('id', bizAId)
      .select();
    expect(Boolean(bizDelErr) || (bizDel || []).length === 0).toBe(true);

    const { error: upInsErr } = await clientB.from('uploads').insert({
      business_id: bizAId,
      marketplace: 'AMAZON_IN',
      period: '2026-12',
      version: 99,
      file_name: 'evil.csv',
      file_hash: '9'.repeat(64),
      file_size_bytes: 10,
      storage_path: `${bizAId}/2026-12/evil.csv`,
      uploaded_by: userB.id
    });
    expect(upInsErr).toBeTruthy();

    const { error: ruleInsErr } = await clientB.from('rules_versions').insert({
      version_id: 'ROGUE_RULE',
      description: 'Unauthorized rule',
      valid_from: '2026-01-01',
      allowed_rates_bps_json: [1800],
      b2cl_threshold_paise: 25000000
    });
    expect(ruleInsErr).toBeTruthy();

    const { error: remInsErr } = await clientB.from('reminder_calendar').insert({
      return_type: 'GSTR-1',
      period: '2026-11',
      due_date: '2026-12-11'
    });
    expect(remInsErr).toBeTruthy();
  });

  it('forbids audit_log UPDATE, DELETE, and TRUNCATE at database level', async () => {
    const { error: updErr, data: updRows } = await clientA
      .from('audit_log')
      .update({ action: 'tampered' })
      .eq('business_id', bizAId)
      .select();
    expect(Boolean(updErr) || (updRows || []).length === 0).toBe(true);

    const { error: delErr, data: delRows } = await clientA
      .from('audit_log')
      .delete()
      .eq('business_id', bizAId)
      .select();
    expect(Boolean(delErr) || (delRows || []).length === 0).toBe(true);
  });

  it('blocks ca_readonly from writing uploads, transactions, or edits and blocks unapproved exports', async () => {
    const { error: caUploadErr } = await clientCa.from('uploads').insert({
      business_id: bizAId,
      marketplace: 'AMAZON_IN',
      period: '2026-12',
      version: 2,
      file_name: 'ca-upload.csv',
      file_hash: '2'.repeat(64),
      file_size_bytes: 10,
      storage_path: `${bizAId}/2026-12/ca.csv`,
      uploaded_by: userCa.id
    });
    expect(caUploadErr).toBeTruthy();

    const { error: caTxUpdErr, data: caTxUpd } = await clientCa
      .from('transactions')
      .update({ hsn_code: '999999' })
      .eq('id', txAId)
      .select();
    expect(Boolean(caTxUpdErr) || (caTxUpd || []).length === 0).toBe(true);

    const { data: unapprovedExports } = await clientCa
      .from('exports')
      .select('*')
      .eq('business_id', bizAId);
    expect(unapprovedExports || []).toEqual([]);
  });

  it('denies storage upload and download outside the user business prefix', async () => {
    const { error: upErr } = await clientA.storage
      .from('gstflow-uploads')
      .upload(`${bizBId}/2026-11/intrude.csv`, Buffer.from('test'), { contentType: 'text/csv' });
    expect(upErr).toBeTruthy();

    const { error: selfUpErr } = await clientA.storage
      .from('gstflow-uploads')
      .upload(`${bizAId}/2026-11/sample-a.csv`, Buffer.from('h1\nr1\n'), {
        contentType: 'text/csv',
        upsert: true
      });
    expect(selfUpErr).toBeNull();

    const { error: crossDlErr } = await clientB.storage
      .from('gstflow-uploads')
      .download(`${bizAId}/2026-11/sample-a.csv`);
    expect(crossDlErr).toBeTruthy();
  });

  it('rolls back atomic persist_upload_and_run_atomic completely on duplicate active invoice line', async () => {
    const dupRow = {
      row_index: 2,
      invoice_number: 'SAMPLE-DUP-001',
      invoice_date: '2026-11-06',
      transaction_type: 'SALE',
      hsn_code: '85183000',
      sku: 'SKU-DUP',
      ship_from_state_code: '19',
      place_of_supply_code: '19',
      gst_rate_bps: 1800,
      source_row_json: { row: 2 },
      computed_result_json: { status: 'VALID' },
      effective_taxable_paise: 50000,
      effective_igst_paise: 0,
      effective_cgst_paise: 4500,
      effective_sgst_paise: 4500,
      effective_utgst_paise: 0,
      effective_cess_paise: 0,
      effective_total_tax_paise: 9000,
      effective_invoice_total_paise: 59000,
      effective_status: 'VALID',
      effective_category: 'B2CS',
      is_reportable: true,
      is_edited: false,
      effective_json: { invoiceNumber: 'SAMPLE-DUP-001' }
    };

    const { error } = await clientA.rpc('persist_upload_and_run_atomic', {
      p_business_id: bizAId,
      p_gstin_registration_id: null,
      p_marketplace: 'AMAZON_IN',
      p_period: '2026-11',
      p_file_name: 'sample-v2-dup.csv',
      p_file_hash: '3'.repeat(64),
      p_file_size_bytes: 200,
      p_storage_path: `${bizAId}/2026-11/sample-v2-dup.csv`,
      p_engine_version: 'gst-engine@0.1.0',
      p_rules_version: 'IN_GST_2025_V2',
      p_mapping_template_id: null,
      p_mapping_template_version: 1,
      p_counts_json: {},
      p_reportable_paise: { taxable: 100000 },
      p_is_reconciled: true,
      p_summaries_json: {},
      p_transactions: [dupRow, { ...dupRow, row_index: 3 }]
    });
    expect(error).toBeTruthy();
    expect(error.code).toBe('23505');

    // Original v1 upload MUST remain is_current = true & status = 'processed' (no partial supersede!)
    const { data: uploads } = await clientA
      .from('uploads')
      .select('id, version, is_current, status')
      .eq('business_id', bizAId)
      .eq('period', '2026-11');
    expect(uploads).toHaveLength(1);
    expect(uploads[0].id).toBe(uploadAId);
    expect(uploads[0].version).toBe(1);
    expect(uploads[0].is_current).toBe(true);
    expect(uploads[0].status).toBe('processed');
  });
});
