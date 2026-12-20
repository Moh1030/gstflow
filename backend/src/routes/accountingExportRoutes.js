import express from 'express';
import { validateBody, validateParams } from '../middleware/validate.js';
import {
  runParamsSchema,
  accountingExportRunBodySchema
} from '../validation/schemas.js';
import { getFeatureFlags } from '../config/featureFlags.js';
import {
  exportToTallyXml,
  exportToZohoBooksCsv,
  exportToBusyExcelBuffer
} from '../services/export/accountingExportService.js';
import { recordAuditEvent } from '../services/audit/auditService.js';

function handleRouteError(res, err) {
  const status = err?.status || 500;
  const code = err?.code || 'INTERNAL_ERROR';
  const message =
    status >= 500
      ? 'Unexpected server error while generating accounting export.'
      : err?.message || 'Request rejected.';
  return res.status(status).json({
    ok: false,
    error: { code, message }
  });
}

export function createAccountingExportRouter({ store, writeLimiter, featureFlags = {} }) {
  const router = express.Router();

  router.post(
    '/businesses/:businessId/runs/:runId/accounting-export',
    writeLimiter,
    validateParams(runParamsSchema),
    validateBody(accountingExportRunBodySchema),
    async (req, res) => {
      const flags = getFeatureFlags(featureFlags);
      if (!flags.accountingExport) {
        return res.status(403).json({
          ok: false,
          error: {
            code: 'FEATURE_DISABLED',
            message:
              'Accounting software export (Stage 10e) is disabled by default. Set FEATURE_ACCOUNTING_EXPORT=true after verifying ledger names in docs/export-formats.md.'
          }
        });
      }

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

        const { run, transactions } = runBundle;
        const warningCount = Number(run.counts_json?.warning || 0);

        if (membership.role === 'ca_readonly' && run.approval_status !== 'reviewed') {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'APPROVAL_REQUIRED',
              message: 'CA users can export only after the owner marks the run Reviewed.'
            }
          });
        }

        if (warningCount > 0 && run.approval_status !== 'reviewed') {
          return res.status(409).json({
            ok: false,
            error: {
              code: 'APPROVAL_REQUIRED',
              message: `This run has ${warningCount} warning(s). Owner approval is required before exporting.`
            }
          });
        }

        const effectiveTxs = transactions.map((t) => t.effective_json || t);
        const batchResult = {
          ok: true,
          transactions: effectiveTxs,
          summaries: run.summaries_json
        };

        const ledgerConfig = {
          companyName: bizBundle.business.legal_name,
          ...(req.body.ledgerConfig || {})
        };
        const { format } = req.body;

        await recordAuditEvent(store, ctx, {
          businessId: req.params.businessId,
          actorRole: membership.role,
          action: 'accounting_export.created',
          entityType: 'processing_run',
          entityId: run.id,
          metadata: {
            format,
            period: run.period,
            rulesVersion: run.rules_version
          }
        });

        if (format === 'tally_xml') {
          const xml = exportToTallyXml(batchResult, { ledgerConfig });
          res.setHeader('Content-Type', 'application/xml; charset=utf-8');
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="gstflow-tally-${run.period}.xml"`
          );
          return res.send(xml);
        }

        if (format === 'zoho_csv') {
          const zoho = exportToZohoBooksCsv(batchResult, { ledgerConfig });
          res.setHeader('Content-Type', 'application/zip');
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="gstflow-zoho-books-${run.period}.zip"`
          );
          return res.send(zoho.zipBuffer);
        }

        const busyBuf = await exportToBusyExcelBuffer(batchResult, { ledgerConfig });
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        );
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="gstflow-busy-${run.period}.xlsx"`
        );
        return res.send(busyBuf);
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  return router;
}
