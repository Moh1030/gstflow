import express from 'express';
import { validateBody, validateParams } from '../middleware/validate.js';
import {
  transactionEditParamsSchema,
  editTransactionBodySchema,
  revertTransactionBodySchema
} from '../validation/schemas.js';
import {
  applyTransactionEditAndRevalidate,
  revertTransactionToSource
} from '../services/edits/editRevalidationService.js';

function handleRouteError(res, err) {
  const status = err?.status || 500;
  const code = err?.code || 'INTERNAL_ERROR';
  const message =
    status >= 500
      ? 'Unexpected server error while processing edit.'
      : err?.message || 'Request rejected.';
  return res.status(status).json({
    ok: false,
    error: { code, message }
  });
}

export function createEditRouter({ store, writeLimiter }) {
  const router = express.Router();

  router.post(
    '/businesses/:businessId/runs/:runId/transactions/:transactionId/edit',
    writeLimiter,
    validateParams(transactionEditParamsSchema),
    validateBody(editTransactionBodySchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership || !['owner', 'staff'].includes(membership.role)) {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Read-only members cannot edit transactions.'
            }
          });
        }

        const result = await applyTransactionEditAndRevalidate(store, ctx, {
          businessId: req.params.businessId,
          runId: req.params.runId,
          transactionId: req.params.transactionId,
          fieldName: req.body.fieldName,
          afterValue: req.body.afterValue,
          reason: req.body.reason,
          actorRole: membership.role
        });

        return res.json({ ok: true, ...result });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/businesses/:businessId/runs/:runId/transactions/:transactionId/revert',
    writeLimiter,
    validateParams(transactionEditParamsSchema),
    validateBody(revertTransactionBodySchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership || !['owner', 'staff'].includes(membership.role)) {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Read-only members cannot revert transactions.'
            }
          });
        }

        const result = await revertTransactionToSource(store, ctx, {
          businessId: req.params.businessId,
          runId: req.params.runId,
          transactionId: req.params.transactionId,
          reason: req.body.reason,
          actorRole: membership.role
        });

        return res.json({ ok: true, ...result });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.get(
    '/businesses/:businessId/runs/:runId/transactions/:transactionId/edits',
    validateParams(transactionEditParamsSchema),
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
        const edits = await store.listTransactionEdits(
          ctx,
          req.params.businessId,
          req.params.transactionId
        );
        return res.json({ ok: true, edits });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  return router;
}
