import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { validateBody, validateParams, validateQuery } from '../middleware/validate.js';
import {
  uuidParamSchema,
  runParamsSchema,
  compareVersionsQuerySchema,
  buyerGstinSearchQuerySchema,
  versionedUploadBodySchema
} from '../validation/schemas.js';
import { ingestVersionedUpload } from '../services/history/uploadIngestionService.js';
import { compareRunVersions } from '../services/history/versionDiffService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE_CSV_PATH = path.resolve(
  __dirname,
  '../services/parser/__tests__/fixtures/sample-amazon-mtr.csv'
);

const maxUploadMb = Number(process.env.MAX_UPLOAD_SIZE_MB || 10);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: maxUploadMb * 1024 * 1024
  }
});

function handleRouteError(res, err) {
  const status = err?.status || 500;
  const code = err?.code || 'INTERNAL_ERROR';
  const message =
    status >= 500
      ? 'Unexpected server error while processing request.'
      : err?.message || 'Request rejected.';
  return res.status(status).json({
    ok: false,
    error: {
      code,
      message,
      ...(err?.details ? { details: err.details } : {})
    }
  });
}

function resolveUploadBuffer(req) {
  if (req.file) {
    return {
      isSample: false,
      fileBuffer: req.file.buffer,
      fileName: req.file.originalname,
      mimeType: req.file.mimetype
    };
  }
  if (req.body?.useSample) {
    return {
      isSample: true,
      fileBuffer: fs.readFileSync(SAMPLE_CSV_PATH),
      fileName: 'sample-amazon-mtr.csv',
      mimeType: 'text/csv'
    };
  }
  if (typeof req.body?.csvText === 'string') {
    return {
      isSample: false,
      fileBuffer: Buffer.from(req.body.csvText, 'utf8'),
      fileName: req.body.fileName || 'uploaded.csv',
      mimeType: 'text/csv'
    };
  }
  return null;
}

export function createHistoryRouter({ store, writeLimiter }) {
  const router = express.Router();

  router.post(
    '/businesses/:businessId/uploads',
    writeLimiter,
    validateParams(uuidParamSchema),
    upload.single('file'),
    (req, res, next) =>
      req.file ? next() : validateBody(versionedUploadBodySchema)(req, res, next),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const membership = await store.getMembership(ctx, req.params.businessId);
        if (!membership || !['owner', 'staff'].includes(membership.role)) {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Only owners or staff can upload GST reports.'
            }
          });
        }

        const resolved = resolveUploadBuffer(req);
        if (!resolved) {
          return res.status(400).json({
            ok: false,
            error: {
              code: 'NO_FILE_PROVIDED',
              message: 'Select a CSV file or load the SAMPLE report to upload.'
            }
          });
        }

        const explicitPeriod = req.body?.period || null;
        const gstinRegistrationId = req.body?.gstinRegistrationId || null;
        const mappingTemplateId = req.body?.mappingTemplateId || null;
        const strictUnknownColumns =
          req.body?.strictUnknownColumns === true || req.body?.strictUnknownColumns === 'true';

        const ingested = await ingestVersionedUpload(store, ctx, {
          businessId: req.params.businessId,
          gstinRegistrationId,
          fileBuffer: resolved.fileBuffer,
          fileName: resolved.fileName,
          mimeType: resolved.mimeType,
          explicitPeriod,
          actorRole: membership.role,
          mappingTemplateId,
          strictUnknownColumns
        });

        return res.status(201).json({
          ok: true,
          isSample: resolved.isSample,
          ...ingested
        });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.get(
    '/businesses/:businessId/history',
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
        const history = await store.listHistory(ctx, req.params.businessId);
        return res.json({ ok: true, history });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.get(
    '/businesses/:businessId/runs/:runId',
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
        const bundle = await store.getRunWithTransactions(
          ctx,
          req.params.businessId,
          req.params.runId
        );
        if (!bundle) {
          return res.status(404).json({
            ok: false,
            error: { code: 'NOT_FOUND', message: 'Processing run not found.' }
          });
        }
        return res.json({ ok: true, ...bundle });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.get(
    '/businesses/:businessId/runs/:runId/search',
    validateParams(runParamsSchema),
    validateQuery(buyerGstinSearchQuerySchema),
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
        const matches = await store.findTransactionsByBuyerGstin(
          ctx,
          req.params.businessId,
          req.params.runId,
          req.query.buyerGstin
        );
        return res.json({ ok: true, transactions: matches });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.get(
    '/businesses/:businessId/versions/compare',
    validateParams(uuidParamSchema),
    validateQuery(compareVersionsQuerySchema),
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

        const [baseBundle, targetBundle] = await Promise.all([
          store.getRunWithTransactions(ctx, req.params.businessId, req.query.baseRunId),
          store.getRunWithTransactions(ctx, req.params.businessId, req.query.targetRunId)
        ]);

        if (!baseBundle || !targetBundle) {
          return res.status(404).json({
            ok: false,
            error: {
              code: 'RUN_NOT_FOUND',
              message: 'One or both processing runs were not found for this business.'
            }
          });
        }

        if (baseBundle.run.period !== targetBundle.run.period) {
          return res.status(400).json({
            ok: false,
            error: {
              code: 'PERIOD_MISMATCH',
              message: `Compare requires two versions from the same period (${baseBundle.run.period} vs ${targetBundle.run.period}).`
            }
          });
        }

        const diff = compareRunVersions(
          baseBundle.run,
          baseBundle.transactions,
          targetBundle.run,
          targetBundle.transactions
        );

        return res.json({ ok: true, diff });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  return router;
}
