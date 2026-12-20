import express from 'express';
import { compareMonthlyPeriods, detectBatchAnomalies } from '@gstflow/gst-engine';
import { validateParams, validateQuery } from '../middleware/validate.js';
import {
  uuidParamSchema,
  runParamsSchema,
  compareVersionsQuerySchema,
  runAnomaliesQuerySchema
} from '../validation/schemas.js';
import { getAnomalyConfig } from '../config/anomalyConfig.js';

function handleRouteError(res, err) {
  const status = err?.status || 500;
  const code = err?.code || 'INTERNAL_ERROR';
  const message =
    status >= 500
      ? 'Unexpected server error while running deterministic analysis.'
      : err?.message || 'Request rejected.';
  return res.status(status).json({
    ok: false,
    error: { code, message }
  });
}

export function createAnalysisRouter({ store }) {
  const router = express.Router();

  router.get(
    '/businesses/:businessId/anomalies/config',
    validateParams(uuidParamSchema),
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
        return res.json({ ok: true, config: getAnomalyConfig() });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.get(
    '/businesses/:businessId/compare-months',
    validateParams(uuidParamSchema),
    validateQuery(compareVersionsQuerySchema),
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

        const prevTxs = (baseBundle.transactions || []).map((t) => t.effective_json || t);
        const currTxs = (targetBundle.transactions || []).map((t) => t.effective_json || t);

        const comparison = compareMonthlyPeriods({
          previousPeriod: baseBundle.run.period,
          previousTransactions: prevTxs,
          currentPeriod: targetBundle.run.period,
          currentTransactions: currTxs
        });

        const anomalyReport = detectBatchAnomalies(currTxs, {
          previousTransactions: prevTxs,
          config: getAnomalyConfig(req.query)
        });

        return res.json({
          ok: true,
          baseRunId: baseBundle.run.id,
          targetRunId: targetBundle.run.id,
          comparison,
          anomalies: anomalyReport
        });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.get(
    '/businesses/:businessId/runs/:runId/anomalies',
    validateParams(runParamsSchema),
    validateQuery(runAnomaliesQuerySchema),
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

        const currBundle = await store.getRunWithTransactions(
          ctx,
          req.params.businessId,
          req.params.runId
        );
        if (!currBundle) {
          return res.status(404).json({
            ok: false,
            error: { code: 'RUN_NOT_FOUND', message: 'Processing run not found.' }
          });
        }

        let prevTxs = [];
        let previousPeriod = null;
        let previousRunId = req.query?.previousRunId || null;

        if (!previousRunId) {
          const history = await store.listHistory(ctx, req.params.businessId);
          const priorEntry = history
            .filter(
              (h) =>
                h.upload?.is_current &&
                h.run &&
                h.run.period < currBundle.run.period
            )
            .sort((a, b) => b.run.period.localeCompare(a.run.period))[0];
          if (priorEntry) {
            previousRunId = priorEntry.run.id;
          }
        }

        if (previousRunId) {
          const prevBundle = await store.getRunWithTransactions(
            ctx,
            req.params.businessId,
            previousRunId
          );
          if (prevBundle) {
            previousPeriod = prevBundle.run.period;
            prevTxs = (prevBundle.transactions || []).map((t) => t.effective_json || t);
          }
        }

        const currTxs = (currBundle.transactions || []).map((t) => t.effective_json || t);
        const config = getAnomalyConfig({
          largeInvoiceAbsoluteInr: req.query?.largeInvoiceAbsoluteInr,
          largeInvoiceMedianMultiplier: req.query?.largeInvoiceMedianMultiplier,
          invoiceGapThreshold: req.query?.invoiceGapThreshold,
          highReturnRatePercent: req.query?.highReturnRatePercent,
          highReturnMinGrossSaleInr: req.query?.highReturnMinGrossSaleInr
        });

        const report = detectBatchAnomalies(currTxs, {
          previousTransactions: prevTxs,
          config
        });

        return res.json({
          ok: true,
          runId: currBundle.run.id,
          period: currBundle.run.period,
          previousRunId,
          previousPeriod,
          ...report
        });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  return router;
}
