import crypto from 'node:crypto';
import {
  createUserSupabaseClient,
  createAnonSupabaseClient,
  createAdminSupabaseClient
} from './supabaseClient.js';
import {
  buildValidatedTemplateConfig,
  isPlatformAdmin
} from '../services/templates/mappingTemplateService.js';
import { verifySharePasscode } from '../services/share/shareLinkService.js';
import {
  encryptTransactionRowPii,
  decryptTransactionRowPii,
  computeBlindIndexHash,
  resolvePiiCryptoConfig
} from '../services/crypto/piiEncryptionService.js';

function createStoreError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

export function mapDbError(error, fallbackMessage) {
  if (!error) return createStoreError(500, 'DB_ERROR', fallbackMessage);
  if (error.code === '42501') {
    return createStoreError(403, 'FORBIDDEN', 'You do not have permission for this action.');
  }
  if (error.code === '23505') {
    const detailText = `${error.message || ''} ${error.details || ''} ${error.constraint || ''}`;
    if (detailText.includes('uq_uploads_no_duplicate_hash')) {
      return createStoreError(
        409,
        'DUPLICATE_FILE_UPLOAD',
        'This exact file has already been uploaded for this business, GSTIN, and period.'
      );
    }
    if (detailText.includes('uq_transactions_unique_active_line')) {
      return createStoreError(
        409,
        'DUPLICATE_ACTIVE_INVOICE_LINE',
        'Duplicate active invoice line detected.'
      );
    }
    return createStoreError(409, 'CONFLICT', 'A matching record already exists.');
  }
  if (/period .* is closed/i.test(error.message || '')) {
    return createStoreError(409, 'PERIOD_LOCKED', error.message);
  }
  if (/rules_versions are strictly immutable/i.test(error.message || '')) {
    return createStoreError(403, 'RULES_IMMUTABLE', error.message);
  }
  if (/source_row_json and computed_result_json are immutable/i.test(error.message || '')) {
    return createStoreError(403, 'SOURCE_IMMUTABLE', error.message);
  }
  if (/Reviewed processing run summaries are locked/i.test(error.message || '')) {
    return createStoreError(409, 'REVIEWED_RUN_LOCKED', error.message);
  }
  return createStoreError(400, 'DB_ERROR', error.message || fallbackMessage);
}

/**
 * Supabase store executing queries via the authenticated user's JWT so PostgreSQL RLS
 * is enforced on every read and write.
 */
