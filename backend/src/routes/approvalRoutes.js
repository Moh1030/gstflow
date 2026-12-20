import crypto from 'node:crypto';
import express from 'express';
import { validateBody, validateParams } from '../middleware/validate.js';
import {
  uuidParamSchema,
  runParamsSchema,
  exportParamsSchema,
  periodParamsSchema,
  periodCloseBodySchema,
  periodReopenBodySchema,
  runReopenBodySchema,
  createRulesVersionSchema,
  rerunBodySchema
} from '../validation/schemas.js';
import { recordAuditEvent } from '../services/audit/auditService.js';
import {
  computeDeterministicBatchChecksum,
  rerunProcessingRunWithPinnedRules
} from '../services/rules/rulesVersioningService.js';
import { exportBatchToBuffer } from '../services/export/index.js';

function handleRouteError(res, err) {
  const status = err?.status || 500;
  const code = err?.code || 'INTERNAL_ERROR';
  const message =
    status >= 500
      ? 'Unexpected server error while processing request.'
      : err?.message || 'Request rejected.';
  return res.status(status).json({
    ok: false,
    error: { code, message }
  });
}

export function createApprovalRouter({ store, writeLimiter }) {
  const router = express.Router();

  router.get('/rules/versions', async (req, res) => {
    const ctx = { user: req.user, accessToken: req.accessToken };
    try {
      const versions = await store.listRulesVersions(ctx);
      return res.json({ ok: true, versions });
    } catch (err) {
      return handleRouteError(res, err);
    }
  });

  router.post(
    '/rules/versions',
    writeLimiter,
    validateBody(createRulesVersionSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const created = await store.createRulesVersion(ctx, req.body);
        return res.status(201).json({ ok: true, version: created });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/businesses/:businessId/runs/:runId/review',
    writeLimiter,
    validateParams(runParamsSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership || membership.role !== 'owner') {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Only business owners can mark a run as Reviewed.'
            }
          });
        }
        req.securityGuards?.assertMfaForRole(req.user, membership.role);
        req.securityGuards?.assertRecentReauth(req.user);

        const updated = await store.markRunReviewed(
          ctx,
          req.params.businessId,
          req.params.runId
        );
        if (!updated) {
          return res.status(404).json({
            ok: false,
            error: { code: 'RUN_NOT_FOUND', message: 'Processing run not found.' }
          });
        }

        await recordAuditEvent(store, ctx, {
          businessId: req.params.businessId,
          actorRole: membership.role,
          action: 'run.reviewed',
          entityType: 'processing_run',
          entityId: updated.id,
          metadata: {
            period: updated.period,
            rulesVersion: updated.rules_version
          }
        });

        return res.json({ ok: true, run: updated });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/businesses/:businessId/runs/:runId/reopen',
    writeLimiter,
    validateParams(runParamsSchema),
    validateBody(runReopenBodySchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership || membership.role !== 'owner') {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Only business owners can reopen a Reviewed run.'
            }
          });
        }

        const updated = await store.reopenRun(ctx, req.params.businessId, req.params.runId);
        if (!updated) {
          return res.status(404).json({
            ok: false,
            error: { code: 'RUN_NOT_FOUND', message: 'Processing run not found.' }
          });
        }

        await recordAuditEvent(store, ctx, {
          businessId: req.params.businessId,
          actorRole: membership.role,
          action: 'run.reopened',
          entityType: 'processing_run',
          entityId: updated.id,
          metadata: {
            period: updated.period,
            reason: req.body.reason
          }
        });

        return res.json({ ok: true, run: updated });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.get(
    '/businesses/:businessId/periods/locks',
    validateParams(uuidParamSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership) {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'You do not have access to this business.'
            }
          });
        }
        const locks = await store.listPeriodLocks(ctx, req.params.businessId);
        return res.json({ ok: true, locks });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/businesses/:businessId/periods/:period/close',
    writeLimiter,
    validateParams(periodParamsSchema),
    validateBody(periodCloseBodySchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership || membership.role !== 'owner') {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Only business owners can close a GST period.'
            }
          });
        }

        const lock = await store.closePeriod(ctx, req.params.businessId, req.params.period, {
          reason: req.body?.reason || ''
        });

        await recordAuditEvent(store, ctx, {
          businessId: req.params.businessId,
          actorRole: membership.role,
          action: 'period.closed',
          entityType: 'period_lock',
          entityId: req.params.period,
          metadata: {
            period: req.params.period,
            reason: lock.reason
          }
        });

        return res.json({ ok: true, lock });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/businesses/:businessId/periods/:period/reopen',
    writeLimiter,
    validateParams(periodParamsSchema),
    validateBody(periodReopenBodySchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership || membership.role !== 'owner') {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Only business owners can reopen a closed GST period.'
            }
          });
        }

        const lock = await store.reopenPeriod(ctx, req.params.businessId, req.params.period, {
          reason: req.body.reason
        });

        await recordAuditEvent(store, ctx, {
          businessId: req.params.businessId,
          actorRole: membership.role,
          action: 'period.reopened',
          entityType: 'period_lock',
          entityId: req.params.period,
          metadata: {
            period: req.params.period,
            reason: lock.reason
          }
        });

        return res.json({ ok: true, lock });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/businesses/:businessId/runs/:runId/rerun',
    writeLimiter,
    validateParams(runParamsSchema),
    validateBody(rerunBodySchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership || !['owner', 'staff'].includes(membership.role)) {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Only owners or staff can re-run processing.'
            }
          });
        }

        const result = await rerunProcessingRunWithPinnedRules(store, ctx, {
          businessId: req.params.businessId,
          runId: req.params.runId,
          actorRole: membership.role,
          rulesVersionOverride: req.body?.rulesVersionOverride || null
        });

        return res.status(201).json({ ok: true, ...result });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/businesses/:businessId/runs/:runId/export',
    writeLimiter,
    validateParams(runParamsSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership) {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'You do not have access to this business.'
            }
          });
        }
        req.securityGuards?.assertMfaForRole(req.user, membership.role);

        const [bizBundle, runBundle] = await Promise.all([
          store.getBusinessBundle(ctx, req.params.businessId),
          store.getRunWithTransactions(ctx, req.params.businessId, req.params.runId)
        ]);

        if (!runBundle || !bizBundle) {
          return res.status(404).json({
            ok: false,
            error: { code: 'RUN_NOT_FOUND', message: 'Processing run not found.' }
          });
        }

        const { run, upload, transactions } = runBundle;
        const warningCount = Number(run.counts_json?.warning || 0);

        if (membership.role === 'ca_readonly' && run.approval_status !== 'reviewed') {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'APPROVAL_REQUIRED',
              message: 'CA users can only download exports after the owner marks the run Reviewed.'
            }
          });
        }

        if (warningCount > 0 && run.approval_status !== 'reviewed') {
          return res.status(409).json({
            ok: false,
            error: {
              code: 'APPROVAL_REQUIRED',
              message: `This run has ${warningCount} warning(s). A business owner must mark the run as Reviewed before exporting.`
            }
          });
        }

        const effectiveTxs = transactions.map((t) => t.effective_json);
        const batchResult = {
          ok: true,
          transactions: effectiveTxs,
          summaries: run.summaries_json
        };

        const primaryGstin =
          bizBundle.gstins.find((g) => g.id === run.gstin_registration_id)?.gstin ||
          bizBundle.gstins.find((g) => g.is_primary)?.gstin ||
          bizBundle.gstins[0]?.gstin ||
          'N/A';

        const checksum = computeDeterministicBatchChecksum({
          businessId: bizBundle.business.id,
          gstin: primaryGstin,
          period: run.period,
          runId: run.id,
          engineVersion: run.engine_version,
          rulesVersion: run.rules_version,
          transactions: effectiveTxs,
          summaries: run.summaries_json
        });

        const exportedAt = new Date().toISOString();
        const exportMetadata = {
          businessName: bizBundle.business.legal_name,
          gstin: primaryGstin,
          period: run.period,
          runId: run.id,
          engineVersion: run.engine_version,
          rulesVersion: run.rules_version,
          exportedAt,
          exportedBy: ctx.user.email || ctx.user.id,
          checksum
        };

        const xlsxBuffer = await exportBatchToBuffer(batchResult, {
          period: run.period,
          reportMeta: {
            reportDisplayName: upload?.file_name || 'Persisted GST Batch'
          },
          exportMetadata
        });

        const storagePath = `${req.params.businessId}/${run.period}/exports/${run.id}-${crypto.randomUUID()}.xlsx`;
        await store.uploadExportObject(ctx, {
          businessId: req.params.businessId,
          runId: run.id,
          storagePath,
          contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          buffer: xlsxBuffer
        });

        const exportRecord = await store.recordExport(ctx, {
          businessId: req.params.businessId,
          runId: run.id,
          exportType: 'excel_prep',
          period: run.period,
          engineVersion: run.engine_version,
          rulesVersion: run.rules_version,
          checksum,
          storagePath,
          createdAt: exportedAt
        });

        await recordAuditEvent(store, ctx, {
          businessId: req.params.businessId,
          actorRole: membership.role,
          action: 'export.created',
          entityType: 'export',
          entityId: exportRecord.id,
          metadata: {
            runId: run.id,
            period: run.period,
            rulesVersion: run.rules_version,
            checksum,
            storagePath
          }
        });

        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        );
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="gstflow-${run.period}-v${run.upload_version || 1}.xlsx"`
        );
        res.setHeader('X-Export-Id', exportRecord.id);
        res.setHeader('X-Export-Storage-Path', storagePath);
        res.setHeader('X-Export-Checksum', checksum);
        res.setHeader('X-Rules-Version', run.rules_version);
        res.setHeader('X-Run-Id', run.id);
        return res.send(xlsxBuffer);
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.get(
    '/businesses/:businessId/exports',
    validateParams(uuidParamSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership) {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'You do not have access to this business.'
            }
          });
        }
        const exports = await store.listExports(ctx, req.params.businessId);
        return res.json({ ok: true, exports });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.get(
    '/businesses/:businessId/exports/:exportId/download',
    validateParams(exportParamsSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership) {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'You do not have access to this business.'
            }
          });
        }

        const exportRecord = await store.getExportById(
          ctx,
          req.params.businessId,
          req.params.exportId
        );
        if (!exportRecord || !exportRecord.storage_path) {
          return res.status(404).json({
            ok: false,
            error: {
              code: 'EXPORT_NOT_FOUND',
              message: 'Requested export file was not found or has been deleted.'
            }
          });
        }

        const signed = await store.createSignedDownloadUrl(ctx, req.params.businessId, {
          bucket: 'gstflow-exports',
          storagePath: exportRecord.storage_path,
          runId: exportRecord.run_id
        });

        await recordAuditEvent(store, ctx, {
          businessId: req.params.businessId,
          actorRole: membership.role,
          action: 'export.download_signed',
          entityType: 'export',
          entityId: exportRecord.id,
          metadata: {
            runId: exportRecord.run_id,
            period: exportRecord.period,
            storagePath: exportRecord.storage_path
          }
        });

        return res.json({
          ok: true,
          export: exportRecord,
          ...signed
        });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  return router;
}
