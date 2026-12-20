import express from 'express';
import { validateBody, validateParams } from '../middleware/validate.js';
import {
  uuidParamSchema,
  runParamsSchema,
  reminderInputSchema,
  reminderUpdateSchema,
  reminderIdParamSchema,
  notificationPrefsSchema,
  savedFilterCreateSchema,
  savedFilterParamsSchema
} from '../validation/schemas.js';
import { sendReportReadyNotifications } from '../services/notifications/notificationService.js';

function handleRouteError(res, err) {
  const status = err?.status || 500;
  const code = err?.code || 'INTERNAL_ERROR';
  const message =
    status >= 500
      ? 'Unexpected server error while handling request.'
      : err?.message || 'Request rejected.';
  return res.status(status).json({
    ok: false,
    error: { code, message }
  });
}

export function createConvenienceRouter({ store, writeLimiter, mailer, whatsappAdapter }) {
  const router = express.Router();

  router.get('/reminders', async (req, res) => {
    const ctx = { user: req.user, accessToken: req.accessToken };
    const activeOnly = req.query?.includeInactive !== 'true';
    try {
      const reminders = await store.listReminders({ activeOnly }, ctx);
      return res.json({
        ok: true,
        disclaimer: 'Verify every filing due date directly on the GST portal before filing.',
        reminders
      });
    } catch (err) {
      return handleRouteError(res, err);
    }
  });

  router.post(
    '/reminders',
    writeLimiter,
    validateBody(reminderInputSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const created = await store.createReminder(ctx, req.body);
        return res.status(201).json({ ok: true, reminder: created });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.patch(
    '/reminders/:reminderId',
    writeLimiter,
    validateParams(reminderIdParamSchema),
    validateBody(reminderUpdateSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const updated = await store.updateReminder(ctx, req.params.reminderId, req.body);
        if (!updated) {
          return res.status(404).json({
            ok: false,
            error: { code: 'NOT_FOUND', message: 'Reminder entry not found.' }
          });
        }
        return res.json({ ok: true, reminder: updated });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.get(
    '/businesses/:businessId/notifications/prefs',
    validateParams(uuidParamSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const prefs = await store.getNotificationPrefsForUser(ctx, req.params.businessId);
        return res.json({
          ok: true,
          prefs,
          whatsappStatus: {
            integrated: Boolean(whatsappAdapter?.isIntegrated),
            note: 'WhatsApp is a placeholder interface only and is not integrated yet.'
          }
        });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.put(
    '/businesses/:businessId/notifications/prefs',
    writeLimiter,
    validateParams(uuidParamSchema),
    validateBody(notificationPrefsSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const prefs = await store.upsertNotificationPrefs(
          ctx,
          req.params.businessId,
          req.body
        );
        return res.json({ ok: true, prefs });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/businesses/:businessId/runs/:runId/notify-ready',
    writeLimiter,
    validateParams(runParamsSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership || !['owner', 'staff'].includes(membership.role)) {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Only owners or staff can dispatch report-ready notifications.'
            }
          });
        }

        const runBundle = await store.getRunWithTransactions(
          ctx,
          req.params.businessId,
          req.params.runId
        );
        if (!runBundle) {
          return res.status(404).json({
            ok: false,
            error: { code: 'RUN_NOT_FOUND', message: 'Processing run not found.' }
          });
        }

        const result = await sendReportReadyNotifications(store, ctx, {
          businessId: req.params.businessId,
          run: runBundle.run,
          mailer,
          whatsappAdapter,
          actorRole: membership.role
        });

        return res.json({ ok: true, ...result });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.get(
    '/businesses/:businessId/saved-filters',
    validateParams(uuidParamSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const filters = await store.listSavedFilters(ctx, req.params.businessId);
        return res.json({ ok: true, filters });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/businesses/:businessId/saved-filters',
    writeLimiter,
    validateParams(uuidParamSchema),
    validateBody(savedFilterCreateSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const created = await store.createSavedFilter(
          ctx,
          req.params.businessId,
          req.body
        );
        return res.status(201).json({ ok: true, filter: created });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.delete(
    '/businesses/:businessId/saved-filters/:filterId',
    writeLimiter,
    validateParams(savedFilterParamsSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const deleted = await store.deleteSavedFilter(
          ctx,
          req.params.businessId,
          req.params.filterId
        );
        if (!deleted) {
          return res.status(404).json({
            ok: false,
            error: { code: 'NOT_FOUND', message: 'Saved filter not found.' }
          });
        }
        return res.json({ ok: true, deleted: true });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  return router;
}
