import crypto from 'node:crypto';
import { buildDefaultRulesSeeds } from '../services/rules/rulesVersioningService.js';
import {
  buildDefaultSystemTemplates,
  buildValidatedTemplateConfig,
  isPlatformAdmin
} from '../services/templates/mappingTemplateService.js';
import {
  AUDIT_GENESIS_HASH,
  computeAuditRowHash,
  verifyAuditChainRows
} from '../services/audit/auditChainService.js';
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

/**
 * In-memory tenant-isolated store mirroring PostgreSQL RLS rules,
 * role matrix checks, storage path prefixes, and append-only audit_log immutability
 * for offline automated tests when no live Postgres instance is configured.
 */
export function createInMemoryRlsStore() {
  const businesses = new Map();
  const gstinRegistrations = new Map();
  const members = new Map();
  const uploads = new Map();
  const processingRuns = new Map();
  const transactions = new Map();
  const transactionEdits = [];
  const exportsList = [];
  const rulesVersions = new Map(
    buildDefaultRulesSeeds().map((r) => [r.version_id, { ...r, created_at: new Date().toISOString() }])
  );
  const mappingTemplates = new Map(
    buildDefaultSystemTemplates().map((t) => [t.id, { ...t, created_at: new Date().toISOString() }])
  );
  const shareLinks = new Map();
  const periodLocks = new Map(); // key: `${businessId}:${period}`
  const retentionSettings = new Map();
  const purgedStorageKeys = new Set();
  const reminderCalendar = new Map(); // Empty by default (admin-editable; never hardcoded!)
  const notificationPrefs = new Map(); // key: `${businessId}:${userId}`
  const savedFilters = new Map();
  const userSessions = new Map(); // key: `${userId}:${sessionKeyHash}`
  const userSessionRevocations = new Map(); // key: userId -> epoch ms
  const auditLog = [];
  const storageObjects = new Map(); // key: `${bucket}/${path}`

  function isBusinessMember(userId, businessId) {
    for (const m of members.values()) {
      if (m.business_id === businessId && m.user_id === userId && m.status === 'active') {
        return true;
      }
    }
    return false;
  }

  function hasBusinessRole(userId, businessId, allowedRoles) {
    for (const m of members.values()) {
      if (
        m.business_id === businessId &&
        m.user_id === userId &&
        m.status === 'active' &&
        allowedRoles.includes(m.role)
      ) {
        return true;
      }
    }
    return false;
  }

  function requireMember(ctx, businessId) {
    if (!isBusinessMember(ctx.user.id, businessId)) {
      throw createStoreError(403, 'FORBIDDEN', 'You do not have access to this business.');
    }
  }

  function requireRole(ctx, businessId, roles) {
    if (!hasBusinessRole(ctx.user.id, businessId, roles)) {
      throw createStoreError(
        403,
        'FORBIDDEN',
        `Requires one of the following roles: ${roles.join(', ')}.`
      );
    }
  }

  function extractBusinessPrefix(storagePath) {
    const firstSlash = String(storagePath || '').indexOf('/');
    return firstSlash > 0 ? storagePath.slice(0, firstSlash) : '';
  }

  function assertPeriodNotClosed(businessId, period) {
    if (!businessId || !period) return;
    const lock = periodLocks.get(`${businessId}:${period}`);
    if (lock?.status === 'closed') {
      throw createStoreError(
        409,
        'PERIOD_LOCKED',
        `Period ${period} is closed for this business. Reopen the period before uploading or editing.`
      );
    }
  }

  function appendChainedAuditRow(entry) {
    let prevHash = AUDIT_GENESIS_HASH;
    for (let i = auditLog.length - 1; i >= 0; i -= 1) {
      if ((auditLog[i].business_id ?? null) === (entry.business_id ?? null)) {
        prevHash = auditLog[i].row_hash;
        break;
      }
    }
    const baseRow = {
      id: auditLog.length + 1,
      business_id: entry.business_id ?? null,
      actor_user_id: entry.actor_user_id ?? null,
      actor_role: entry.actor_role ?? null,
      action: entry.action,
      entity_type: entry.entity_type,
      entity_id: String(entry.entity_id),
      metadata_json: entry.metadata_json || {},
      created_at: entry.created_at || new Date().toISOString(),
      prev_hash: prevHash
    };
    baseRow.row_hash = computeAuditRowHash(prevHash, baseRow);
    auditLog.push(baseRow);
    return baseRow;
  }

  return {
    // Expose helper for tests to verify storage object isolation
    _storageObjects: storageObjects,

    // Test-only helper to inspect stored transaction rows at rest (before decryption)
    _getRawTransactionsForTest(runId) {
      return Array.from(transactions.values())
        .filter((t) => t.run_id === runId)
        .sort((a, b) => a.row_index - b.row_index);
    },

    // Test-only helper to simulate unauthorized raw DB tampering on an audit row
    _tamperAuditRowForTest(auditRowId, patch) {
      const target = auditLog.find((r) => r.id === auditRowId);
      if (!target) return false;
      Object.assign(target, patch);
      return true;
    },

    async listUserMemberships(ctx) {
      const list = [];
      for (const m of members.values()) {
        if (m.user_id === ctx.user.id && m.status === 'active') {
          const biz = businesses.get(m.business_id);
          if (biz) {
            list.push({ ...m, businesses: { ...biz } });
          }
        }
      }
      return list;
    },

    async getMembership(ctx, businessId) {
      for (const m of members.values()) {
        if (m.business_id === businessId && m.user_id === ctx.user.id && m.status === 'active') {
          return { ...m };
        }
      }
      return null;
    },

    async createBusinessWithOwner(ctx, { legalName, tradeName, gstins }) {
      const bizId = crypto.randomUUID();
      const now = new Date().toISOString();
      const primaryStateCode = (gstins.find((g) => g.isPrimary) || gstins[0]).gstin.slice(0, 2);

      const business = {
        id: bizId,
        legal_name: legalName,
        trade_name: tradeName || null,
        primary_state_code: primaryStateCode,
        created_by: ctx.user.id,
        created_at: now,
        updated_at: now
      };
      businesses.set(bizId, business);

      const memId = crypto.randomUUID();
      const membership = {
        id: memId,
        business_id: bizId,
        user_id: ctx.user.id,
        invited_email: ctx.user.email.toLowerCase(),
        role: 'owner',
        status: 'active',
        invited_by: ctx.user.id,
        created_at: now,
        accepted_at: now
      };
      members.set(memId, membership);

      const hasExplicitPrimary = gstins.some((g) => g.isPrimary);
      const createdGstins = gstins.map((g, idx) => {
        const gId = crypto.randomUUID();
        const row = {
          id: gId,
          business_id: bizId,
          gstin: g.gstin,
          state_code: g.gstin.slice(0, 2),
          registration_type: g.registrationType || 'REGULAR',
          label: g.label || null,
          is_primary: hasExplicitPrimary ? Boolean(g.isPrimary) : idx === 0,
          is_active: true,
          created_by: ctx.user.id,
          created_at: now
        };
        gstinRegistrations.set(gId, row);
        return row;
      });

      return { business, membership, gstins: createdGstins };
    },

    async getBusinessBundle(ctx, businessId) {
      if (!isBusinessMember(ctx.user.id, businessId)) {
        return null;
      }
      const business = businesses.get(businessId);
      if (!business) return null;

      const gstins = Array.from(gstinRegistrations.values()).filter(
        (g) => g.business_id === businessId
      );
      const bizMembers = Array.from(members.values()).filter(
        (m) => m.business_id === businessId
      );
      return { business: { ...business }, gstins, members: bizMembers };
    },

    async addGstin(ctx, businessId, gstinInput) {
      requireRole(ctx, businessId, ['owner']);
      for (const existing of gstinRegistrations.values()) {
        if (existing.business_id === businessId && existing.gstin === gstinInput.gstin) {
          throw createStoreError(409, 'CONFLICT', 'GSTIN is already registered for this business.');
        }
      }
      const id = crypto.randomUUID();
      const row = {
        id,
        business_id: businessId,
        gstin: gstinInput.gstin,
        state_code: gstinInput.gstin.slice(0, 2),
        registration_type: gstinInput.registrationType || 'REGULAR',
        label: gstinInput.label || null,
        is_primary: Boolean(gstinInput.isPrimary),
        is_active: true,
        created_by: ctx.user.id,
        created_at: new Date().toISOString()
      };
      gstinRegistrations.set(id, row);
      return row;
    },

    async inviteMember(ctx, businessId, { email, role, userId = null }) {
      requireRole(ctx, businessId, ['owner']);
      const normalizedEmail = email.toLowerCase();
      for (const existing of members.values()) {
        if (existing.business_id === businessId && existing.invited_email === normalizedEmail) {
          throw createStoreError(409, 'CONFLICT', 'Member with this email already exists.');
        }
      }
      const id = crypto.randomUUID();
      const row = {
        id,
        business_id: businessId,
        user_id: userId,
        invited_email: normalizedEmail,
        role,
        status: userId ? 'active' : 'invited',
        invited_by: ctx.user.id,
        created_at: new Date().toISOString(),
        accepted_at: userId ? new Date().toISOString() : null
      };
      members.set(id, row);
      return row;
    },

    async updateMember(ctx, businessId, memberId, patch) {
      requireRole(ctx, businessId, ['owner']);
      const existing = members.get(memberId);
      if (!existing || existing.business_id !== businessId) return null;

      const nextRole = patch.role ?? existing.role;
      const nextStatus = patch.status ?? existing.status;

      if (
        existing.role === 'owner' &&
        existing.status === 'active' &&
        (nextRole !== 'owner' || nextStatus !== 'active')
      ) {
        const otherOwners = Array.from(members.values()).filter(
          (m) =>
            m.business_id === businessId &&
            m.id !== memberId &&
            m.role === 'owner' &&
            m.status === 'active'
        );
        if (otherOwners.length === 0) {
          throw createStoreError(
            400,
            'LAST_OWNER_PROTECTED',
            'Cannot remove or demote the last active owner of a business.'
          );
        }
      }

      const updated = { ...existing, role: nextRole, status: nextStatus };
      members.set(memberId, updated);
      return updated;
    },

    async appendAuditLog(ctx, entry) {
      requireMember(ctx, entry.businessId);
      const row = appendChainedAuditRow({
        business_id: entry.businessId,
        actor_user_id: entry.actorUserId,
        actor_role: entry.actorRole,
        action: entry.action,
        entity_type: entry.entityType,
        entity_id: entry.entityId,
        metadata_json: entry.metadata || {},
        created_at: new Date().toISOString()
      });
      return Object.freeze({ ...row });
    },

    async listAuditLog(ctx, businessId) {
      requireMember(ctx, businessId);
      return auditLog
        .filter((e) => e.business_id === businessId)
        .slice()
        .reverse();
    },

    async verifyAuditLogChain(ctx, businessId) {
      requireMember(ctx, businessId);
      const rows = auditLog.filter((e) => e.business_id === businessId);
      return verifyAuditChainRows(rows);
    },

    async listBusinessesForAuditVerification() {
      const ids = new Set();
      for (const b of businesses.keys()) ids.add(b);
      for (const a of auditLog) {
        if (a.business_id) ids.add(a.business_id);
      }
      return Array.from(ids);
    },

    async verifyAuditLogChainAsSystem(businessId) {
      const rows = auditLog.filter((e) => e.business_id === businessId);
      return verifyAuditChainRows(rows);
    },

    async updateAuditLog() {
      throw createStoreError(
        403,
        'AUDIT_LOG_IMMUTABLE',
        'audit_log is append-only; UPDATE and DELETE are forbidden'
      );
    },

    async deleteAuditLog() {
      throw createStoreError(
        403,
        'AUDIT_LOG_IMMUTABLE',
        'audit_log is append-only; UPDATE and DELETE are forbidden'
      );
    },

    async createSignedUploadUrl(ctx, businessId, { fileName, period }) {
      requireRole(ctx, businessId, ['owner', 'staff']);
      const uploadId = crypto.randomUUID();
      const storagePath = `${businessId}/${period}/${uploadId}-${fileName}`;
      storageObjects.set(`gstflow-uploads/${storagePath}`, { businessId, createdAt: Date.now() });
      const token = crypto.randomBytes(16).toString('hex');
      return {
        bucket: 'gstflow-uploads',
        storagePath,
        signedUrl: `https://storage.local/signed-upload/gstflow-uploads/${storagePath}?token=${token}&expiresIn=120`,
        token
      };
    },

    async createSignedDownloadUrl(ctx, businessId, { bucket, storagePath, runId = null }) {
      requireMember(ctx, businessId);
      const prefix = extractBusinessPrefix(storagePath);
      if (prefix !== businessId) {
        throw createStoreError(
          403,
          'FORBIDDEN_STORAGE_PATH',
          'Storage path does not belong to this business.'
        );
      }
      const key = `${bucket}/${storagePath}`;
      if (
        purgedStorageKeys.has(key) ||
        (runId && !processingRuns.has(runId)) ||
        (bucket === 'gstflow-exports' && !storageObjects.has(key))
      ) {
        throw createStoreError(
          404,
          'OBJECT_NOT_FOUND',
          'Requested file or run has been deleted by retention or deletion policy.'
        );
      }
      const token = crypto.randomBytes(16).toString('hex');
      return {
        bucket,
        storagePath,
        signedUrl: `https://storage.local/signed-download/${bucket}/${storagePath}?token=${token}&expiresIn=120`,
        expiresInSeconds: 120
      };
    },

    async findUploadByHash(ctx, { businessId, gstinRegistrationId = null, period, fileHash }) {
      requireMember(ctx, businessId);
      const gstinKey = gstinRegistrationId || null;
      for (const u of uploads.values()) {
        if (
          u.business_id === businessId &&
          (u.gstin_registration_id || null) === gstinKey &&
          u.period === period &&
          u.file_hash === fileHash &&
          u.status !== 'deleted'
        ) {
          return { ...u };
        }
      }
      return null;
    },

    async persistUploadAndRun(ctx, payload) {
      requireRole(ctx, payload.businessId, ['owner', 'staff']);
      assertPeriodNotClosed(payload.businessId, payload.period);
      const gstinKey = payload.gstinRegistrationId || null;

      // Mirror uq_uploads_no_duplicate_hash
      for (const u of uploads.values()) {
        if (
          u.business_id === payload.businessId &&
          (u.gstin_registration_id || null) === gstinKey &&
          u.period === payload.period &&
          u.file_hash === payload.fileHash &&
          u.status !== 'deleted'
        ) {
          throw createStoreError(
            409,
            'DUPLICATE_FILE_UPLOAD',
            `This exact file has already been uploaded for period ${payload.period} (version ${u.version}).`
          );
        }
      }

      let maxVersion = 0;
      let prevCurrent = null;
      for (const u of uploads.values()) {
        if (
          u.business_id === payload.businessId &&
          (u.gstin_registration_id || null) === gstinKey &&
          u.period === payload.period
        ) {
          if (u.version > maxVersion) maxVersion = u.version;
          if (u.is_current && u.status !== 'deleted') {
            prevCurrent = u;
          }
        }
      }

      const now = new Date().toISOString();
      if (prevCurrent) {
        uploads.set(prevCurrent.id, {
          ...prevCurrent,
          is_current: false,
          status: 'superseded'
        });
      }

      const uploadId = crypto.randomUUID();
      const uploadRow = {
        id: uploadId,
        business_id: payload.businessId,
        gstin_registration_id: gstinKey,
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
        uploaded_by: ctx.user.id,
        uploaded_by_email: ctx.user.email,
        created_at: now
      };
      uploads.set(uploadId, uploadRow);
      if (payload.storagePath) {
        const upKey = `gstflow-uploads/${payload.storagePath}`;
        purgedStorageKeys.delete(upKey);
        storageObjects.set(upKey, { businessId: payload.businessId, createdAt: Date.now() });
      }

      const runId = crypto.randomUUID();
      const runRow = {
        id: runId,
        business_id: payload.businessId,
        upload_id: uploadId,
        gstin_registration_id: gstinKey,
        period: payload.period,
        run_number: 1,
        engine_version: payload.engineVersion,
        rules_version: payload.rulesVersion,
        mapping_template_id: payload.mappingTemplateId || null,
        mapping_template_version: payload.mappingTemplateVersion,
        status: 'completed',
        approval_status: 'pending_review',
        reviewed_by: null,
        reviewed_at: null,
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
        started_by: ctx.user.id,
        created_at: now
      };
      processingRuns.set(runId, runRow);

      // Mirror uq_transactions_unique_active_line
      const activeLineKeys = new Set();
      const insertedTxRows = [];
      for (const txRow of payload.transactions) {
        if (
          txRow.invoice_number !== '' &&
          txRow.transaction_type !== 'CANCELLED' &&
          txRow.effective_status !== 'ERROR'
        ) {
          const uniqueKey = [
            payload.businessId,
            gstinKey || 'NONE',
            payload.period,
            runId,
            String(txRow.invoice_number).trim().toUpperCase(),
            txRow.transaction_type,
            txRow.hsn_code,
            String(txRow.sku || '').trim().toUpperCase(),
            txRow.effective_taxable_paise
          ].join('|');

          if (activeLineKeys.has(uniqueKey)) {
            uploads.delete(uploadId);
            processingRuns.delete(runId);
            if (prevCurrent) {
              uploads.set(prevCurrent.id, prevCurrent);
            }
            throw createStoreError(
              409,
              'DUPLICATE_ACTIVE_INVOICE_LINE',
              `Duplicate active invoice line detected for "${txRow.invoice_number}".`
            );
          }
          activeLineKeys.add(uniqueKey);
        }

        const txId = crypto.randomUUID();
        const encryptedTx = encryptTransactionRowPii(txRow);
        const stored = {
          ...encryptedTx,
          id: txId,
          run_id: runId,
          upload_id: uploadId,
          created_at: now
        };
        transactions.set(txId, stored);
        insertedTxRows.push(stored);
      }

      return {
        upload: { ...uploadRow },
        run: { ...runRow },
        supersededUploadId: prevCurrent ? prevCurrent.id : null,
        transactionCount: insertedTxRows.length
      };
    },

    async listHistory(ctx, businessId) {
      requireMember(ctx, businessId);
      const runsByUpload = new Map();
      for (const r of processingRuns.values()) {
        if (r.business_id === businessId) {
          runsByUpload.set(r.upload_id, r);
        }
      }

      const history = [];
      for (const u of uploads.values()) {
        if (u.business_id === businessId && u.status !== 'deleted') {
          const run = runsByUpload.get(u.id) || null;
          history.push({
            upload: { ...u },
            run: run
              ? {
                  ...run,
                  upload_version: u.version,
                  file_name: u.file_name
                }
              : null
          });
        }
      }

      return history.sort((a, b) => {
        if (a.upload.period !== b.upload.period) {
          return b.upload.period.localeCompare(a.upload.period);
        }
        return b.upload.version - a.upload.version;
      });
    },

    async getRunWithTransactions(ctx, businessId, runId) {
      requireMember(ctx, businessId);
      const run = processingRuns.get(runId);
      if (!run || run.business_id !== businessId) {
        return null;
      }
      const upload = uploads.get(run.upload_id) || null;
      const runTxs = Array.from(transactions.values())
        .filter((t) => t.run_id === runId && t.business_id === businessId)
        .sort((a, b) => a.row_index - b.row_index)
        .map((t) => decryptTransactionRowPii(t));

      return {
        upload: upload ? { ...upload } : null,
        run: {
          ...run,
          upload_version: upload?.version ?? null,
          file_name: upload?.file_name ?? null
        },
        transactions: runTxs
      };
    },

    async findTransactionsByBuyerGstin(ctx, businessId, runId, buyerGstinQuery) {
      requireMember(ctx, businessId);
      const normalized = String(buyerGstinQuery || '').trim().toUpperCase();
      const cryptoCfg = resolvePiiCryptoConfig();
      const targetHash = computeBlindIndexHash(normalized, cryptoCfg);

      return Array.from(transactions.values())
        .filter((t) => {
          if (t.business_id !== businessId || t.run_id !== runId) return false;
          if (targetHash && t.buyer_gstin_hash) {
            return t.buyer_gstin_hash === targetHash;
          }
          return String(t.buyer_gstin || '').toUpperCase() === normalized;
        })
        .sort((a, b) => a.row_index - b.row_index)
        .map((t) => decryptTransactionRowPii(t, cryptoCfg));
    },

    async saveTransactionEditAndRevalidation(ctx, payload) {
      requireRole(ctx, payload.businessId, ['owner', 'staff']);
      const run = processingRuns.get(payload.runId);
      if (!run || run.business_id !== payload.businessId) {
        throw createStoreError(404, 'RUN_NOT_FOUND', 'Processing run not found.');
      }
      assertPeriodNotClosed(payload.businessId, run.period);

      const now = new Date().toISOString();

      if (payload.action === 'revert') {
        for (const existingEdit of transactionEdits) {
          if (existingEdit.transaction_id === payload.transactionId && existingEdit.is_active) {
            existingEdit.is_active = false;
          }
        }
      }

      const editRecord = {
        id: crypto.randomUUID(),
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
        edited_by: ctx.user.id,
        created_at: now
      };
      transactionEdits.push(editRecord);

      const updatedTxs = [];
      for (const item of payload.updatedTransactions) {
        const orig = transactions.get(item.id);
        if (!orig) continue;
        // source_row_json and computed_result_json remain strictly immutable
        const updated = encryptTransactionRowPii({
          ...orig,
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
            id: orig.id,
            isEdited: item.isEdited
          }
        });
        transactions.set(orig.id, updated);
        updatedTxs.push(decryptTransactionRowPii(updated));
      }

      const nextApproval =
        run.approval_status === 'reviewed' ? 'reopened' : run.approval_status;

      const updatedRun = {
        ...run,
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
      };
      processingRuns.set(run.id, updatedRun);

      return {
        edit: editRecord,
        run: updatedRun,
        transactions: updatedTxs.sort((a, b) => a.row_index - b.row_index)
      };
    },

    async listTransactionEdits(ctx, businessId, transactionId) {
      requireMember(ctx, businessId);
      return transactionEdits
        .filter((e) => e.business_id === businessId && e.transaction_id === transactionId)
        .slice()
        .reverse();
    },

    async listRulesVersions() {
      return Array.from(rulesVersions.values());
    },

    async getRulesVersion(_ctx, versionId) {
      const rule = rulesVersions.get(versionId);
      return rule ? { ...rule } : null;
    },

    async createRulesVersion(ctx, payload) {
      if (!isPlatformAdmin(ctx?.user)) {
        throw createStoreError(
          403,
          'FORBIDDEN',
          'Only platform admins can create tax rules versions.'
        );
      }
      if (rulesVersions.has(payload.versionId)) {
        throw createStoreError(
          409,
          'DUPLICATE_RULES_VERSION',
          `Rules version "${payload.versionId}" already exists. Rules versions are immutable.`
        );
      }
      const row = {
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
        created_by: ctx?.user?.id || null,
        created_at: new Date().toISOString()
      };
      rulesVersions.set(row.version_id, row);
      return { ...row };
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

    async updateTransactionImmutableFieldsForTest(ctx, businessId, transactionId) {
      requireRole(ctx, businessId, ['owner']);
      const tx = transactions.get(transactionId);
      if (!tx || tx.business_id !== businessId) return null;
      throw createStoreError(
        403,
        'SOURCE_IMMUTABLE',
        'transactions.source_row_json and computed_result_json are immutable.'
      );
    },

    async updateReviewedRunSummaryForTest(ctx, businessId, runId) {
      requireRole(ctx, businessId, ['owner']);
      const run = processingRuns.get(runId);
      if (!run || run.business_id !== businessId) return null;
      if (run.approval_status === 'reviewed') {
        throw createStoreError(
          409,
          'REVIEWED_RUN_LOCKED',
          'Reviewed processing run summaries are locked until reopened.'
        );
      }
      return { ...run };
    },

    async reopenRun(ctx, businessId, runId) {
      requireRole(ctx, businessId, ['owner']);
      const run = processingRuns.get(runId);
      if (!run || run.business_id !== businessId) return null;
      if (run.approval_status !== 'reviewed') {
        throw createStoreError(
          409,
          'INVALID_STATE',
          'Only a Reviewed processing run can be reopened.'
        );
      }
      const updated = {
        ...run,
        approval_status: 'reopened'
      };
      processingRuns.set(runId, updated);
      return { ...updated };
    },

    async listPeriodLocks(ctx, businessId) {
      requireMember(ctx, businessId);
      return Array.from(periodLocks.values())
        .filter((l) => l.business_id === businessId)
        .sort((a, b) => String(b.period).localeCompare(String(a.period)))
        .map((l) => ({ ...l }));
    },

    async getPeriodLock(ctx, businessId, period) {
      requireMember(ctx, businessId);
      const lock = periodLocks.get(`${businessId}:${period}`);
      return lock ? { ...lock } : null;
    },

    async closePeriod(ctx, businessId, period, { reason = '' } = {}) {
      requireRole(ctx, businessId, ['owner']);
      const key = `${businessId}:${period}`;
      const existing = periodLocks.get(key);
      const now = new Date().toISOString();
      const row = {
        id: existing?.id || crypto.randomUUID(),
        business_id: businessId,
        period,
        status: 'closed',
        closed_by: ctx.user.id,
        closed_at: now,
        reopened_by: existing?.reopened_by || null,
        reopened_at: existing?.reopened_at || null,
        reason: String(reason || '').trim(),
        updated_at: now
      };
      periodLocks.set(key, row);
      return { ...row };
    },

    async reopenPeriod(ctx, businessId, period, { reason }) {
      requireRole(ctx, businessId, ['owner']);
      const key = `${businessId}:${period}`;
      const existing = periodLocks.get(key);
      if (!existing || existing.status !== 'closed') {
        throw createStoreError(409, 'PERIOD_NOT_CLOSED', `Period ${period} is not currently closed.`);
      }
      const now = new Date().toISOString();
      const updated = {
        ...existing,
        status: 'reopened',
        reopened_by: ctx.user.id,
        reopened_at: now,
        reason: String(reason || '').trim(),
        updated_at: now
      };
      periodLocks.set(key, updated);
      return { ...updated };
    },

    async markRunReviewed(ctx, businessId, runId) {
      requireRole(ctx, businessId, ['owner']);
      const run = processingRuns.get(runId);
      if (!run || run.business_id !== businessId) return null;
      const updated = {
        ...run,
        approval_status: 'reviewed',
        reviewed_by: ctx.user.id,
        reviewed_at: new Date().toISOString()
      };
      processingRuns.set(runId, updated);
      return { ...updated };
    },

    async createRerunSnapshot(ctx, payload) {
      requireRole(ctx, payload.businessId, ['owner', 'staff']);
      assertPeriodNotClosed(payload.businessId, payload.period);
      let maxRunNo = 0;
      for (const r of processingRuns.values()) {
        if (r.upload_id === payload.uploadId && r.run_number > maxRunNo) {
          maxRunNo = r.run_number;
        }
      }
      const now = new Date().toISOString();
      const runId = crypto.randomUUID();
      const runRow = {
        id: runId,
        business_id: payload.businessId,
        upload_id: payload.uploadId,
        gstin_registration_id: payload.gstinRegistrationId || null,
        period: payload.period,
        run_number: maxRunNo + 1,
        engine_version: payload.engineVersion,
        rules_version: payload.rulesVersion,
        mapping_template_id: payload.mappingTemplateId || null,
        mapping_template_version: payload.mappingTemplateVersion,
        status: 'completed',
        approval_status: 'pending_review',
        reviewed_by: null,
        reviewed_at: null,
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
        started_by: ctx.user.id,
        created_at: now
      };
      processingRuns.set(runId, runRow);

      const storedTxs = payload.transactions.map((t) => {
        const id = crypto.randomUUID();
        const encryptedTx = encryptTransactionRowPii(t);
        const row = { ...encryptedTx, id, run_id: runId, upload_id: payload.uploadId, created_at: now };
        transactions.set(id, row);
        return decryptTransactionRowPii(row);
      });

      return { run: { ...runRow }, transactions: storedTxs };
    },

    async uploadExportObject(ctx, { businessId, storagePath, buffer, contentType, runId = null }) {
      const membership = await this.getMembership(ctx, businessId);
      if (!membership) {
        throw createStoreError(403, 'FORBIDDEN', 'You do not have access to this business.');
      }
      const prefix = extractBusinessPrefix(storagePath);
      if (prefix !== businessId) {
        throw createStoreError(
          403,
          'FORBIDDEN_STORAGE_PATH',
          'Storage path does not belong to this business.'
        );
      }
      if (membership.role === 'ca_readonly') {
        const run = runId ? processingRuns.get(runId) : null;
        if (!run || run.business_id !== businessId || run.approval_status !== 'reviewed') {
          throw createStoreError(
            409,
            'APPROVAL_REQUIRED',
            'CA can export only Reviewed (approved) runs.'
          );
        }
      }
      const expKey = `gstflow-exports/${storagePath}`;
      purgedStorageKeys.delete(expKey);
      storageObjects.set(expKey, {
        businessId,
        runId,
        contentType: contentType || 'application/octet-stream',
        buffer: Buffer.isBuffer(buffer) ? Buffer.from(buffer) : Buffer.from(buffer || ''),
        createdAt: Date.now()
      });
      return { bucket: 'gstflow-exports', storagePath };
    },

    async recordExport(ctx, payload) {
      requireMember(ctx, payload.businessId);
      const row = {
        id: crypto.randomUUID(),
        business_id: payload.businessId,
        run_id: payload.runId,
        export_type: payload.exportType || 'excel_prep',
        period: payload.period,
        engine_version: payload.engineVersion,
        rules_version: payload.rulesVersion,
        checksum: payload.checksum,
        storage_path: payload.storagePath || null,
        created_by: ctx.user.id,
        created_by_email: ctx.user.email,
        created_at: payload.createdAt || new Date().toISOString()
      };
      exportsList.push(row);
      if (row.storage_path) {
        const expKey = `gstflow-exports/${row.storage_path}`;
        purgedStorageKeys.delete(expKey);
        const existingObj = storageObjects.get(expKey);
        storageObjects.set(expKey, {
          businessId: payload.businessId,
          runId: payload.runId,
          contentType: existingObj?.contentType || 'application/octet-stream',
          buffer: existingObj?.buffer || (payload.buffer ? Buffer.from(payload.buffer) : null),
          createdAt: existingObj?.createdAt || Date.now()
        });
      }
      return { ...row };
    },

    async getExportById(ctx, businessId, exportId) {
      const membership = await this.getMembership(ctx, businessId);
      if (!membership) {
        throw createStoreError(403, 'FORBIDDEN', 'You do not have access to this business.');
      }
      const found = exportsList.find((e) => e.business_id === businessId && e.id === exportId);
      if (!found) return null;
      if (membership.role === 'ca_readonly') {
        const run = processingRuns.get(found.run_id);
        if (run?.approval_status !== 'reviewed') {
          return null;
        }
      }
      return { ...found };
    },

    async listExports(ctx, businessId) {
      const membership = await this.getMembership(ctx, businessId);
      if (!membership) {
        throw createStoreError(403, 'FORBIDDEN', 'You do not have access to this business.');
      }
      return exportsList
        .filter((e) => {
          if (e.business_id !== businessId) return false;
          if (membership.role === 'ca_readonly') {
            const run = processingRuns.get(e.run_id);
            return run?.approval_status === 'reviewed';
          }
          return true;
        })
        .slice()
        .reverse();
    },

    async listMappingTemplates(ctx, businessId = null) {
      if (businessId) {
        requireMember(ctx, businessId);
      }
      return Array.from(mappingTemplates.values())
        .filter((t) => {
          if (t.is_system) return true;
          if (businessId && t.business_id === businessId) return true;
          if (!businessId && t.business_id && isBusinessMember(ctx.user.id, t.business_id)) {
            return true;
          }
          return false;
        })
        .sort((a, b) => {
          if (a.template_key !== b.template_key) return a.template_key.localeCompare(b.template_key);
          return b.version - a.version;
        })
        .map((t) => ({ ...t }));
    },

    async getMappingTemplate(ctx, templateId) {
      const tpl = mappingTemplates.get(templateId);
      if (!tpl) return null;
      if (!tpl.is_system) {
        if (!tpl.business_id || !isBusinessMember(ctx.user.id, tpl.business_id)) {
          throw createStoreError(403, 'FORBIDDEN', 'You do not have access to this mapping template.');
        }
      }
      return { ...tpl };
    },

    async createMappingTemplateVersion(ctx, payload) {
      const targetIsSystem = Boolean(payload.isSystem) || !payload.businessId;
      if (targetIsSystem) {
        if (!isPlatformAdmin(ctx.user)) {
          throw createStoreError(
            403,
            'FORBIDDEN',
            'Only platform admins can create or update system mapping templates.'
          );
        }
      } else {
        const isBizOwner = hasBusinessRole(ctx.user.id, payload.businessId, ['owner']);
        if (!isBizOwner && !isPlatformAdmin(ctx.user)) {
          throw createStoreError(
            403,
            'FORBIDDEN',
            'Only business admins (owners) or platform admins can create or edit mapping templates.'
          );
        }
      }

      const businessScope = targetIsSystem ? null : payload.businessId;
      const existingVersions = Array.from(mappingTemplates.values()).filter(
        (t) =>
          t.template_key === payload.templateKey &&
          (t.business_id || null) === (businessScope || null)
      );
      const maxVersion = existingVersions.reduce((m, t) => Math.max(m, t.version), 0);
      const nextVersion = maxVersion + 1;

      const configJson = buildValidatedTemplateConfig(payload, nextVersion);
      const id = crypto.randomUUID();
      const row = {
        id,
        marketplace: payload.marketplace,
        template_key: payload.templateKey,
        version: nextVersion,
        display_name: payload.displayName,
        is_system: targetIsSystem,
        business_id: businessScope,
        config_json: configJson,
        is_active: true,
        created_by: ctx.user.id,
        created_at: new Date().toISOString()
      };
      mappingTemplates.set(id, row);
      return { ...row };
    },

    async acceptPendingInvites(ctx) {
      const normalizedEmail = String(ctx.user?.email || '').trim().toLowerCase();
      if (!normalizedEmail) return [];
      const accepted = [];
      const now = new Date().toISOString();
      for (const [id, m] of members.entries()) {
        if (m.status === 'invited' && !m.user_id && m.invited_email === normalizedEmail) {
          const updated = {
            ...m,
            user_id: ctx.user.id,
            status: 'active',
            accepted_at: now
          };
          members.set(id, updated);
          accepted.push({ ...updated });
        }
      }
      return accepted;
    },

    async createShareLink(
      ctx,
      { businessId, runId, tokenHash, expiresAt, maskBuyerPii = true, passcodeHash = null }
    ) {
      requireRole(ctx, businessId, ['owner']);
      const run = processingRuns.get(runId);
      if (!run || run.business_id !== businessId) {
        throw createStoreError(404, 'RUN_NOT_FOUND', 'Processing run not found.');
      }
      if (run.approval_status !== 'reviewed') {
        throw createStoreError(
          409,
          'APPROVAL_REQUIRED',
          'Only a Reviewed (approved) run can be shared with a CA.'
        );
      }

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const row = {
        id,
        business_id: businessId,
        run_id: runId,
        token_hash: tokenHash,
        passcode_hash: passcodeHash || null,
        has_passcode: Boolean(passcodeHash),
        expires_at: expiresAt,
        revoked_at: null,
        revoked_by: null,
        mask_buyer_pii: Boolean(maskBuyerPii),
        last_accessed_at: null,
        access_count: 0,
        created_by: ctx.user.id,
        created_at: now
      };
      shareLinks.set(id, row);
      const { token_hash: _hidden, passcode_hash: _hiddenPass, ...publicRow } = row;
      return publicRow;
    },

    async listShareLinks(ctx, businessId) {
      requireRole(ctx, businessId, ['owner']);
      return Array.from(shareLinks.values())
        .filter((l) => l.business_id === businessId)
        .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
        .map(({ token_hash: _hidden, passcode_hash: _hiddenPass, ...rest }) => ({
          ...rest,
          has_passcode: Boolean(rest.has_passcode)
        }));
    },

    async revokeShareLink(ctx, businessId, linkId) {
      requireRole(ctx, businessId, ['owner']);
      const existing = shareLinks.get(linkId);
      if (!existing || existing.business_id !== businessId) return null;
      const updated = {
        ...existing,
        revoked_at: existing.revoked_at || new Date().toISOString(),
        revoked_by: existing.revoked_by || ctx.user.id
      };
      shareLinks.set(linkId, updated);
      const { token_hash: _hidden, passcode_hash: _hiddenPass, ...publicRow } = updated;
      return publicRow;
    },

    async resolveShareSnapshot(tokenHash, { passcode = '', ipHash = null, userAgentHash = null } = {}) {
      let found = null;
      for (const link of shareLinks.values()) {
        if (link.token_hash === tokenHash) {
          found = link;
          break;
        }
      }
      if (!found) return null;
      if (found.revoked_at) {
        throw createStoreError(410, 'SHARE_LINK_REVOKED', 'This CA share link has been revoked.');
      }
      if (new Date(found.expires_at).getTime() <= Date.now()) {
        throw createStoreError(410, 'SHARE_LINK_EXPIRED', 'This CA share link has expired.');
      }

      const run = processingRuns.get(found.run_id);
      const business = businesses.get(found.business_id);
      if (!run || !business || run.business_id !== found.business_id) {
        throw createStoreError(404, 'SHARE_LINK_NOT_FOUND', 'Share link not found or unavailable.');
      }
      if (run.approval_status !== 'reviewed') {
        throw createStoreError(
          403,
          'APPROVAL_REQUIRED',
          'This run is no longer in Reviewed state (edited or reopened). Share link access paused until owner re-approves.'
        );
      }

      if (found.passcode_hash) {
        if (!passcode) {
          throw createStoreError(
            401,
            'PASSCODE_REQUIRED',
            'This CA share link requires an owner-set passcode.'
          );
        }
        if (!verifySharePasscode(passcode, found.passcode_hash)) {
          throw createStoreError(403, 'INVALID_PASSCODE', 'Incorrect share passcode.');
        }
      }

      const now = new Date().toISOString();
      const updatedLink = {
        ...found,
        access_count: (found.access_count || 0) + 1,
        last_accessed_at: now
      };
      shareLinks.set(found.id, updatedLink);

      const upload = uploads.get(run.upload_id) || null;
      const gstins = Array.from(gstinRegistrations.values()).filter(
        (g) => g.business_id === found.business_id
      );
      const runTransactions = Array.from(transactions.values())
        .filter((t) => t.run_id === run.id)
        .sort((a, b) => a.row_index - b.row_index)
        .map((t) => decryptTransactionRowPii(t));
      const rulesVersionRecord = rulesVersions.get(run.rules_version) || null;

      appendChainedAuditRow({
        business_id: found.business_id,
        actor_user_id: null,
        actor_role: 'share_link',
        action: 'share_link.accessed',
        entity_type: 'share_link',
        entity_id: found.id,
        metadata_json: {
          runId: run.id,
          period: run.period,
          accessCount: updatedLink.access_count,
          ipHash: ipHash || null,
          userAgentHash: userAgentHash || null
        },
        created_at: now
      });

      const { token_hash: _hidden, passcode_hash: _hiddenPass, ...publicLink } = updatedLink;
      return {
        link: publicLink,
        business: { ...business },
        gstins,
        upload: upload ? { ...upload } : null,
        run: {
          ...run,
          upload_version: upload?.version ?? null,
          file_name: upload?.file_name ?? null
        },
        transactions: runTransactions,
        rulesVersionRecord: rulesVersionRecord ? { ...rulesVersionRecord } : null
      };
    },

    async getRetentionSettings(ctx, businessId) {
      requireMember(ctx, businessId);
      const existing = retentionSettings.get(businessId);
      if (existing) return { ...existing };
      return {
        business_id: businessId,
        retention_days: 365,
        auto_delete_enabled: false,
        updated_by: null,
        updated_at: null
      };
    },

    async upsertRetentionSettings(ctx, businessId, { retentionDays, autoDeleteEnabled }) {
      requireRole(ctx, businessId, ['owner']);
      const row = {
        business_id: businessId,
        retention_days: retentionDays,
        auto_delete_enabled: Boolean(autoDeleteEnabled),
        updated_by: ctx.user.id,
        updated_at: new Date().toISOString()
      };
      retentionSettings.set(businessId, row);
      return { ...row };
    },

    async listEnabledRetentionSettings() {
      return Array.from(retentionSettings.values())
        .filter((r) => r.auto_delete_enabled)
        .map((r) => ({ ...r }));
    },

    async purgeExpiredBusinessData({ businessId, cutoffIso, retentionDays }) {
      const cutoffMs = new Date(cutoffIso).getTime();
      const targetUploadIds = new Set();
      let filesDeleted = 0;

      for (const [id, u] of uploads.entries()) {
        if (u.business_id === businessId && new Date(u.created_at).getTime() < cutoffMs) {
          targetUploadIds.add(id);
          if (u.storage_path) {
            const key = `gstflow-uploads/${u.storage_path}`;
            purgedStorageKeys.add(key);
            if (storageObjects.delete(key)) filesDeleted += 1;
          }
          uploads.delete(id);
        }
      }

      const targetRunIds = new Set();
      for (const [id, r] of processingRuns.entries()) {
        if (r.business_id === businessId && targetUploadIds.has(r.upload_id)) {
          targetRunIds.add(id);
          processingRuns.delete(id);
        }
      }

      let transactionsDeleted = 0;
      for (const [id, t] of transactions.entries()) {
        if (t.business_id === businessId && targetRunIds.has(t.run_id)) {
          transactions.delete(id);
          transactionsDeleted += 1;
        }
      }

      for (let i = transactionEdits.length - 1; i >= 0; i -= 1) {
        if (transactionEdits[i].business_id === businessId && targetRunIds.has(transactionEdits[i].run_id)) {
          transactionEdits.splice(i, 1);
        }
      }

      let exportsDeleted = 0;
      for (let i = exportsList.length - 1; i >= 0; i -= 1) {
        if (exportsList[i].business_id === businessId && targetRunIds.has(exportsList[i].run_id)) {
          if (exportsList[i].storage_path) {
            const key = `gstflow-exports/${exportsList[i].storage_path}`;
            purgedStorageKeys.add(key);
            if (storageObjects.delete(key)) filesDeleted += 1;
          }
          exportsList.splice(i, 1);
          exportsDeleted += 1;
        }
      }

      let shareLinksDeleted = 0;
      for (const [id, link] of shareLinks.entries()) {
        if (link.business_id === businessId && targetRunIds.has(link.run_id)) {
          shareLinks.delete(id);
          shareLinksDeleted += 1;
        }
      }

      // Also scrub any orphaned storage objects older than cutoff under this business prefix
      for (const [key, obj] of storageObjects.entries()) {
        if (obj.businessId === businessId && obj.createdAt < cutoffMs) {
          purgedStorageKeys.add(key);
          storageObjects.delete(key);
          filesDeleted += 1;
        }
      }

      const counts = {
        uploadsDeleted: targetUploadIds.size,
        runsDeleted: targetRunIds.size,
        transactionsDeleted,
        exportsDeleted,
        shareLinksDeleted,
        filesDeleted
      };

      const tombstone = appendChainedAuditRow({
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
        },
        created_at: new Date().toISOString()
      });
      return { ...counts, auditRecord: Object.freeze({ ...tombstone }) };
    },

    async deleteAllBusinessData(ctx, { businessId, deleteBusinessProfile = false }) {
      requireRole(ctx, businessId, ['owner']);

      let filesDeleted = 0;
      for (const [key, obj] of storageObjects.entries()) {
        if (obj.businessId === businessId || key.includes(`/${businessId}/`)) {
          purgedStorageKeys.add(key);
          storageObjects.delete(key);
          filesDeleted += 1;
        }
      }

      let uploadsDeleted = 0;
      for (const [id, u] of uploads.entries()) {
        if (u.business_id === businessId) {
          if (u.storage_path) purgedStorageKeys.add(`gstflow-uploads/${u.storage_path}`);
          uploads.delete(id);
          uploadsDeleted += 1;
        }
      }

      let runsDeleted = 0;
      for (const [id, r] of processingRuns.entries()) {
        if (r.business_id === businessId) {
          processingRuns.delete(id);
          runsDeleted += 1;
        }
      }

      let transactionsDeleted = 0;
      for (const [id, t] of transactions.entries()) {
        if (t.business_id === businessId) {
          transactions.delete(id);
          transactionsDeleted += 1;
        }
      }

      for (let i = transactionEdits.length - 1; i >= 0; i -= 1) {
        if (transactionEdits[i].business_id === businessId) {
          transactionEdits.splice(i, 1);
        }
      }

      let exportsDeleted = 0;
      for (let i = exportsList.length - 1; i >= 0; i -= 1) {
        if (exportsList[i].business_id === businessId) {
          if (exportsList[i].storage_path) {
            purgedStorageKeys.add(`gstflow-exports/${exportsList[i].storage_path}`);
          }
          exportsList.splice(i, 1);
          exportsDeleted += 1;
        }
      }

      let shareLinksDeleted = 0;
      for (const [id, link] of shareLinks.entries()) {
        if (link.business_id === businessId) {
          shareLinks.delete(id);
          shareLinksDeleted += 1;
        }
      }

      if (deleteBusinessProfile) {
        for (const [id, tpl] of mappingTemplates.entries()) {
          if (!tpl.is_system && tpl.business_id === businessId) {
            mappingTemplates.delete(id);
          }
        }
        for (const [id, g] of gstinRegistrations.entries()) {
          if (g.business_id === businessId) gstinRegistrations.delete(id);
        }
        for (const [id, m] of members.entries()) {
          if (m.business_id === businessId) members.delete(id);
        }
        retentionSettings.delete(businessId);
        businesses.delete(businessId);
      }

      const deletedAt = new Date().toISOString();
      const counts = {
        uploadsDeleted,
        runsDeleted,
        transactionsDeleted,
        exportsDeleted,
        shareLinksDeleted,
        filesDeleted,
        deleteBusinessProfile: Boolean(deleteBusinessProfile),
        deletedAt
      };

      const tombstone = appendChainedAuditRow({
        business_id: businessId,
        actor_user_id: null,
        actor_role: 'self_delete',
        action: 'business.data_deleted',
        entity_type: 'business',
        entity_id: businessId,
        metadata_json: counts,
        created_at: deletedAt
      });
      return { ...counts, auditRecord: Object.freeze({ ...tombstone }) };
    },

    async listReminders({ activeOnly = true } = {}) {
      return Array.from(reminderCalendar.values())
        .filter((r) => (!activeOnly ? true : r.is_active))
        .sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)))
        .map((r) => ({ ...r }));
    },

    async createReminder(ctx, { returnType, period, dueDate, note, isActive = true }) {
      if (!isPlatformAdmin(ctx.user)) {
        throw createStoreError(403, 'FORBIDDEN', 'Only platform admins can manage reminder calendar dates.');
      }
      const id = crypto.randomUUID();
      const baseNote = note || 'Verify due date on the GST portal before filing.';
      const safeNote = /gst portal/i.test(baseNote)
        ? baseNote
        : `${baseNote} (Verify on the GST portal.)`;
      const row = {
        id,
        return_type: returnType,
        period,
        due_date: dueDate,
        note: safeNote,
        is_active: Boolean(isActive),
        updated_by: ctx.user.id,
        updated_at: new Date().toISOString()
      };
      reminderCalendar.set(id, row);
      return { ...row };
    },

    async updateReminder(ctx, reminderId, patch) {
      if (!isPlatformAdmin(ctx.user)) {
        throw createStoreError(403, 'FORBIDDEN', 'Only platform admins can edit reminder calendar dates.');
      }
      const existing = reminderCalendar.get(reminderId);
      if (!existing) return null;
      const nextNote = patch.note !== undefined ? patch.note : existing.note;
      const safeNote = /gst portal/i.test(nextNote)
        ? nextNote
        : `${nextNote} (Verify on the GST portal.)`;
      const updated = {
        ...existing,
        return_type: patch.returnType ?? existing.return_type,
        period: patch.period ?? existing.period,
        due_date: patch.dueDate ?? existing.due_date,
        note: safeNote,
        is_active: patch.isActive ?? existing.is_active,
        updated_by: ctx.user.id,
        updated_at: new Date().toISOString()
      };
      reminderCalendar.set(reminderId, updated);
      return { ...updated };
    },

    async getNotificationPrefsForUser(ctx, businessId, userId = ctx.user.id) {
      requireMember(ctx, businessId);
      const existing = notificationPrefs.get(`${businessId}:${userId}`);
      if (existing) return { ...existing };
      return {
        id: null,
        business_id: businessId,
        user_id: userId,
        email_on_report_ready: true,
        email_reminders: false,
        whatsapp_enabled: false,
        preferred_locale: 'en',
        updated_at: null
      };
    },

    async upsertNotificationPrefs(ctx, businessId, patch) {
      requireMember(ctx, businessId);
      const key = `${businessId}:${ctx.user.id}`;
      const existing = notificationPrefs.get(key) || {
        id: crypto.randomUUID(),
        business_id: businessId,
        user_id: ctx.user.id,
        email_on_report_ready: true,
        email_reminders: false,
        whatsapp_enabled: false,
        preferred_locale: 'en'
      };
      const updated = {
        ...existing,
        email_on_report_ready: patch.emailOnReportReady ?? existing.email_on_report_ready,
        email_reminders: patch.emailReminders ?? existing.email_reminders,
        whatsapp_enabled: patch.whatsappEnabled ?? existing.whatsapp_enabled,
        preferred_locale: patch.preferredLocale ?? existing.preferred_locale,
        updated_at: new Date().toISOString()
      };
      notificationPrefs.set(key, updated);
      return { ...updated };
    },

    async listSavedFilters(ctx, businessId) {
      requireMember(ctx, businessId);
      return Array.from(savedFilters.values())
        .filter((f) => f.business_id === businessId && f.user_id === ctx.user.id)
        .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
        .map((f) => ({ ...f }));
    },

    async createSavedFilter(ctx, businessId, { name, filterJson }) {
      requireMember(ctx, businessId);
      const trimmed = name.trim();
      for (const f of savedFilters.values()) {
        if (
          f.business_id === businessId &&
          f.user_id === ctx.user.id &&
          f.name.toLowerCase() === trimmed.toLowerCase()
        ) {
          throw createStoreError(409, 'CONFLICT', `Saved filter "${trimmed}" already exists.`);
        }
      }
      const id = crypto.randomUUID();
      const row = {
        id,
        business_id: businessId,
        user_id: ctx.user.id,
        name: trimmed,
        filter_json: filterJson,
        created_at: new Date().toISOString()
      };
      savedFilters.set(id, row);
      return { ...row };
    },

    async deleteSavedFilter(ctx, businessId, filterId) {
      requireMember(ctx, businessId);
      const existing = savedFilters.get(filterId);
      if (!existing || existing.business_id !== businessId || existing.user_id !== ctx.user.id) {
        return false;
      }
      return savedFilters.delete(filterId);
    },

    async touchAndCheckSession({
      userId,
      sessionKeyHash,
      aal = 'aal1',
      tokenIssuedAtMs = null,
      ipHash = null,
      userAgentHash = null
    }) {
      const revokedBeforeMs = userSessionRevocations.get(userId) || 0;
      const key = `${userId}:${sessionKeyHash}`;
      const existing = userSessions.get(key);
      if (existing?.revoked_at) {
        return { allowed: false, reason: 'SESSION_REVOKED' };
      }
      if (revokedBeforeMs > 0) {
        if (tokenIssuedAtMs && tokenIssuedAtMs <= revokedBeforeMs) {
          return { allowed: false, reason: 'SESSION_REVOKED' };
        }
        if (!existing && !tokenIssuedAtMs) {
          return { allowed: false, reason: 'SESSION_REVOKED' };
        }
      }

      const now = new Date().toISOString();
      const row = existing
        ? {
            ...existing,
            aal: aal || existing.aal,
            ip_hash: ipHash || existing.ip_hash,
            user_agent_hash: userAgentHash || existing.user_agent_hash,
            last_seen_at: now
          }
        : {
            id: crypto.randomUUID(),
            user_id: userId,
            session_key_hash: sessionKeyHash,
            aal: aal || 'aal1',
            ip_hash: ipHash || null,
            user_agent_hash: userAgentHash || null,
            created_at: now,
            last_seen_at: now,
            revoked_at: null
          };
      userSessions.set(key, row);
      return { allowed: true, session: { ...row } };
    },

    async listUserSessions(ctx, currentSessionKeyHash = null) {
      return Array.from(userSessions.values())
        .filter((s) => s.user_id === ctx.user.id && !s.revoked_at)
        .sort((a, b) => new Date(b.last_seen_at).getTime() - new Date(a.last_seen_at).getTime())
        .map(({ session_key_hash: keyHash, ...rest }) => ({
          ...rest,
          is_current: Boolean(currentSessionKeyHash && keyHash === currentSessionKeyHash)
        }));
    },

    async signOutEverywhere(ctx) {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      userSessionRevocations.set(ctx.user.id, nowMs);

      let revokedCount = 0;
      for (const [key, sess] of userSessions.entries()) {
        if (sess.user_id === ctx.user.id && !sess.revoked_at) {
          userSessions.set(key, { ...sess, revoked_at: nowIso });
          revokedCount += 1;
        }
      }
      return { revokedCount, revokedAt: nowIso };
    }
  };
}
