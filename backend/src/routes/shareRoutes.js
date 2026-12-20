import crypto from 'node:crypto';
import express from 'express';
import { validateBody, validateParams } from '../middleware/validate.js';
import {
  uuidParamSchema,
  runParamsSchema,
  createShareLinkSchema,
  shareLinkParamsSchema
} from '../validation/schemas.js';
import {
  generateShareToken,
  hashShareToken,
  hashSharePasscode,
  hashClientAttribute
} from '../services/share/shareLinkService.js';
import {
  generateCaPackArchive,
  maskTransactionBuyerPii
} from '../services/share/caPackService.js';
import { recordAuditEvent } from '../services/audit/auditService.js';
import { getEnvConfig } from '../config/env.js';
import { computeDeterministicBatchChecksum } from '../services/rules/rulesVersioningService.js';

function handleRouteError(res, err) {
  const status = err?.status || 500;
  const code = err?.code || 'INTERNAL_ERROR';
  const message =
    status >= 500
      ? 'Unexpected server error while handling CA share request.'
      : err?.message || 'Request rejected.';
  return res.status(status).json({
    ok: false,
    error: { code, message }
  });
}

export function createShareProtectedRouter({ store, writeLimiter }) {
  const router = express.Router();

  router.post('/invites/accept', writeLimiter, async (req, res) => {
    const ctx = { user: req.user, accessToken: req.accessToken };
    try {
      const accepted = await store.acceptPendingInvites(ctx);
      for (const m of accepted) {
        await recordAuditEvent(store, ctx, {
          businessId: m.business_id,
          actorRole: m.role,
          action: 'member.accepted',
          entityType: 'member',
          entityId: m.id,
          metadata: { role: m.role }
        });
      }
      return res.json({ ok: true, accepted });
    } catch (err) {
      return handleRouteError(res, err);
    }
  });

  router.get(
    '/businesses/:businessId/share-links',
    validateParams(uuidParamSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const links = await store.listShareLinks(ctx, req.params.businessId);
        return res.json({ ok: true, links });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/businesses/:businessId/runs/:runId/share-links',
    writeLimiter,
    validateParams(runParamsSchema),
    validateBody(createShareLinkSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership || membership.role !== 'owner') {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Only business owners can create CA share links.'
            }
          });
        }
        req.securityGuards?.assertMfaForRole(req.user, membership.role);
        req.securityGuards?.assertRecentReauth(req.user);

        const rawToken = generateShareToken();
        const tokenHash = hashShareToken(rawToken);
        const expiresAt =
          req.body?.expiresAt ||
          new Date(Date.now() + Number(req.body?.expiresInHours || 72) * 3600 * 1000).toISOString();
        const maskBuyerPii = req.body?.maskBuyerPii !== false;
        const passcodeHash = req.body?.passcode ? hashSharePasscode(req.body.passcode) : null;

        const created = await store.createShareLink(ctx, {
          businessId: req.params.businessId,
          runId: req.params.runId,
          tokenHash,
          expiresAt,
          maskBuyerPii,
          passcodeHash
        });

        await recordAuditEvent(store, ctx, {
          businessId: req.params.businessId,
          actorRole: membership.role,
          action: 'share_link.created',
          entityType: 'share_link',
          entityId: created.id,
          metadata: {
            runId: req.params.runId,
            expiresAt,
            maskBuyerPii,
            passcodeProtected: Boolean(passcodeHash)
          }
        });

        const appUrl = getEnvConfig().publicAppUrl.replace(/\/$/, '');
        return res.status(201).json({
          ok: true,
          token: rawToken, // returned once on creation; only SHA-256 hash stored
          shareUrl: `${appUrl}/share/${rawToken}`,
          apiSharePath: `/api/share/${rawToken}`,
          link: created
        });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/businesses/:businessId/share-links/:linkId/revoke',
    writeLimiter,
    validateParams(shareLinkParamsSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership || membership.role !== 'owner') {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Only business owners can revoke CA share links.'
            }
          });
        }

        const revoked = await store.revokeShareLink(
          ctx,
          req.params.businessId,
          req.params.linkId
        );
        if (!revoked) {
          return res.status(404).json({
            ok: false,
            error: { code: 'NOT_FOUND', message: 'Share link not found.' }
          });
        }

        await recordAuditEvent(store, ctx, {
          businessId: req.params.businessId,
          actorRole: membership.role,
          action: 'share_link.revoked',
          entityType: 'share_link',
          entityId: revoked.id,
          metadata: { runId: revoked.run_id }
        });

        return res.json({ ok: true, link: revoked });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/businesses/:businessId/runs/:runId/ca-pack',
    writeLimiter,
    validateParams(runParamsSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership) {
          return res.status(403).json({
            ok: false,
            error: { code: 'FORBIDDEN', message: 'You do not have access to this business.' }
          });
        }

        const [bizBundle, runBundle] = await Promise.all([
          store.getBusinessBundle(ctx, req.params.businessId),
          store.getRunWithTransactions(ctx, req.params.businessId, req.params.runId)
        ]);

        if (!bizBundle || !runBundle) {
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
              message: 'CA users can download CA Packs only after the owner marks the run Reviewed.'
            }
          });
        }

        if (warningCount > 0 && run.approval_status !== 'reviewed') {
          return res.status(409).json({
            ok: false,
            error: {
              code: 'APPROVAL_REQUIRED',
              message: `This run has ${warningCount} warning(s). Owner approval is required before downloading the CA Pack.`
            }
          });
        }

        const primaryGstin =
          bizBundle.gstins.find((g) => g.id === run.gstin_registration_id)?.gstin ||
          bizBundle.gstins.find((g) => g.is_primary)?.gstin ||
          bizBundle.gstins[0]?.gstin ||
          'N/A';

        const rulesVersionRecord = await store.getRulesVersion(ctx, run.rules_version);
        const effectiveTxs = transactions.map((t) => t.effective_json || t);

        const archive = await generateCaPackArchive({
          business: bizBundle.business,
          gstin: primaryGstin,
          run,
          upload,
          transactions: effectiveTxs,
          rulesVersionRecord,
          exportedBy: ctx.user.email || ctx.user.id,
          maskBuyerPii: false
        });

        const storagePath = `${req.params.businessId}/${run.period}/ca-packs/${run.id}-${crypto.randomUUID()}.zip`;
        await store.uploadExportObject(ctx, {
          businessId: req.params.businessId,
          runId: run.id,
          storagePath,
          contentType: 'application/zip',
          buffer: archive.zipBuffer
        });

        const exportRecord = await store.recordExport(ctx, {
          businessId: req.params.businessId,
          runId: run.id,
          exportType: 'ca_pack',
          period: run.period,
          engineVersion: run.engine_version,
          rulesVersion: run.rules_version,
          checksum: archive.checksum,
          storagePath,
          createdAt: archive.exportedAt
        });

        await recordAuditEvent(store, ctx, {
          businessId: req.params.businessId,
          actorRole: membership.role,
          action: 'ca_pack.exported',
          entityType: 'export',
          entityId: exportRecord.id,
          metadata: {
            runId: run.id,
            period: run.period,
            rulesVersion: run.rules_version,
            checksum: archive.checksum,
            storagePath
          }
        });

        res.setHeader('Content-Type', 'application/zip');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="gstflow-ca-pack-${run.period}-v${run.upload_version || 1}.zip"`
        );
        res.setHeader('X-Export-Id', exportRecord.id);
        res.setHeader('X-Export-Storage-Path', storagePath);
        res.setHeader('X-Export-Checksum', archive.checksum);
        res.setHeader('X-Rules-Version', run.rules_version);
        return res.send(archive.zipBuffer);
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  return router;
}

export function createPublicShareRouter({ store, shareLimiter = null, shareLockout = null }) {
  const router = express.Router();
  if (shareLockout) {
    router.use('/share', shareLockout);
  }
  if (shareLimiter) {
    router.use('/share', shareLimiter);
  }

  router.get('/share/:token', async (req, res) => {
    try {
      const tokenHash = hashShareToken(req.params.token);
      const passcode = req.get('x-share-passcode') || '';
      const ipHash = hashClientAttribute(req.ip || req.socket?.remoteAddress || '');
      const userAgentHash = hashClientAttribute(req.get('user-agent') || '');
      const snapshot = await store.resolveShareSnapshot(tokenHash, {
        passcode,
        ipHash,
        userAgentHash
      });
      if (!snapshot) {
        return res.status(404).json({
          ok: false,
          error: {
            code: 'SHARE_LINK_NOT_FOUND',
            message: 'Share link not found or unavailable.'
          }
        });
      }

      const primaryGstin =
        snapshot.gstins.find((g) => g.id === snapshot.run.gstin_registration_id)?.gstin ||
        snapshot.gstins.find((g) => g.is_primary)?.gstin ||
        snapshot.gstins[0]?.gstin ||
        'N/A';

      const canonicalTxs = snapshot.transactions.map((row) => row.effective_json || row);
      const checksum = computeDeterministicBatchChecksum({
        businessId: snapshot.business.id,
        gstin: primaryGstin,
        period: snapshot.run.period,
        runId: snapshot.run.id,
        engineVersion: snapshot.run.engine_version,
        rulesVersion: snapshot.run.rules_version,
        transactions: canonicalTxs,
        summaries: snapshot.run.summaries_json
      });

      const txs = canonicalTxs.map((eff) =>
        snapshot.link.mask_buyer_pii ? maskTransactionBuyerPii(eff) : eff
      );

      return res.json({
        ok: true,
        notice: 'Prepared data, not a GST return. Verify with your CA before filing.',
        shareLink: {
          id: snapshot.link.id,
          expiresAt: snapshot.link.expires_at,
          maskBuyerPii: snapshot.link.mask_buyer_pii,
          accessCount: snapshot.link.access_count,
          lastAccessedAt: snapshot.link.last_accessed_at
        },
        business: {
          id: snapshot.business.id,
          legalName: snapshot.business.legal_name,
          gstin: primaryGstin
        },
        run: {
          id: snapshot.run.id,
          period: snapshot.run.period,
          uploadVersion: snapshot.run.upload_version || 1,
          approvalStatus: snapshot.run.approval_status,
          reviewedAt: snapshot.run.reviewed_at,
          engineVersion: snapshot.run.engine_version,
          rulesVersion: snapshot.run.rules_version,
          checksum,
          counts: snapshot.run.counts_json,
          summaries: snapshot.run.summaries_json
        },
        rulesVersion: snapshot.rulesVersionRecord,
        transactions: txs
      });
    } catch (err) {
      return handleRouteError(res, err);
    }
  });

  router.get('/share/:token/ca-pack', async (req, res) => {
    try {
      const tokenHash = hashShareToken(req.params.token);
      const passcode = req.get('x-share-passcode') || '';
      const ipHash = hashClientAttribute(req.ip || req.socket?.remoteAddress || '');
      const userAgentHash = hashClientAttribute(req.get('user-agent') || '');
      const snapshot = await store.resolveShareSnapshot(tokenHash, {
        passcode,
        ipHash,
        userAgentHash
      });
      if (!snapshot) {
        return res.status(404).json({
          ok: false,
          error: {
            code: 'SHARE_LINK_NOT_FOUND',
            message: 'Share link not found or unavailable.'
          }
        });
      }

      const primaryGstin =
        snapshot.gstins.find((g) => g.id === snapshot.run.gstin_registration_id)?.gstin ||
        snapshot.gstins.find((g) => g.is_primary)?.gstin ||
        snapshot.gstins[0]?.gstin ||
        'N/A';

      const effectiveTxs = snapshot.transactions.map((t) => t.effective_json || t);
      const archive = await generateCaPackArchive({
        business: snapshot.business,
        gstin: primaryGstin,
        run: snapshot.run,
        upload: snapshot.upload,
        transactions: effectiveTxs,
        rulesVersionRecord: snapshot.rulesVersionRecord,
        exportedBy: `ShareLink:${snapshot.link.id}`,
        maskBuyerPii: Boolean(snapshot.link.mask_buyer_pii)
      });

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="gstflow-ca-pack-${snapshot.run.period}-v${snapshot.run.upload_version || 1}.zip"`
      );
      res.setHeader('X-Export-Checksum', archive.checksum);
      res.setHeader('X-Rules-Version', snapshot.run.rules_version);
      return res.send(archive.zipBuffer);
    } catch (err) {
      return handleRouteError(res, err);
    }
  });

  return router;
}