export function createSupabaseFoundationStore(options = {}) {
  const getUserClient = options.getUserClient || createUserSupabaseClient;
  const getAnonClient = options.getAnonClient || createAnonSupabaseClient;

  function anonDb() {
    const client = getAnonClient();
    if (!client) {
      throw createStoreError(
        503,
        'SUPABASE_NOT_CONFIGURED',
        'Supabase environment variables are not configured.'
      );
    }
    return client;
  }

  function db(ctx) {
    const client = getUserClient(ctx.accessToken);
    if (!client) {
      throw createStoreError(
        503,
        'SUPABASE_NOT_CONFIGURED',
        'Supabase environment variables are not configured.'
      );
    }
    return client;
  }

  return {
    async listUserMemberships(ctx) {
      const client = db(ctx);
      const { data, error } = await client
        .from('members')
        .select('id, business_id, role, status, invited_email, accepted_at, businesses(id, legal_name, trade_name, primary_state_code, created_at)')
        .eq('user_id', ctx.user.id)
        .eq('status', 'active');
      if (error) throw mapDbError(error, 'Failed to load memberships.');
      return data || [];
    },

    async getMembership(ctx, businessId) {
      const client = db(ctx);
      const { data, error } = await client
        .from('members')
        .select('*')
        .eq('business_id', businessId)
        .eq('user_id', ctx.user.id)
        .eq('status', 'active')
        .maybeSingle();
      if (error) throw mapDbError(error, 'Failed to check membership.');
      return data || null;
    },

    async createBusinessWithOwner(ctx, { legalName, tradeName, gstins }) {
      const client = db(ctx);
      const primaryStateCode = (gstins.find((g) => g.isPrimary) || gstins[0]).gstin.slice(0, 2);

      const { data: business, error: bizErr } = await client
        .from('businesses')
        .insert({
          legal_name: legalName,
          trade_name: tradeName || null,
          primary_state_code: primaryStateCode,
          created_by: ctx.user.id
        })
        .select()
        .single();
      if (bizErr) throw mapDbError(bizErr, 'Could not create business.');

      const { data: ownerMember, error: memErr } = await client
        .from('members')
        .insert({
          business_id: business.id,
          user_id: ctx.user.id,
          invited_email: ctx.user.email.toLowerCase(),
          role: 'owner',
          status: 'active',
          invited_by: ctx.user.id,
          accepted_at: new Date().toISOString()
        })
        .select()
        .single();
      if (memErr) throw mapDbError(memErr, 'Could not assign business owner.');

      const hasExplicitPrimary = gstins.some((g) => g.isPrimary);
      const gstinRows = gstins.map((g, idx) => ({
        business_id: business.id,
        gstin: g.gstin,
        state_code: g.gstin.slice(0, 2),
        registration_type: g.registrationType || 'REGULAR',
        label: g.label || null,
        is_primary: hasExplicitPrimary ? Boolean(g.isPrimary) : idx === 0,
        is_active: true,
        created_by: ctx.user.id
      }));

      const { data: createdGstins, error: gstinErr } = await client
        .from('gstin_registrations')
        .insert(gstinRows)
        .select();
      if (gstinErr) throw mapDbError(gstinErr, 'Could not save GSTIN registrations.');

      return { business, membership: ownerMember, gstins: createdGstins || [] };
    },

    async getBusinessBundle(ctx, businessId) {
      const client = db(ctx);
      const { data: business, error: bErr } = await client
        .from('businesses')
        .select('*')
        .eq('id', businessId)
        .maybeSingle();
      if (bErr) throw mapDbError(bErr, 'Could not fetch business.');
      if (!business) return null;

      const [{ data: gstins, error: gErr }, { data: members, error: mErr }] =
        await Promise.all([
          client.from('gstin_registrations').select('*').eq('business_id', businessId),
          client.from('members').select('*').eq('business_id', businessId)
        ]);
      if (gErr) throw mapDbError(gErr, 'Could not fetch GSTINs.');
      if (mErr) throw mapDbError(mErr, 'Could not fetch members.');

      return { business, gstins: gstins || [], members: members || [] };
    },

    async addGstin(ctx, businessId, gstinInput) {
      const client = db(ctx);
      const { data, error } = await client
        .from('gstin_registrations')
        .insert({
          business_id: businessId,
          gstin: gstinInput.gstin,
          state_code: gstinInput.gstin.slice(0, 2),
          registration_type: gstinInput.registrationType || 'REGULAR',
          label: gstinInput.label || null,
          is_primary: Boolean(gstinInput.isPrimary),
          is_active: true,
          created_by: ctx.user.id
        })
        .select()
        .single();
      if (error) throw mapDbError(error, 'Could not add GSTIN registration.');
      return data;
    },

    async inviteMember(ctx, businessId, { email, role }) {
      const client = db(ctx);
      const { data, error } = await client
        .from('members')
        .insert({
          business_id: businessId,
          user_id: null,
          invited_email: email.toLowerCase(),
          role,
          status: 'invited',
          invited_by: ctx.user.id
        })
        .select()
        .single();
      if (error) throw mapDbError(error, 'Could not invite member.');
      return data;
    },

    async updateMember(ctx, businessId, memberId, patch) {
      const client = db(ctx);
      const updatePayload = {};
      if (patch.role !== undefined) updatePayload.role = patch.role;
      if (patch.status !== undefined) updatePayload.status = patch.status;

      const { data, error } = await client
        .from('members')
        .update(updatePayload)
        .eq('business_id', businessId)
        .eq('id', memberId)
        .select()
        .maybeSingle();
      if (error) throw mapDbError(error, 'Could not update member.');
      return data || null;
    },

    async appendAuditLog(ctx, entry) {
      const client = db(ctx);
      const { data, error } = await client
        .from('audit_log')
        .insert({
          business_id: entry.businessId,
          actor_user_id: entry.actorUserId,
          actor_role: entry.actorRole,
          action: entry.action,
          entity_type: entry.entityType,
          entity_id: entry.entityId,
          metadata_json: entry.metadata || {}
        })
        .select()
        .single();
      if (error) throw mapDbError(error, 'Could not write audit log.');
      return data;
    },

    async listAuditLog(ctx, businessId) {
      const client = db(ctx);
      const { data, error } = await client
        .from('audit_log')
        .select('*')
        .eq('business_id', businessId)
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) throw mapDbError(error, 'Could not load audit log.');
      return data || [];
    },

    async verifyAuditLogChain(ctx, businessId) {
      const membership = await this.getMembership(ctx, businessId);
      if (!membership) {
        throw createStoreError(403, 'FORBIDDEN', 'You do not have access to this business.');
      }
      const client = db(ctx);
      const { data, error } = await client.rpc('verify_audit_log_chain', {
        p_business_id: businessId
      });
      if (error) throw mapDbError(error, 'Could not verify audit log chain.');
      return data;
    },

    async listBusinessesForAuditVerification() {
      const admin = createAdminSupabaseClient();
      const { data, error } = await admin.from('businesses').select('id');
      if (error) throw mapDbError(error, 'Could not list businesses for audit verification.');
      return (data || []).map((b) => b.id);
    },

    async verifyAuditLogChainAsSystem(businessId) {
      const admin = createAdminSupabaseClient();
      const { data, error } = await admin.rpc('verify_audit_log_chain', {
        p_business_id: businessId
      });
      if (error) throw mapDbError(error, 'Could not verify audit log chain.');
      return data;
    },

    async createSignedUploadUrl(ctx, businessId, { fileName, period }) {
      const client = db(ctx);
      const uploadId = crypto.randomUUID();
      const storagePath = `${businessId}/${period}/${uploadId}-${fileName}`;
      const { data, error } = await client.storage
        .from('gstflow-uploads')
        .createSignedUploadUrl(storagePath);
      if (error) throw mapDbError(error, 'Could not issue signed upload URL.');
      return {
        bucket: 'gstflow-uploads',
        storagePath,
        signedUrl: data.signedUrl,
        token: data.token
      };
    },

    async createSignedDownloadUrl(ctx, businessId, { bucket, storagePath }) {
      const prefix = String(storagePath || '').split('/')[0];
      if (!prefix || prefix !== businessId) {
        throw createStoreError(
          403,
          'FORBIDDEN_STORAGE_PATH',
          'Storage path does not belong to this business.'
        );
      }
      const client = db(ctx);
      const { data, error } = await client.storage
        .from(bucket)
        .createSignedUrl(storagePath, 120);
      if (error) {
        if (error.statusCode === '404' || /not found/i.test(error.message || '')) {
          throw createStoreError(
            404,
            'OBJECT_NOT_FOUND',
            'Requested file has been deleted by retention or deletion policy.'
          );
        }
        throw mapDbError(error, 'Could not issue signed download URL.');
      }
      return {
        bucket,
        storagePath,
        signedUrl: data.signedUrl,
        expiresInSeconds: 120
      };
    },

    async findUploadByHash(ctx, { businessId, gstinRegistrationId = null, period, fileHash }) {
      const client = db(ctx);
      let query = client
        .from('uploads')
        .select('*')
        .eq('business_id', businessId)
        .eq('period', period)
        .eq('file_hash', fileHash)
        .neq('status', 'deleted');

      if (gstinRegistrationId) {
        query = query.eq('gstin_registration_id', gstinRegistrationId);
      } else {
        query = query.is('gstin_registration_id', null);
      }

      const { data, error } = await query.maybeSingle();
      if (error) throw mapDbError(error, 'Failed to check existing uploads.');
      return data || null;
    },

    async persistUploadAndRun(ctx, payload) {
      const client = db(ctx);
      const cryptoCfg = resolvePiiCryptoConfig();
      const preparedTxs = (payload.transactions || []).map((tx) =>
        encryptTransactionRowPii(tx, cryptoCfg)
      );
      const { data, error } = await client.rpc('persist_upload_and_run_atomic', {
        p_business_id: payload.businessId,
        p_gstin_registration_id: payload.gstinRegistrationId || null,
        p_marketplace: payload.marketplace,
        p_period: payload.period,
        p_file_name: payload.fileName,
        p_file_hash: payload.fileHash,
        p_file_size_bytes: payload.fileSizeBytes,
        p_storage_path: payload.storagePath,
        p_engine_version: payload.engineVersion,
        p_rules_version: payload.rulesVersion,
        p_mapping_template_id: payload.mappingTemplateId || null,
        p_mapping_template_version: payload.mappingTemplateVersion || 1,
        p_counts_json: payload.countsJson,
        p_reportable_paise: payload.reportablePaise,
        p_is_reconciled: Boolean(payload.isReconciled),
        p_summaries_json: payload.summariesJson,
        p_transactions: preparedTxs
      });
      if (error) throw mapDbError(error, 'Could not save upload, run, and transactions.');
      if (data?.run?.id && preparedTxs.length > 0 && (cryptoCfg.enabled || preparedTxs[0]?.buyer_gstin_hash)) {
        const { data: savedRows } = await client
          .from('transactions')
          .select('id, row_index')
          .eq('business_id', payload.businessId)
          .eq('run_id', data.run.id);
        const byIdx = new Map(preparedTxs.map((t) => [t.row_index, t]));
        const piiItems = (savedRows || [])
          .map((r) => {
            const src = byIdx.get(r.row_index);
            return src
              ? {
                  id: r.id,
                  buyer_name_enc: src.buyer_name_enc || null,
                  buyer_gstin_enc: src.buyer_gstin_enc || null,
                  buyer_gstin_hash: src.buyer_gstin_hash || null,
                  buyer_name_hash: src.buyer_name_hash || null,
                  pii_key_version: src.pii_key_version || null
                }
              : null;
          })
          .filter(Boolean);
        if (piiItems.length > 0) {
          await client.rpc('upsert_transactions_pii_columns', {
            p_business_id: payload.businessId,
            p_items: piiItems
          });
        }
      }
      return data;
    },

    async listHistory(ctx, businessId) {
      const client = db(ctx);
      const { data, error } = await client
        .from('uploads')
        .select('*, processing_runs(*)')
        .eq('business_id', businessId)
        .neq('status', 'deleted')
        .order('period', { ascending: false })
        .order('version', { ascending: false });
      if (error) throw mapDbError(error, 'Could not load upload history.');

      return (data || []).map((u) => {
        const runs = Array.isArray(u.processing_runs) ? u.processing_runs : [];
        const latestRun = runs.sort((a, b) => b.run_number - a.run_number)[0] || null;
        const { processing_runs: _ignored, ...uploadFields } = u;
        return {
          upload: uploadFields,
          run: latestRun
            ? { ...latestRun, upload_version: u.version, file_name: u.file_name }
            : null
        };
      });
    },

    async getRunWithTransactions(ctx, businessId, runId) {
      const client = db(ctx);
      const { data: run, error: rErr } = await client
        .from('processing_runs')
        .select('*, uploads(*)')
        .eq('business_id', businessId)
        .eq('id', runId)
        .maybeSingle();
      if (rErr) throw mapDbError(rErr, 'Could not load run.');
      if (!run) return null;

      const { data: txs, error: tErr } = await client
        .from('transactions')
        .select('*')
        .eq('business_id', businessId)
        .eq('run_id', runId)
        .order('row_index', { ascending: true });
      if (tErr) throw mapDbError(tErr, 'Could not load run transactions.');

      const cryptoCfg = resolvePiiCryptoConfig();
      const upload = run.uploads || null;
      const { uploads: _ignored, ...runFields } = run;
      return {
        upload,
        run: {
          ...runFields,
          upload_version: upload?.version ?? null,
          file_name: upload?.file_name ?? null
        },
        transactions: (txs || []).map((t) => decryptTransactionRowPii(t, cryptoCfg))
      };
    },

    async findTransactionsByBuyerGstin(ctx, businessId, runId, buyerGstinQuery) {
      const client = db(ctx);
      const normalized = String(buyerGstinQuery || '').trim().toUpperCase();
      const cryptoCfg = resolvePiiCryptoConfig();
      const targetHash = computeBlindIndexHash(normalized, cryptoCfg);

      let query = client
        .from('transactions')
        .select('*')
        .eq('business_id', businessId)
        .eq('run_id', runId)
        .order('row_index', { ascending: true });

      if (targetHash) {
        query = query.or(`buyer_gstin_hash.eq.${targetHash},buyer_gstin.eq.${normalized}`);
      } else {
        query = query.eq('buyer_gstin', normalized);
      }

      const { data, error } = await query;
      if (error) throw mapDbError(error, 'Could not search transactions by buyer GSTIN.');
      return (data || []).map((t) => decryptTransactionRowPii(t, cryptoCfg));
    },

    async saveTransactionEditAndRevalidation(ctx, payload) {
      const client = db(ctx);
      const { data, error } = await client.rpc(
        'save_transaction_edit_and_revalidation_atomic',
        {
          p_business_id: payload.businessId,
          p_run_id: payload.runId,
          p_transaction_id: payload.transactionId,
          p_action: payload.action,
          p_field_name: payload.fieldName,
          p_before_value: payload.beforeValue,
          p_after_value: payload.afterValue,
          p_reason: payload.reason,
          p_revalidated_result_json: payload.revalidatedResultJson,
          p_updated_transactions: payload.updatedTransactions || [],
          p_run_summary_patch: payload.runSummaryPatch
        }
      );
      if (error) throw mapDbError(error, 'Could not save transaction edit and revalidation.');
      const cryptoCfg = resolvePiiCryptoConfig();
      if (data && Array.isArray(data.transactions)) {
        data.transactions = data.transactions.map((t) => decryptTransactionRowPii(t, cryptoCfg));
      }
      return data;
    },

    async listTransactionEdits(ctx, businessId, transactionId) {
      const client = db(ctx);
      const { data, error } = await client
        .from('transaction_edits')
        .select('*')
        .eq('business_id', businessId)
        .eq('transaction_id', transactionId)
        .order('created_at', { ascending: false });
      if (error) throw mapDbError(error, 'Could not load transaction edits.');
      return data || [];
    },

    async listRulesVersions(ctx) {
      const client = db(ctx);
      const { data, error } = await client
        .from('rules_versions')
        .select('*')
        .order('valid_from', { ascending: true });
      if (error) throw mapDbError(error, 'Could not load rules versions.');
      return data || [];
    },

    async getRulesVersion(ctx, versionId) {
      const client = db(ctx);
      const { data, error } = await client
        .from('rules_versions')
        .select('*')
        .eq('version_id', versionId)
        .maybeSingle();
      if (error) throw mapDbError(error, 'Could not load rules version.');
      return data || null;
    },

    async createRulesVersion(ctx, payload) {
      if (!isPlatformAdmin(ctx?.user)) {
        throw createStoreError(
          403,
          'FORBIDDEN',
          'Only platform admins can create tax rules versions.'
        );
      }
      const admin = createAdminSupabaseClient();
      const client = admin || db(ctx);
      const { data, error } = await client
        .from('rules_versions')
        .insert({
          version_id: payload.versionId,
          description: payload.description,
          valid_from: payload.validFrom,
          valid_to: payload.validTo || null,
          allowed_rates_bps_json: payload.allowedRates.map((r) => Math.round(r * 100)),
          b2cl_threshold_paise: Math.round(payload.b2clThresholdInr * 100),
          tax_comparison_tolerance_paise: Math.round(
            (payload.taxComparisonToleranceInr ?? 0.01) * 100
          ),
          hsn_rate_table_json: payload.hsnRateTable || [],
          created_by: ctx?.user?.id || null
        })
        .select()
        .single();
      if (error) throw mapDbError(error, 'Could not create rules version.');
      return data;
    },

    async updateRulesVersion() {
      throw createStoreError(
        403,
        'RULES_IMMUTABLE',
        'rules_versions are strictly immutable; UPDATE and DELETE are forbidden.'
      );
    },

    async deleteRulesVersion() {
      throw createStoreError(
        403,
        'RULES_IMMUTABLE',
        'rules_versions are strictly immutable; UPDATE and DELETE are forbidden.'
      );
    },

    async reopenRun(ctx, businessId, runId) {
      const client = db(ctx);
      const { data: existing, error: findErr } = await client
        .from('processing_runs')
        .select('id, approval_status')
        .eq('business_id', businessId)
        .eq('id', runId)
        .maybeSingle();
      if (findErr) throw mapDbError(findErr, 'Could not inspect processing run.');
      if (!existing) return null;
      if (existing.approval_status !== 'reviewed') {
        throw createStoreError(
          409,
          'INVALID_STATE',
          'Only a Reviewed processing run can be reopened.'
        );
      }
      const { data, error } = await client
        .from('processing_runs')
        .update({ approval_status: 'reopened' })
        .eq('business_id', businessId)
        .eq('id', runId)
        .select()
        .maybeSingle();
      if (error) throw mapDbError(error, 'Could not reopen processing run.');
      return data || null;
    },

    async listPeriodLocks(ctx, businessId) {
      const client = db(ctx);
      const { data, error } = await client
        .from('period_locks')
        .select('*')
        .eq('business_id', businessId)
        .order('period', { ascending: false });
      if (error) throw mapDbError(error, 'Could not load period locks.');
      return data || [];
    },

    async getPeriodLock(ctx, businessId, period) {
      const client = db(ctx);
      const { data, error } = await client
        .from('period_locks')
        .select('*')
        .eq('business_id', businessId)
        .eq('period', period)
        .maybeSingle();
      if (error) throw mapDbError(error, 'Could not load period lock.');
      return data || null;
    },

    async closePeriod(ctx, businessId, period, { reason = '' } = {}) {
      const client = db(ctx);
      const now = new Date().toISOString();
      const { data, error } = await client
        .from('period_locks')
        .upsert(
          {
            business_id: businessId,
            period,
            status: 'closed',
            closed_by: ctx.user.id,
            closed_at: now,
            reason: String(reason || '').trim(),
            updated_at: now
          },
          { onConflict: 'business_id,period' }
        )
        .select()
        .single();
      if (error) throw mapDbError(error, 'Could not close period.');
      return data;
    },

    async reopenPeriod(ctx, businessId, period, { reason }) {
      const existing = await this.getPeriodLock(ctx, businessId, period);
      if (!existing || existing.status !== 'closed') {
        throw createStoreError(409, 'PERIOD_NOT_CLOSED', `Period ${period} is not currently closed.`);
      }
      const client = db(ctx);
      const now = new Date().toISOString();
      const { data, error } = await client
        .from('period_locks')
        .update({
          status: 'reopened',
          reopened_by: ctx.user.id,
          reopened_at: now,
          reason: String(reason || '').trim(),
          updated_at: now
        })
        .eq('business_id', businessId)
        .eq('period', period)
        .select()
        .single();
      if (error) throw mapDbError(error, 'Could not reopen period.');
      return data;
    },

    async markRunReviewed(ctx, businessId, runId) {
      const client = db(ctx);
      const { data, error } = await client
        .from('processing_runs')
        .update({
          approval_status: 'reviewed',
          reviewed_by: ctx.user.id,
          reviewed_at: new Date().toISOString()
        })
        .eq('business_id', businessId)
        .eq('id', runId)
        .select()
        .maybeSingle();
      if (error) throw mapDbError(error, 'Could not mark run as reviewed.');
      return data || null;
    },

    async createRerunSnapshot(ctx, payload) {
      const client = db(ctx);
      const { data, error } = await client.rpc('create_rerun_snapshot_atomic', {
        p_business_id: payload.businessId,
        p_upload_id: payload.uploadId,
        p_gstin_registration_id: payload.gstinRegistrationId || null,
        p_period: payload.period,
        p_engine_version: payload.engineVersion,
        p_rules_version: payload.rulesVersion,
        p_mapping_template_id: payload.mappingTemplateId || null,
        p_mapping_template_version: payload.mappingTemplateVersion || 1,
        p_counts_json: payload.countsJson,
        p_reportable_paise: payload.reportablePaise,
        p_is_reconciled: Boolean(payload.isReconciled),
        p_summaries_json: payload.summariesJson,
        p_transactions: payload.transactions || []
      });
      if (error) throw mapDbError(error, 'Could not create rerun snapshot.');
      return data;
    },

    async uploadExportObject(ctx, { businessId, storagePath, buffer, contentType, runId = null }) {
      const prefix = String(storagePath || '').split('/')[0];
      if (!prefix || prefix !== businessId) {
        throw createStoreError(
          403,
          'FORBIDDEN_STORAGE_PATH',
          'Storage path does not belong to this business.'
        );
      }
      const membership = await this.getMembership(ctx, businessId);
      if (!membership) {
        throw createStoreError(403, 'FORBIDDEN', 'You do not have access to this business.');
      }
      let storageClient = db(ctx);
      if (membership.role === 'ca_readonly') {
        const { data: run } = await storageClient
          .from('processing_runs')
          .select('id, approval_status')
          .eq('business_id', businessId)
          .eq('id', runId)
          .maybeSingle();
        if (!run || run.approval_status !== 'reviewed') {
          throw createStoreError(
            409,
            'APPROVAL_REQUIRED',
            'CA can export only Reviewed (approved) runs.'
          );
        }
        storageClient = createAdminSupabaseClient();
      }
      const { error } = await storageClient.storage
        .from('gstflow-exports')
        .upload(storagePath, buffer, {
          contentType: contentType || 'application/octet-stream',
          upsert: false
        });
      if (error) throw mapDbError(error, 'Could not upload export file.');
      return { bucket: 'gstflow-exports', storagePath };
    },

    async recordExport(ctx, payload) {
      const membership = await this.getMembership(ctx, payload.businessId);
      if (!membership) {
        throw createStoreError(403, 'FORBIDDEN', 'You do not have access to this business.');
      }
      let client = db(ctx);
      if (membership.role === 'ca_readonly') {
        const { data: run } = await client
          .from('processing_runs')
          .select('id, approval_status')
          .eq('business_id', payload.businessId)
          .eq('id', payload.runId)
          .maybeSingle();
        if (!run || run.approval_status !== 'reviewed') {
          throw createStoreError(
            409,
            'APPROVAL_REQUIRED',
            'CA can export only Reviewed (approved) runs.'
          );
        }
        client = createAdminSupabaseClient();
      }
      const { data, error } = await client
        .from('exports')
        .insert({
          business_id: payload.businessId,
          run_id: payload.runId,
          export_type: payload.exportType || 'excel_prep',
          period: payload.period,
          engine_version: payload.engineVersion,
          rules_version: payload.rulesVersion,
          checksum: payload.checksum,
          storage_path: payload.storagePath || null,
          created_by: ctx.user.id
        })
        .select()
        .single();
      if (error) throw mapDbError(error, 'Could not record export.');
      return data;
    },

    async getExportById(ctx, businessId, exportId) {
      const client = db(ctx);
      const { data, error } = await client
        .from('exports')
        .select('*')
        .eq('business_id', businessId)
        .eq('id', exportId)
        .maybeSingle();
      if (error) throw mapDbError(error, 'Could not load export.');
      return data || null;
    },

    async listExports(ctx, businessId) {
      const client = db(ctx);
      const { data, error } = await client
        .from('exports')
        .select('*')
        .eq('business_id', businessId)
        .order('created_at', { ascending: false });
      if (error) throw mapDbError(error, 'Could not load exports.');
      return data || [];
    },

    async listMappingTemplates(ctx, businessId = null) {
      const client = db(ctx);
      let query = client
        .from('mapping_templates')
        .select('*')
        .order('template_key', { ascending: true })
        .order('version', { ascending: false });

      if (businessId) {
        query = query.or(`is_system.eq.true,business_id.eq.${businessId}`);
      }

      const { data, error } = await query;
      if (error) throw mapDbError(error, 'Could not load mapping templates.');
      return data || [];
    },

    async getMappingTemplate(ctx, templateId) {
      const client = db(ctx);
      const { data, error } = await client
        .from('mapping_templates')
        .select('*')
        .eq('id', templateId)
        .maybeSingle();
      if (error) throw mapDbError(error, 'Could not load mapping template.');
      return data || null;
    },

    async createMappingTemplateVersion(ctx, payload) {
      const targetIsSystem = Boolean(payload.isSystem) || !payload.businessId;
      let client;
      if (targetIsSystem) {
        if (!isPlatformAdmin(ctx.user)) {
          throw createStoreError(
            403,
            'FORBIDDEN',
            'Only platform admins can create or update system mapping templates.'
          );
        }
        client = createAdminSupabaseClient();
      } else {
        const membership = await this.getMembership(ctx, payload.businessId);
        if ((!membership || membership.role !== 'owner') && !isPlatformAdmin(ctx.user)) {
          throw createStoreError(
            403,
            'FORBIDDEN',
            'Only business admins (owners) or platform admins can create or edit mapping templates.'
          );
        }
        client = isPlatformAdmin(ctx.user) ? createAdminSupabaseClient() : db(ctx);
      }

      const businessScope = targetIsSystem ? null : payload.businessId;
      let existingQ = client
        .from('mapping_templates')
        .select('version')
        .eq('template_key', payload.templateKey)
        .order('version', { ascending: false })
        .limit(1);

      existingQ = businessScope
        ? existingQ.eq('business_id', businessScope)
        : existingQ.is('business_id', null);

      const { data: existingRows, error: qErr } = await existingQ;
      if (qErr) throw mapDbError(qErr, 'Could not inspect template versions.');

      const maxVersion = existingRows?.[0]?.version || 0;
      const nextVersion = maxVersion + 1;
      const configJson = buildValidatedTemplateConfig(payload, nextVersion);

      const { data, error } = await client
        .from('mapping_templates')
        .insert({
          marketplace: payload.marketplace,
          template_key: payload.templateKey,
          version: nextVersion,
          display_name: payload.displayName,
          is_system: targetIsSystem,
          business_id: businessScope,
          config_json: configJson,
          is_active: true,
          created_by: ctx.user.id
        })
        .select()
        .single();
      if (error) throw mapDbError(error, 'Could not save mapping template version.');
      return data;
    },

    async acceptPendingInvites(ctx) {
      const normalizedEmail = String(ctx.user?.email || '').trim().toLowerCase();
      if (!normalizedEmail) return [];
      const client = db(ctx);
      const { data: pending, error: findErr } = await client
        .from('members')
        .select('*')
        .eq('status', 'invited')
        .is('user_id', null);
      if (findErr) throw mapDbError(findErr, 'Could not inspect pending invitations.');

      const matching = (pending || []).filter(
        (m) => String(m.invited_email || '').toLowerCase() === normalizedEmail
      );
      const accepted = [];
      const now = new Date().toISOString();
      for (const m of matching) {
        const { data: updated, error: upErr } = await client
          .from('members')
          .update({ user_id: ctx.user.id, status: 'active', accepted_at: now })
          .eq('id', m.id)
          .select()
          .single();
        if (upErr) throw mapDbError(upErr, 'Could not accept invitation.');
        if (updated) accepted.push(updated);
      }
      return accepted;
    },

    async createShareLink(
      ctx,
      { businessId, runId, tokenHash, expiresAt, maskBuyerPii = true, passcodeHash = null }
    ) {
      const client = db(ctx);
      const { data: run, error: runErr } = await client
        .from('processing_runs')
        .select('id, approval_status')
        .eq('business_id', businessId)
        .eq('id', runId)
        .maybeSingle();
      if (runErr) throw mapDbError(runErr, 'Could not load processing run.');
      if (!run) throw createStoreError(404, 'RUN_NOT_FOUND', 'Processing run not found.');
      if (run.approval_status !== 'reviewed') {
        throw createStoreError(
          409,
          'APPROVAL_REQUIRED',
          'Only a Reviewed (approved) run can be shared with a CA.'
        );
      }

      const { data, error } = await client
        .from('share_links')
        .insert({
          business_id: businessId,
          run_id: runId,
          token_hash: tokenHash,
          passcode_hash: passcodeHash || null,
          expires_at: expiresAt,
          mask_buyer_pii: Boolean(maskBuyerPii),
          created_by: ctx.user.id
        })
        .select('id, business_id, run_id, expires_at, revoked_at, revoked_by, mask_buyer_pii, last_accessed_at, access_count, created_by, created_at')
        .single();
      if (error) throw mapDbError(error, 'Could not create CA share link.');
      return { ...data, has_passcode: Boolean(passcodeHash) };
    },

    async listShareLinks(ctx, businessId) {
      const client = db(ctx);
      const { data, error } = await client
        .from('share_links')
        .select('id, business_id, run_id, expires_at, revoked_at, revoked_by, mask_buyer_pii, passcode_hash, last_accessed_at, access_count, created_by, created_at')
        .eq('business_id', businessId)
        .order('created_at', { ascending: false });
      if (error) throw mapDbError(error, 'Could not load share links.');
      return (data || []).map(({ passcode_hash: pHash, ...rest }) => ({
        ...rest,
        has_passcode: Boolean(pHash)
      }));
    },

    async revokeShareLink(ctx, businessId, linkId) {
      const client = db(ctx);
      const { data, error } = await client
        .from('share_links')
        .update({ revoked_at: new Date().toISOString(), revoked_by: ctx.user.id })
        .eq('business_id', businessId)
        .eq('id', linkId)
        .select('id, business_id, run_id, expires_at, revoked_at, revoked_by, mask_buyer_pii, last_accessed_at, access_count, created_by, created_at')
        .maybeSingle();
      if (error) throw mapDbError(error, 'Could not revoke share link.');
      return data || null;
    },

    async resolveShareSnapshot(tokenHash, { passcode = '', ipHash = null, userAgentHash = null } = {}) {
      const client = anonDb();
      const { data: payload, error: rpcErr } = await client.rpc('resolve_share_link_snapshot', {
        p_token_hash: tokenHash
      });
      if (rpcErr) throw mapDbError(rpcErr, 'Could not look up share link.');
      if (!payload) return null;

      if (payload.status === 'SHARE_LINK_REVOKED') {
        throw createStoreError(410, 'SHARE_LINK_REVOKED', 'This CA share link has been revoked.');
      }
      if (payload.status === 'SHARE_LINK_EXPIRED') {
        throw createStoreError(410, 'SHARE_LINK_EXPIRED', 'This CA share link has expired.');
      }
      if (payload.status === 'APPROVAL_REQUIRED') {
        throw createStoreError(
          403,
          'APPROVAL_REQUIRED',
          'This run is no longer in Reviewed state.'
        );
      }

      if (payload.passcodeHash) {
        if (!passcode) {
          throw createStoreError(
            401,
            'PASSCODE_REQUIRED',
            'This CA share link requires an owner-set passcode.'
          );
        }
        if (!verifySharePasscode(passcode, payload.passcodeHash)) {
          throw createStoreError(403, 'INVALID_PASSCODE', 'Incorrect share passcode.');
        }
      }

      const { data: accessMeta, error: accessErr } = await client.rpc('record_share_link_access', {
        p_token_hash: tokenHash,
        p_ip_hash: ipHash || null,
        p_user_agent_hash: userAgentHash || null
      });
      if (accessErr) throw mapDbError(accessErr, 'Could not record share link access.');

      const { passcodeHash: _strippedPass, hasPasscode: _hp, status: _st, ...snapshot } = payload;
      const run = snapshot.run || {};
      const upload = snapshot.upload || null;

      return {
        link: {
          ...snapshot.link,
          access_count: accessMeta?.accessCount ?? snapshot.link?.access_count ?? 1,
          last_accessed_at: accessMeta?.lastAccessedAt ?? snapshot.link?.last_accessed_at
        },
        business: snapshot.business,
        gstins: snapshot.gstins || [],
        upload,
        run: {
          ...run,
          upload_version: upload?.version ?? null,
          file_name: upload?.file_name ?? null
        },
        transactions: (snapshot.transactions || []).map((t) => decryptTransactionRowPii(t)),
        rulesVersionRecord: snapshot.rulesVersionRecord || null
      };
    },

    async getRetentionSettings(ctx, businessId) {
      const client = db(ctx);
      const { data, error } = await client
        .from('retention_settings')
        .select('*')
        .eq('business_id', businessId)
        .maybeSingle();
      if (error) throw mapDbError(error, 'Could not load retention settings.');
      return (
        data || {
          business_id: businessId,
          retention_days: 365,
          auto_delete_enabled: false,
          updated_by: null,
          updated_at: null
        }
      );
    },

    async upsertRetentionSettings(ctx, businessId, { retentionDays, autoDeleteEnabled }) {
      const client = db(ctx);
      const { data, error } = await client
        .from('retention_settings')
        .upsert(
          {
            business_id: businessId,
            retention_days: retentionDays,
            auto_delete_enabled: Boolean(autoDeleteEnabled),
            updated_by: ctx.user.id,
            updated_at: new Date().toISOString()
          },
          { onConflict: 'business_id' }
        )
        .select()
        .single();
      if (error) throw mapDbError(error, 'Could not save retention settings.');
      return data;
    },

    async listEnabledRetentionSettings() {
      const admin = createAdminSupabaseClient();
      const { data, error } = await admin
        .from('retention_settings')
        .select('*')
        .eq('auto_delete_enabled', true);
      if (error) throw mapDbError(error, 'Could not list scheduled retention policies.');
      return data || [];
    },

    async purgeExpiredBusinessData({ businessId, cutoffIso, retentionDays }) {
      const admin = createAdminSupabaseClient();
      const { data: oldUploads, error: uErr } = await admin
        .from('uploads')
        .select('id, storage_path')
        .eq('business_id', businessId)
        .lt('created_at', cutoffIso);
      if (uErr) throw mapDbError(uErr, 'Could not inspect expired uploads.');

      const uploadIds = (oldUploads || []).map((u) => u.id);
      const uploadPaths = (oldUploads || []).map((u) => u.storage_path).filter(Boolean);
      let filesDeleted = 0;

      if (uploadPaths.length > 0) {
        await admin.storage.from('gstflow-uploads').remove(uploadPaths);
        filesDeleted += uploadPaths.length;
      }

      let runsDeleted = 0;
      let transactionsDeleted = 0;
      let exportsDeleted = 0;
      let shareLinksDeleted = 0;

      if (uploadIds.length > 0) {
        const { data: oldRuns } = await admin
          .from('processing_runs')
          .select('id')
          .eq('business_id', businessId)
          .in('upload_id', uploadIds);
        const runIds = (oldRuns || []).map((r) => r.id);
        runsDeleted = runIds.length;

        if (runIds.length > 0) {
          const { data: oldExports } = await admin
            .from('exports')
            .select('id, storage_path')
            .eq('business_id', businessId)
            .in('run_id', runIds);
          const expPaths = (oldExports || []).map((e) => e.storage_path).filter(Boolean);
          if (expPaths.length > 0) {
            await admin.storage.from('gstflow-exports').remove(expPaths);
            filesDeleted += expPaths.length;
          }
          exportsDeleted = (oldExports || []).length;

          const { count: slCount } = await admin
            .from('share_links')
            .delete({ count: 'exact' })
            .eq('business_id', businessId)
            .in('run_id', runIds);
          shareLinksDeleted = slCount || 0;

          await admin.from('exports').delete().eq('business_id', businessId).in('run_id', runIds);
          const { count: txCount } = await admin
            .from('transactions')
            .delete({ count: 'exact' })
            .eq('business_id', businessId)
            .in('run_id', runIds);
          transactionsDeleted = txCount || 0;
        }

        await admin.from('uploads').delete().eq('business_id', businessId).in('id', uploadIds);
      }

      const counts = {
        uploadsDeleted: uploadIds.length,
        runsDeleted,
        transactionsDeleted,
        exportsDeleted,
        shareLinksDeleted,
        filesDeleted
      };

      const { data: tombstone } = await admin
        .from('audit_log')
        .insert({
          business_id: businessId,
          actor_user_id: null,
          actor_role: 'system_scheduler',
          action: 'retention.purged',
          entity_type: 'retention_policy',
          entity_id: businessId,
          metadata_json: {
            retentionDays,
            cutoffDate: cutoffIso,
            ...counts
          }
        })
        .select()
        .single();

      return { ...counts, auditRecord: tombstone || null };
    },

    async deleteAllBusinessData(ctx, { businessId, deleteBusinessProfile = false }) {
      const membership = await this.getMembership(ctx, businessId);
      if (!membership || membership.role !== 'owner') {
        throw createStoreError(403, 'FORBIDDEN', 'Only business owners can delete all business data.');
      }

      const admin = createAdminSupabaseClient();
      const [{ data: allUploads }, { data: allExports }] = await Promise.all([
        admin.from('uploads').select('id, storage_path').eq('business_id', businessId),
        admin.from('exports').select('id, storage_path').eq('business_id', businessId)
      ]);

      let filesDeleted = 0;
      const uploadPaths = (allUploads || []).map((u) => u.storage_path).filter(Boolean);
      const exportPaths = (allExports || []).map((e) => e.storage_path).filter(Boolean);
      if (uploadPaths.length > 0) {
        await admin.storage.from('gstflow-uploads').remove(uploadPaths);
        filesDeleted += uploadPaths.length;
      }
      if (exportPaths.length > 0) {
        await admin.storage.from('gstflow-exports').remove(exportPaths);
        filesDeleted += exportPaths.length;
      }

      const [{ count: slCount }, { count: expCount }, { count: txCount }, { count: runCount }] =
        await Promise.all([
          admin.from('share_links').delete({ count: 'exact' }).eq('business_id', businessId),
          admin.from('exports').delete({ count: 'exact' }).eq('business_id', businessId),
          admin.from('transactions').delete({ count: 'exact' }).eq('business_id', businessId),
          admin.from('processing_runs').delete({ count: 'exact' }).eq('business_id', businessId)
        ]);
      const { count: upCount } = await admin
        .from('uploads')
        .delete({ count: 'exact' })
        .eq('business_id', businessId);

      if (deleteBusinessProfile) {
        await admin.from('businesses').delete().eq('id', businessId);
      }

      const deletedAt = new Date().toISOString();
      const counts = {
        uploadsDeleted: upCount || 0,
        runsDeleted: runCount || 0,
        transactionsDeleted: txCount || 0,
        exportsDeleted: expCount || 0,
        shareLinksDeleted: slCount || 0,
        filesDeleted,
        deleteBusinessProfile: Boolean(deleteBusinessProfile),
        deletedAt
      };

      const { data: tombstone } = await admin
        .from('audit_log')
        .insert({
          business_id: businessId,
          actor_user_id: null,
          actor_role: 'self_delete',
          action: 'business.data_deleted',
          entity_type: 'business',
          entity_id: businessId,
          metadata_json: counts
        })
        .select()
        .single();

      return { ...counts, auditRecord: tombstone || null };
    },

    async listReminders({ activeOnly = true } = {}, ctx = null) {
      const client = ctx?.accessToken ? db(ctx) : createAdminSupabaseClient();
      let query = client
        .from('reminder_calendar')
        .select('*')
        .order('due_date', { ascending: true });
      if (activeOnly) query = query.eq('is_active', true);
      const { data, error } = await query;
      if (error) throw mapDbError(error, 'Could not load reminder calendar.');
      return data || [];
    },

    async createReminder(ctx, { returnType, period, dueDate, note, isActive = true }) {
      if (!isPlatformAdmin(ctx.user)) {
        throw createStoreError(403, 'FORBIDDEN', 'Only platform admins can manage reminder calendar dates.');
      }
      const admin = createAdminSupabaseClient();
      const baseNote = note || 'Verify due date on the GST portal before filing.';
      const safeNote = /gst portal/i.test(baseNote)
        ? baseNote
        : `${baseNote} (Verify on the GST portal.)`;

      const { data, error } = await admin
        .from('reminder_calendar')
        .insert({
          return_type: returnType,
          period,
          due_date: dueDate,
          note: safeNote,
          is_active: Boolean(isActive),
          updated_by: ctx.user.id
        })
        .select()
        .single();
      if (error) throw mapDbError(error, 'Could not create reminder.');
      return data;
    },

    async updateReminder(ctx, reminderId, patch) {
      if (!isPlatformAdmin(ctx.user)) {
        throw createStoreError(403, 'FORBIDDEN', 'Only platform admins can edit reminder calendar dates.');
      }
      const admin = createAdminSupabaseClient();
      const updatePatch = { updated_by: ctx.user.id, updated_at: new Date().toISOString() };
      if (patch.returnType !== undefined) updatePatch.return_type = patch.returnType;
      if (patch.period !== undefined) updatePatch.period = patch.period;
      if (patch.dueDate !== undefined) updatePatch.due_date = patch.dueDate;
      if (patch.isActive !== undefined) updatePatch.is_active = patch.isActive;
      if (patch.note !== undefined) {
        updatePatch.note = /gst portal/i.test(patch.note)
          ? patch.note
          : `${patch.note} (Verify on the GST portal.)`;
      }

      const { data, error } = await admin
        .from('reminder_calendar')
        .update(updatePatch)
        .eq('id', reminderId)
        .select()
        .maybeSingle();
      if (error) throw mapDbError(error, 'Could not update reminder.');
      return data || null;
    },

    async getNotificationPrefsForUser(ctx, businessId, userId = ctx.user.id) {
      const client = db(ctx);
      const { data, error } = await client
        .from('notification_prefs')
        .select('*')
        .eq('business_id', businessId)
        .eq('user_id', userId)
        .maybeSingle();
      if (error) throw mapDbError(error, 'Could not load notification preferences.');
      return (
        data || {
          id: null,
          business_id: businessId,
          user_id: userId,
          email_on_report_ready: true,
          email_reminders: false,
          whatsapp_enabled: false,
          preferred_locale: 'en',
          updated_at: null
        }
      );
    },

    async upsertNotificationPrefs(ctx, businessId, patch) {
      const existing = await this.getNotificationPrefsForUser(ctx, businessId, ctx.user.id);
      const client = db(ctx);
      const { data, error } = await client
        .from('notification_prefs')
        .upsert(
          {
            business_id: businessId,
            user_id: ctx.user.id,
            email_on_report_ready:
              patch.emailOnReportReady ?? existing.email_on_report_ready,
            email_reminders: patch.emailReminders ?? existing.email_reminders,
            whatsapp_enabled: patch.whatsappEnabled ?? existing.whatsapp_enabled,
            preferred_locale: patch.preferredLocale ?? existing.preferred_locale,
            updated_at: new Date().toISOString()
          },
          { onConflict: 'business_id,user_id' }
        )
        .select()
        .single();
      if (error) throw mapDbError(error, 'Could not save notification preferences.');
      return data;
    },

    async listSavedFilters(ctx, businessId) {
      const client = db(ctx);
      const { data, error } = await client
        .from('saved_filters')
        .select('*')
        .eq('business_id', businessId)
        .eq('user_id', ctx.user.id)
        .order('created_at', { ascending: false });
      if (error) throw mapDbError(error, 'Could not load saved filters.');
      return data || [];
    },

    async createSavedFilter(ctx, businessId, { name, filterJson }) {
      const client = db(ctx);
      const { data, error } = await client
        .from('saved_filters')
        .insert({
          business_id: businessId,
          user_id: ctx.user.id,
          name: name.trim(),
          filter_json: filterJson
        })
        .select()
        .single();
      if (error) throw mapDbError(error, 'Could not save filter.');
      return data;
    },

    async deleteSavedFilter(ctx, businessId, filterId) {
      const client = db(ctx);
      const { error } = await client
        .from('saved_filters')
        .delete()
        .eq('business_id', businessId)
        .eq('user_id', ctx.user.id)
        .eq('id', filterId);
      if (error) throw mapDbError(error, 'Could not delete saved filter.');
      return true;
    },

    async touchAndCheckSession({
      userId,
      sessionKeyHash,
      aal = 'aal1',
      tokenIssuedAtMs = null,
      ipHash = null,
      userAgentHash = null,
      accessToken = null
    }) {
      if (!accessToken) return { allowed: true };
      const client = db({ accessToken });
      const { data: revRow } = await client
        .from('user_session_revocations')
        .select('revoked_before')
        .eq('user_id', userId)
        .maybeSingle();

      const { data: existing } = await client
        .from('user_sessions')
        .select('*')
        .eq('user_id', userId)
        .eq('session_key_hash', sessionKeyHash)
        .maybeSingle();

      if (existing?.revoked_at) {
        return { allowed: false, reason: 'SESSION_REVOKED' };
      }
      if (revRow?.revoked_before) {
        const revokedMs = new Date(revRow.revoked_before).getTime();
        if (tokenIssuedAtMs && tokenIssuedAtMs <= revokedMs) {
          return { allowed: false, reason: 'SESSION_REVOKED' };
        }
        if (!existing && !tokenIssuedAtMs) {
          return { allowed: false, reason: 'SESSION_REVOKED' };
        }
      }

      const now = new Date().toISOString();
      const { data: upserted } = await client
        .from('user_sessions')
        .upsert(
          {
            user_id: userId,
            session_key_hash: sessionKeyHash,
            aal: aal || 'aal1',
            ip_hash: ipHash,
            user_agent_hash: userAgentHash,
            last_seen_at: now
          },
          { onConflict: 'user_id,session_key_hash' }
        )
        .select()
        .maybeSingle();

      return { allowed: true, session: upserted || null };
    },

    async listUserSessions(ctx, currentSessionKeyHash = null) {
      const client = db(ctx);
      const { data, error } = await client
        .from('user_sessions')
        .select('id, user_id, session_key_hash, aal, created_at, last_seen_at, revoked_at')
        .eq('user_id', ctx.user.id)
        .is('revoked_at', null)
        .order('last_seen_at', { ascending: false });
      if (error) throw mapDbError(error, 'Could not load active sessions.');
      return (data || []).map(({ session_key_hash: keyHash, ...rest }) => ({
        ...rest,
        is_current: Boolean(currentSessionKeyHash && keyHash === currentSessionKeyHash)
      }));
    },

    async signOutEverywhere(ctx) {
      const client = db(ctx);
      const nowIso = new Date().toISOString();

      await client.from('user_session_revocations').upsert(
        {
          user_id: ctx.user.id,
          revoked_before: nowIso
        },
        { onConflict: 'user_id' }
      );

      const { data: revokedRows } = await client
        .from('user_sessions')
        .update({ revoked_at: nowIso })
        .eq('user_id', ctx.user.id)
        .is('revoked_at', null)
        .select('id');

      const admin = createAdminSupabaseClient();
      if (admin && ctx.accessToken) {
        try {
          await admin.auth.admin.signOut(ctx.accessToken, 'global');
        } catch {
          // Best-effort Supabase global signout alongside local session revocation table
        }
      }

      return { revokedCount: (revokedRows || []).length, revokedAt: nowIso };
    }
  };
}
