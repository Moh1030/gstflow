import express from 'express';
import { validateBody, validateParams } from '../middleware/validate.js';
import {
  uuidParamSchema,
  updateRetentionSchema,
  retentionRunNowSchema,
  deleteBusinessDataSchema
} from '../validation/schemas.js';
import {
  DELETE_CONFIRMATION_PHRASE,
  RETENTION_CAVEATS
} from '../services/retention/retentionService.js';
import { recordAuditEvent } from '../services/audit/auditService.js';

function handleRouteError(res, err) {
  const status = err?.status || 500;
  const code = err?.code || 'INTERNAL_ERROR';
  const message =
    status >= 500
      ? 'Unexpected server error while processing retention request.'
      : err?.message || 'Request rejected.';
  return res.status(status).json({
    ok: false,
    error: { code, message }
  });
}

export function createRetentionRouter({ store, writeLimiter }) {
  const router = express.Router();

  router.get(
    '/businesses/:businessId/retention',
    validateParams(uuidParamSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const retention = await store.getRetentionSettings(ctx, req.params.businessId);
        return res.json({
          ok: true,
          retention,
          confirmationPhrase: DELETE_CONFIRMATION_PHRASE,
          caveats: RETENTION_CAVEATS
        });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.put(
    '/businesses/:businessId/retention',
    writeLimiter,
    validateParams(uuidParamSchema),
    validateBody(updateRetentionSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership || membership.role !== 'owner') {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Only business owners can update data retention settings.'
            }
          });
        }

        const updated = await store.upsertRetentionSettings(
          ctx,
          req.params.businessId,
          req.body
        );

        await recordAuditEvent(store, ctx, {
          businessId: req.params.businessId,
          actorRole: membership.role,
          action: 'retention.updated',
          entityType: 'retention_policy',
          entityId: req.params.businessId,
          metadata: {
            retentionDays: updated.retention_days,
            autoDeleteEnabled: updated.auto_delete_enabled
          }
        });

        return res.json({
          ok: true,
          retention: updated,
          caveats: RETENTION_CAVEATS
        });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/businesses/:businessId/retention/run-now',
    writeLimiter,
    validateParams(uuidParamSchema),
    validateBody(retentionRunNowSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership || membership.role !== 'owner') {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Only business owners can trigger manual retention sweeps.'
            }
          });
        }

        const policy = await store.getRetentionSettings(ctx, req.params.businessId);
        const allowTestAsOf = process.env.NODE_ENV === 'test';
        const asOfMs =
          allowTestAsOf && req.body?.asOfIso ? new Date(req.body.asOfIso).getTime() : Date.now();
        const cutoffIso = new Date(
          asOfMs - Number(policy.retention_days || 365) * 24 * 60 * 60 * 1000
        ).toISOString();

        const purged = await store.purgeExpiredBusinessData({
          businessId: req.params.businessId,
          cutoffIso,
          retentionDays: policy.retention_days
        });

        return res.json({
          ok: true,
          cutoffIso,
          retentionDays: policy.retention_days,
          ...purged
        });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/businesses/:businessId/delete-my-data',
    writeLimiter,
    validateParams(uuidParamSchema),
    validateBody(deleteBusinessDataSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership || membership.role !== 'owner') {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Only business owners can delete all business data.'
            }
          });
        }
        req.securityGuards?.assertMfaForRole(req.user, membership.role);
        req.securityGuards?.assertRecentReauth(req.user);

        if (req.body.confirmationText !== DELETE_CONFIRMATION_PHRASE) {
          return res.status(400).json({
            ok: false,
            error: {
              code: 'INVALID_DELETE_CONFIRMATION',
              message: `Type "${DELETE_CONFIRMATION_PHRASE}" exactly to confirm permanent deletion.`
            }
          });
        }

        const deleted = await store.deleteAllBusinessData(ctx, {
          businessId: req.params.businessId,
          deleteBusinessProfile: Boolean(req.body.deleteBusinessProfile)
        });

        return res.json({
          ok: true,
          deleted,
          caveats: RETENTION_CAVEATS
        });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  return router;
}
