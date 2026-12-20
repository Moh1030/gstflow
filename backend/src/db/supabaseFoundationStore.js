import crypto from 'node:crypto';
import { createUserSupabaseClient, createAdminSupabaseClient } from './supabaseClient.js';
import {
  buildValidatedTemplateConfig,
  isPlatformAdmin
} from '../services/templates/mappingTemplateService.js';

function createStoreError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function mapDbError(error, fallbackMessage) {
  if (!error) return createStoreError(500, 'DB_ERROR', fallbackMessage);
  if (error.code === '42501') {
    return createStoreError(403, 'FORBIDDEN', 'You do not have permission for this action.');
  }
  if (error.code === '23505') {
    return createStoreError(409, 'CONFLICT', 'A matching record already exists.');
  }
  return createStoreError(400, 'DB_ERROR', error.message || fallbackMessage);
}

/**
 * Supabase store executing queries via the authenticated user's JWT so PostgreSQL RLS
 * is enforced on every read and write.
 */
export function createSupabaseFoundationStore() {
  function db(ctx) {
    const client = createUserSupabaseClient(ctx.accessToken);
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

    async createSignedDownloadUrl(ctx, _businessId, { bucket, storagePath }) {
      const client = db(ctx);
      const { data, error } = await client.storage
        .from(bucket)
        .createSignedUrl(storagePath, 120);
      if (error) throw mapDbError(error, 'Could not issue signed download URL.');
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
      let existingQuery = client
        .from('uploads')
        .select('*')
        .eq('business_id', payload.businessId)
        .eq('period', payload.period)
        .neq('status', 'deleted')
        .order('version', { ascending: false });

      if (payload.gstinRegistrationId) {
        existingQuery = existingQuery.eq('gstin_registration_id', payload.gstinRegistrationId);
      } else {
        existingQuery = existingQuery.is('gstin_registration_id', null);
      }

      const { data: existingList, error: listErr } = await existingQuery;
      if (listErr) throw mapDbError(listErr, 'Could not query existing upload versions.');

      const maxVersion = existingList && existingList.length > 0 ? existingList[0].version : 0;
      const prevCurrent = (existingList || []).find((u) => u.is_current) || null;

      if (prevCurrent) {
        const { error: supErr } = await client
          .from('uploads')
          .update({ is_current: false, status: 'superseded' })
          .eq('id', prevCurrent.id);
        if (supErr) throw mapDbError(supErr, 'Could not supersede previous upload version.');
      }

      const { data: uploadRow, error: upErr } = await client
        .from('uploads')
        .insert({
          business_id: payload.businessId,
          gstin_registration_id: payload.gstinRegistrationId || null,
          marketplace: payload.marketplace,
          period: payload.period,
          version: maxVersion + 1,
          supersedes_id: prevCurrent ? prevCurrent.id : null,
          is_current: true,
          file_name: payload.fileName,
          file_hash: payload.fileHash,
          file_size_bytes: payload.fileSizeBytes,
          storage_path: payload.storagePath,
          status: 'processed',
          uploaded_by: ctx.user.id
        })
        .select()
        .single();
      if (upErr) throw mapDbError(upErr, 'Could not save upload record.');

      const { data: runRow, error: runErr } = await client
        .from('processing_runs')
        .insert({
          business_id: payload.businessId,
          upload_id: uploadRow.id,
          gstin_registration_id: payload.gstinRegistrationId || null,
          period: payload.period,
          run_number: 1,
          engine_version: payload.engineVersion,
          rules_version: payload.rulesVersion,
          mapping_template_id: payload.mappingTemplateId || null,
          mapping_template_version: payload.mappingTemplateVersion,
          status: 'completed',
          approval_status: 'pending_review',
          counts_json: payload.countsJson,
          reportable_taxable_paise: payload.reportablePaise.taxable,
          reportable_igst_paise: payload.reportablePaise.igst,
          reportable_cgst_paise: payload.reportablePaise.cgst,
          reportable_sgst_paise: payload.reportablePaise.sgst,
          reportable_utgst_paise: payload.reportablePaise.utgst,
          reportable_cess_paise: payload.reportablePaise.cess,
          reportable_total_tax_paise: payload.reportablePaise.totalTax,
          reportable_invoice_total_paise: payload.reportablePaise.invoiceTotal,
          is_reconciled: payload.isReconciled,
          summaries_json: payload.summariesJson,
          started_by: ctx.user.id
        })
        .select()
        .single();
      if (runErr) throw mapDbError(runErr, 'Could not save processing run.');

      const rowsToInsert = payload.transactions.map((t) => ({
        ...t,
        run_id: runRow.id,
        upload_id: uploadRow.id
      }));

      const { error: txErr } = await client.from('transactions').insert(rowsToInsert);
      if (txErr) throw mapDbError(txErr, 'Could not save transactions.');

      return {
        upload: uploadRow,
        run: runRow,
        supersededUploadId: prevCurrent ? prevCurrent.id : null,
        transactionCount: rowsToInsert.length
      };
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

      const upload = run.uploads || null;
      const { uploads: _ignored, ...runFields } = run;
      return {
        upload,
        run: {
          ...runFields,
          upload_version: upload?.version ?? null,
          file_name: upload?.file_name ?? null
        },
        transactions: txs || []
      };
    },

    async saveTransactionEditAndRevalidation(ctx, payload) {
      const client = db(ctx);
      if (payload.action === 'revert') {
        const { error: deactErr } = await client
          .from('transaction_edits')
          .update({ is_active: false })
          .eq('business_id', payload.businessId)
          .eq('transaction_id', payload.transactionId)
          .eq('is_active', true);
        if (deactErr) throw mapDbError(deactErr, 'Could not deactivate prior edits.');
      }

      const { data: editRecord, error: editErr } = await client
        .from('transaction_edits')
        .insert({
          business_id: payload.businessId,
          run_id: payload.runId,
          transaction_id: payload.transactionId,
          action: payload.action,
          field_name: payload.fieldName,
          before_value: payload.beforeValue,
          after_value: payload.afterValue,
          reason: payload.reason,
          revalidated_result_json: payload.revalidatedResultJson,
          is_active: payload.action === 'edit',
          edited_by: ctx.user.id
        })
        .select()
        .single();
      if (editErr) throw mapDbError(editErr, 'Could not record transaction edit.');

      // Update effective fields only (source_row_json & computed_result_json remain untouched)
      for (const item of payload.updatedTransactions) {
        const { error: txErr } = await client
          .from('transactions')
          .update({
            invoice_date: item.effectiveRow.invoice_date,
            transaction_type: item.effectiveRow.transaction_type,
            hsn_code: item.effectiveRow.hsn_code,
            buyer_gstin: item.effectiveRow.buyer_gstin,
            ship_from_state_code: item.effectiveRow.ship_from_state_code,
            place_of_supply_code: item.effectiveRow.place_of_supply_code,
            gst_rate_bps: item.effectiveRow.gst_rate_bps,
            effective_taxable_paise: item.effectiveRow.effective_taxable_paise,
            effective_igst_paise: item.effectiveRow.effective_igst_paise,
            effective_cgst_paise: item.effectiveRow.effective_cgst_paise,
            effective_sgst_paise: item.effectiveRow.effective_sgst_paise,
            effective_utgst_paise: item.effectiveRow.effective_utgst_paise,
            effective_cess_paise: item.effectiveRow.effective_cess_paise,
            effective_total_tax_paise: item.effectiveRow.effective_total_tax_paise,
            effective_invoice_total_paise: item.effectiveRow.effective_invoice_total_paise,
            effective_status: item.effectiveRow.effective_status,
            effective_category: item.effectiveRow.effective_category,
            is_reportable: item.effectiveRow.is_reportable,
            is_edited: item.isEdited,
            effective_json: {
              ...item.effectiveRow.effective_json,
              id: item.id,
              isEdited: item.isEdited
            }
          })
          .eq('business_id', payload.businessId)
          .eq('id', item.id);
        if (txErr) throw mapDbError(txErr, 'Could not update effective transaction fields.');
      }

      const { data: currentRun } = await client
        .from('processing_runs')
        .select('approval_status')
        .eq('id', payload.runId)
        .single();

      const nextApproval =
        currentRun?.approval_status === 'reviewed'
          ? 'reopened'
          : currentRun?.approval_status || 'pending_review';

      const { data: updatedRun, error: runErr } = await client
        .from('processing_runs')
        .update({
          approval_status: nextApproval,
          counts_json: payload.runSummaryPatch.countsJson,
          reportable_taxable_paise: payload.runSummaryPatch.reportablePaise.taxable,
          reportable_igst_paise: payload.runSummaryPatch.reportablePaise.igst,
          reportable_cgst_paise: payload.runSummaryPatch.reportablePaise.cgst,
          reportable_sgst_paise: payload.runSummaryPatch.reportablePaise.sgst,
          reportable_utgst_paise: payload.runSummaryPatch.reportablePaise.utgst,
          reportable_cess_paise: payload.runSummaryPatch.reportablePaise.cess,
          reportable_total_tax_paise: payload.runSummaryPatch.reportablePaise.totalTax,
          reportable_invoice_total_paise: payload.runSummaryPatch.reportablePaise.invoiceTotal,
          is_reconciled: payload.runSummaryPatch.isReconciled,
          summaries_json: payload.runSummaryPatch.summariesJson
        })
        .eq('business_id', payload.businessId)
        .eq('id', payload.runId)
        .select()
        .single();
      if (runErr) throw mapDbError(runErr, 'Could not update run summaries.');

      const { data: txs } = await client
        .from('transactions')
        .select('*')
        .eq('business_id', payload.businessId)
        .eq('run_id', payload.runId)
        .order('row_index', { ascending: true });

      return { edit: editRecord, run: updatedRun, transactions: txs || [] };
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
      const { data: existingRuns } = await client
        .from('processing_runs')
        .select('run_number')
        .eq('upload_id', payload.uploadId)
        .order('run_number', { ascending: false })
        .limit(1);

      const nextRunNo = (existingRuns?.[0]?.run_number || 0) + 1;
      const { data: runRow, error: rErr } = await client
        .from('processing_runs')
        .insert({
          business_id: payload.businessId,
          upload_id: payload.uploadId,
          gstin_registration_id: payload.gstinRegistrationId || null,
          period: payload.period,
          run_number: nextRunNo,
          engine_version: payload.engineVersion,
          rules_version: payload.rulesVersion,
          mapping_template_id: payload.mappingTemplateId || null,
          mapping_template_version: payload.mappingTemplateVersion,
          status: 'completed',
          approval_status: 'pending_review',
          counts_json: payload.countsJson,
          reportable_taxable_paise: payload.reportablePaise.taxable,
          reportable_igst_paise: payload.reportablePaise.igst,
          reportable_cgst_paise: payload.reportablePaise.cgst,
          reportable_sgst_paise: payload.reportablePaise.sgst,
          reportable_utgst_paise: payload.reportablePaise.utgst,
          reportable_cess_paise: payload.reportablePaise.cess,
          reportable_total_tax_paise: payload.reportablePaise.totalTax,
          reportable_invoice_total_paise: payload.reportablePaise.invoiceTotal,
          is_reconciled: payload.isReconciled,
          summaries_json: payload.summariesJson,
          started_by: ctx.user.id
        })
        .select()
        .single();
      if (rErr) throw mapDbError(rErr, 'Could not create rerun record.');

      const rows = payload.transactions.map((t) => ({
        ...t,
        run_id: runRow.id,
        upload_id: payload.uploadId
      }));
      const { data: txRows, error: tErr } = await client
        .from('transactions')
        .insert(rows)
        .select();
      if (tErr) throw mapDbError(tErr, 'Could not save rerun transactions.');

      return { run: runRow, transactions: txRows || [] };
    },

    async recordExport(ctx, payload) {
      const client = db(ctx);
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

    async createShareLink(ctx, { businessId, runId, tokenHash, expiresAt, maskBuyerPii = true }) {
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
          expires_at: expiresAt,
          mask_buyer_pii: Boolean(maskBuyerPii),
          created_by: ctx.user.id
        })
        .select('id, business_id, run_id, expires_at, revoked_at, revoked_by, mask_buyer_pii, last_accessed_at, access_count, created_by, created_at')
        .single();
      if (error) throw mapDbError(error, 'Could not create CA share link.');
      return data;
    },

    async listShareLinks(ctx, businessId) {
      const client = db(ctx);
      const { data, error } = await client
        .from('share_links')
        .select('id, business_id, run_id, expires_at, revoked_at, revoked_by, mask_buyer_pii, last_accessed_at, access_count, created_by, created_at')
        .eq('business_id', businessId)
        .order('created_at', { ascending: false });
      if (error) throw mapDbError(error, 'Could not load share links.');
      return data || [];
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

    async resolveShareSnapshot(tokenHash) {
      const admin = createAdminSupabaseClient();
      const { data: link, error: linkErr } = await admin
        .from('share_links')
        .select('*')
        .eq('token_hash', tokenHash)
        .maybeSingle();
      if (linkErr) throw mapDbError(linkErr, 'Could not look up share link.');
      if (!link) return null;
      if (link.revoked_at) {
        throw createStoreError(410, 'SHARE_LINK_REVOKED', 'This CA share link has been revoked.');
      }
      if (new Date(link.expires_at).getTime() <= Date.now()) {
        throw createStoreError(410, 'SHARE_LINK_EXPIRED', 'This CA share link has expired.');
      }

      const [{ data: run }, { data: business }, { data: gstins }] = await Promise.all([
        admin.from('processing_runs').select('*, uploads(*)').eq('id', link.run_id).maybeSingle(),
        admin.from('businesses').select('*').eq('id', link.business_id).maybeSingle(),
        admin.from('gstin_registrations').select('*').eq('business_id', link.business_id)
      ]);
      if (!run || !business || run.business_id !== link.business_id) {
        throw createStoreError(404, 'SNAPSHOT_NOT_FOUND', 'Shared run snapshot no longer exists.');
      }
      if (run.approval_status !== 'reviewed') {
        throw createStoreError(
          403,
          'APPROVAL_REQUIRED',
          'This run is no longer in Reviewed state.'
        );
      }

      const now = new Date().toISOString();
      const nextCount = (link.access_count || 0) + 1;
      await admin
        .from('share_links')
        .update({ access_count: nextCount, last_accessed_at: now })
        .eq('id', link.id);

      const [{ data: txs }, { data: rulesRow }] = await Promise.all([
        admin
          .from('transactions')
          .select('*')
          .eq('run_id', run.id)
          .order('row_index', { ascending: true }),
        admin.from('rules_versions').select('*').eq('version_id', run.rules_version).maybeSingle()
      ]);

      await admin.from('audit_log').insert({
        business_id: link.business_id,
        actor_user_id: null,
        actor_role: 'share_link',
        action: 'share_link.accessed',
        entity_type: 'share_link',
        entity_id: link.id,
        metadata_json: {
          runId: run.id,
          period: run.period,
          accessCount: nextCount
        }
      });

      const upload = run.uploads || null;
      const { uploads: _ignored, ...runFields } = run;
      const { token_hash: _hidden, ...publicLink } = {
        ...link,
        access_count: nextCount,
        last_accessed_at: now
      };

      return {
        link: publicLink,
        business,
        gstins: gstins || [],
        upload,
        run: {
          ...runFields,
          upload_version: upload?.version ?? null,
          file_name: upload?.file_name ?? null
        },
        transactions: txs || [],
        rulesVersionRecord: rulesRow || null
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
    }
  };
}
