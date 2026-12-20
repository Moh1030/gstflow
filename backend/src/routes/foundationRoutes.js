import express from 'express';
import { createHistoryRouter } from './historyRoutes.js';
import { createEditRouter } from './editRoutes.js';
import { createApprovalRouter } from './approvalRoutes.js';
import { createTemplateRouter } from './templateRoutes.js';
import { createAnalysisRouter } from './analysisRoutes.js';
import { createShareProtectedRouter } from './shareRoutes.js';
import { createRetentionRouter } from './retentionRoutes.js';
import { createConvenienceRouter } from './convenienceRoutes.js';
import { createAccountingExportRouter } from './accountingExportRoutes.js';
import { validateBody, validateParams } from '../middleware/validate.js';
import {
  uuidParamSchema,
  memberParamsSchema,
  createBusinessSchema,
  gstinRegistrationInputSchema,
  inviteMemberSchema,
  updateMemberSchema,
  signedUploadUrlSchema,
  signedDownloadUrlSchema,
  signOutEverywhereSchema
} from '../validation/schemas.js';
import { recordAuditEvent } from '../services/audit/auditService.js';
import {
  issueSignedUploadUrl,
  issueSignedDownloadUrl
} from '../services/storage/storageService.js';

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

export function createFoundationRouter({
  store,
  authMiddleware,
  authLockout = null,
  userLimiter = null,
  securityGuards = null,
  writeLimiter,
  mailer,
  whatsappAdapter,
  featureFlags
}) {
  const router = express.Router();
  if (authLockout) router.use(authLockout);
  router.use(authMiddleware);
  if (userLimiter) router.use(userLimiter);
  router.use((req, _res, next) => {
    req.securityGuards = securityGuards;
    next();
  });

  router.get('/auth/sessions', async (req, res) => {
    const ctx = { user: req.user, accessToken: req.accessToken };
    try {
      const sessions = await store.listUserSessions(ctx, req.sessionKeyHash || null);
      return res.json({ ok: true, sessions });
    } catch (err) {
      return handleRouteError(res, err);
    }
  });

  router.post(
    '/auth/sign-out-everywhere',
    writeLimiter,
    validateBody(signOutEverywhereSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const result = await store.signOutEverywhere(ctx);
        return res.json({ ok: true, ...result });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.get('/me', async (req, res) => {
    try {
      const memberships = await store.listUserMemberships({
        user: req.user,
        accessToken: req.accessToken
      });
      return res.json({
        ok: true,
        user: req.user,
        memberships
      });
    } catch (err) {
      return handleRouteError(res, err);
    }
  });

  router.post(
    '/businesses',
    writeLimiter,
    validateBody(createBusinessSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const result = await store.createBusinessWithOwner(ctx, req.body);
        await recordAuditEvent(store, ctx, {
          businessId: result.business.id,
          actorRole: 'owner',
          action: 'business.created',
          entityType: 'business',
          entityId: result.business.id,
          metadata: {
            gstinCount: result.gstins.length,
            primaryStateCode: result.business.primary_state_code
          }
        });
        return res.status(201).json({ ok: true, ...result });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.get(
    '/businesses/:businessId',
    validateParams(uuidParamSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const bundle = await store.getBusinessBundle(ctx, req.params.businessId);
        if (!bundle) {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Business not found or you do not have access.'
            }
          });
        }
        return res.json({ ok: true, ...bundle });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/businesses/:businessId/gstins',
    writeLimiter,
    validateParams(uuidParamSchema),
    validateBody(gstinRegistrationInputSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership || membership.role !== 'owner') {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Only business owners can add GSTIN registrations.'
            }
          });
        }
        const registration = await store.addGstin(ctx, req.params.businessId, req.body);
        await recordAuditEvent(store, ctx, {
          businessId: req.params.businessId,
          actorRole: membership.role,
          action: 'gstin.added',
          entityType: 'gstin_registration',
          entityId: registration.id,
          metadata: { stateCode: registration.state_code }
        });
        return res.status(201).json({ ok: true, gstin: registration });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/businesses/:businessId/members',
    writeLimiter,
    validateParams(uuidParamSchema),
    validateBody(inviteMemberSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership || membership.role !== 'owner') {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Only business owners can invite team members or CAs.'
            }
          });
        }
        const invited = await store.inviteMember(ctx, req.params.businessId, req.body);
        await recordAuditEvent(store, ctx, {
          businessId: req.params.businessId,
          actorRole: membership.role,
          action: 'member.invited',
          entityType: 'member',
          entityId: invited.id,
          metadata: { role: invited.role }
        });
        return res.status(201).json({ ok: true, member: invited });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.patch(
    '/businesses/:businessId/members/:memberId',
    writeLimiter,
    validateParams(memberParamsSchema),
    validateBody(updateMemberSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership || membership.role !== 'owner') {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Only business owners can change member roles.'
            }
          });
        }
        req.securityGuards?.assertMfaForRole(req.user, membership.role);
        req.securityGuards?.assertRecentReauth(req.user);
        const updated = await store.updateMember(
          ctx,
          req.params.businessId,
          req.params.memberId,
          req.body
        );
        if (!updated) {
          return res.status(404).json({
            ok: false,
            error: { code: 'NOT_FOUND', message: 'Member not found.' }
          });
        }
        await recordAuditEvent(store, ctx, {
          businessId: req.params.businessId,
          actorRole: membership.role,
          action: 'member.updated',
          entityType: 'member',
          entityId: updated.id,
          metadata: { role: updated.role, status: updated.status }
        });
        return res.json({ ok: true, member: updated });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/businesses/:businessId/storage/signed-upload',
    writeLimiter,
    validateParams(uuidParamSchema),
    validateBody(signedUploadUrlSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership || !['owner', 'staff'].includes(membership.role)) {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Read-only members cannot upload files.'
            }
          });
        }
        const signed = await issueSignedUploadUrl(
          store,
          ctx,
          req.params.businessId,
          req.body
        );
        await recordAuditEvent(store, ctx, {
          businessId: req.params.businessId,
          actorRole: membership.role,
          action: 'storage.signed_upload_issued',
          entityType: 'storage_object',
          entityId: signed.storagePath,
          metadata: { period: req.body.period }
        });
        return res.status(201).json({ ok: true, ...signed });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/businesses/:businessId/storage/signed-download',
    writeLimiter,
    validateParams(uuidParamSchema),
    validateBody(signedDownloadUrlSchema),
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
        const signed = await issueSignedDownloadUrl(
          store,
          ctx,
          req.params.businessId,
          req.body
        );
        await recordAuditEvent(store, ctx, {
          businessId: req.params.businessId,
          actorRole: membership.role,
          action: 'storage.signed_download_issued',
          entityType: 'storage_object',
          entityId: signed.storagePath,
          metadata: { bucket: req.body.bucket }
        });
        return res.json({ ok: true, ...signed });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.get(
    '/businesses/:businessId/audit-log',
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
        req.securityGuards?.assertMfaForRole(req.user, membership.role);
        const entries = await store.listAuditLog(ctx, req.params.businessId);
        return res.json({ ok: true, entries });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.get(
    '/businesses/:businessId/audit-log/verify',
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
        const verification = await store.verifyAuditLogChain(ctx, req.params.businessId);
        return res.json({
          ok: true,
          businessId: req.params.businessId,
          ...verification
        });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.use(createHistoryRouter({ store, writeLimiter }));
  router.use(createEditRouter({ store, writeLimiter }));
  router.use(createApprovalRouter({ store, writeLimiter }));
  router.use(createTemplateRouter({ store, writeLimiter }));
  router.use(createAnalysisRouter({ store }));
  router.use(createShareProtectedRouter({ store, writeLimiter }));
  router.use(createRetentionRouter({ store, writeLimiter }));
  router.use(
    createConvenienceRouter({ store, writeLimiter, mailer, whatsappAdapter })
  );
  router.use(
    createAccountingExportRouter({ store, writeLimiter, featureFlags })
  );

  return router;
}
