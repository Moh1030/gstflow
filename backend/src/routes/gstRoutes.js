import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import {
  processBatch,
  TAX_RULES_VERSIONS,
  HSN_RATE_TABLE,
  compareMonthlyPeriods,
  detectBatchAnomalies
} from '@gstflow/gst-engine';
import { getAnomalyConfig } from '../config/anomalyConfig.js';
import {
  parseCsvReport,
  REPORT_MAPPINGS,
  CANONICAL_MAPPING_FIELDS,
  previewMappedRows
} from '../services/parser/index.js';
import {
  buildValidatedTemplateConfig
} from '../services/templates/mappingTemplateService.js';
import {
  previewMappingSchema,
  statelessAnalyzeBatchSchema,
  statelessAccountingExportSchema
} from '../validation/schemas.js';
import {
  exportBatchToBuffer,
  loadCaChecklistAssumptions
} from '../services/export/index.js';
import {
  exportToTallyXml,
  exportToZohoBooksCsv,
  exportToBusyExcelBuffer
} from '../services/export/accountingExportService.js';
import { getFeatureFlags } from '../config/featureFlags.js';
import { generateCaPackArchive } from '../services/share/caPackService.js';
import { verifyUploadedExportBuffer } from '../services/export/signingService.js';

import { validateBody } from '../middleware/validate.js';
import {
  csvPayloadSchema,
  exportPayloadSchema,
  statelessRevalidateBodySchema
} from '../validation/schemas.js';
import { isSupabaseConfigured } from '../config/env.js';
import { createAdminSupabaseClient } from '../db/supabaseClient.js';
import { computeDeterministicBatchChecksum } from '../services/rules/rulesVersioningService.js';
import { ENGINE_VERSION } from '../services/history/uploadIngestionService.js';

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

function extractCsvInput(req) {
  if (req.file) {
    return {
      isSample: false,
      input: req.file.buffer,
      fileName: req.file.originalname,
      mimeType: req.file.mimetype
    };
  }

  if (req.body?.useSample) {
    const buffer = fs.readFileSync(SAMPLE_CSV_PATH);
    return {
      isSample: true,
      input: buffer,
      fileName: 'sample-amazon-mtr.csv',
      mimeType: 'text/csv'
    };
  }

  if (typeof req.body?.csvText === 'string') {
    return {
      isSample: Boolean(req.body.isSample),
      input: req.body.csvText,
      fileName: req.body.fileName || 'uploaded.csv',
      mimeType: 'text/csv'
    };
  }

  return null;
}

function extractAvailablePeriods(transactions) {
  const months = new Set();
  for (const tx of transactions) {
    if (typeof tx.invoiceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(tx.invoiceDate)) {
      months.add(tx.invoiceDate.slice(0, 7));
    }
  }
  return Array.from(months).sort();
}

export function createGstRouter({ featureFlags = {}, readinessCheck = null } = {}) {
  const router = express.Router();

  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'gstflow-backend',
      supabaseConfigured: isSupabaseConfigured(),
      featureFlags: getFeatureFlags(featureFlags)
    });
  });

  router.get('/health/ready', async (_req, res) => {
    const timestamp = new Date().toISOString();
    const engineOk = Array.isArray(TAX_RULES_VERSIONS) && TAX_RULES_VERSIONS.length > 0;
    const supabaseConfigured = isSupabaseConfigured();

    if (!engineOk) {
      return res.status(503).json({
        ok: false,
        status: 'not_ready',
        mode: supabaseConfigured ? 'supabase' : 'stateless',
        checks: { engine: 'error', supabase: supabaseConfigured ? 'unknown' : 'not_configured' },
        timestamp
      });
    }

    if (readinessCheck) {
      try {
        const result = await readinessCheck();
        if (result === false || result?.ok === false) {
          return res.status(503).json({
            ok: false,
            status: 'not_ready',
            mode: supabaseConfigured ? 'supabase' : 'stateless',
            checks: { engine: 'ok', supabase: 'error' },
            timestamp
          });
        }
        return res.json({
          ok: true,
          status: 'ready',
          mode: supabaseConfigured ? 'supabase' : 'stateless',
          checks: { engine: 'ok', supabase: supabaseConfigured ? 'ok' : 'not_configured' },
          timestamp
        });
      } catch {
        return res.status(503).json({
          ok: false,
          status: 'not_ready',
          mode: supabaseConfigured ? 'supabase' : 'stateless',
          checks: { engine: 'ok', supabase: 'error' },
          timestamp
        });
      }
    }

    if (!supabaseConfigured) {
      return res.json({
        ok: true,
        status: 'ready',
        mode: 'stateless',
        checks: { engine: 'ok', supabase: 'not_configured' },
        timestamp
      });
    }

    try {
      const admin = createAdminSupabaseClient();
      if (!admin) {
        return res.status(503).json({
          ok: false,
          status: 'not_ready',
          mode: 'supabase',
          checks: { engine: 'ok', supabase: 'error' },
          timestamp
        });
      }
      const { error } = await admin
        .from('rules_versions')
        .select('version_id', { head: true, count: 'exact' })
        .limit(1);
      if (error) {
        return res.status(503).json({
          ok: false,
          status: 'not_ready',
          mode: 'supabase',
          checks: { engine: 'ok', supabase: 'error' },
          timestamp
        });
      }
      return res.json({
        ok: true,
        status: 'ready',
        mode: 'supabase',
        checks: { engine: 'ok', supabase: 'ok' },
        timestamp
      });
    } catch {
      return res.status(503).json({
        ok: false,
        status: 'not_ready',
        mode: 'supabase',
        checks: { engine: 'ok', supabase: 'error' },
        timestamp
      });
    }
  });

  router.get('/rules', (_req, res) => {
    const mappingsSummary = REPORT_MAPPINGS.map((m) => ({
      id: m.id,
      templateKey: m.templateKey || m.id,
      version: m.version || 1,
      marketplace: m.marketplace,
      displayName: m.displayName,
      requiredColumns: m.requiredColumns,
      knownOptionalColumns: m.knownOptionalColumns,
      fieldMap: m.fieldMap,
      gstRateColumns: m.gstRateColumns,
      reportedTaxMap: m.reportedTaxMap,
      creditNoteConfig: m.creditNoteConfig
    }));

    res.json({
      ok: true,
      taxRules: TAX_RULES_VERSIONS,
      hsnRateTable: HSN_RATE_TABLE,
      reportMappings: mappingsSummary,
      canonicalFields: CANONICAL_MAPPING_FIELDS,
      caChecklist: loadCaChecklistAssumptions(),
      featureFlags: getFeatureFlags(featureFlags)
    });
  });

  router.post(
    '/templates/preview',
    validateBody(previewMappingSchema),
    (req, res) => {
      try {
        const normalizedConfig = buildValidatedTemplateConfig(req.body.templateConfig, 1);
        const preview = previewMappedRows(req.body.csvText, normalizedConfig, 5);
        if (!preview.ok) {
          return res.status(400).json({ ok: false, error: preview.error });
        }
        return res.json({
          ok: true,
          meta: preview.meta,
          templateConfig: normalizedConfig,
          previewTransactions: preview.previewTransactions
        });
      } catch (err) {
        return res.status(err?.status || 400).json({
          ok: false,
          error: {
            code: err?.code || 'PREVIEW_FAILED',
            message: err?.message || 'Failed to preview template mapping.'
          }
        });
      }
    }
  );

  router.post(
    '/check-columns',
    upload.single('file'),
    (req, res, next) => (req.file ? next() : validateBody(csvPayloadSchema)(req, res, next)),
    (req, res) => {
    const payload = extractCsvInput(req);
    if (!payload) {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'NO_FILE_PROVIDED',
          message: 'Please upload a CSV file or select the SAMPLE report.'
        }
      });
    }

    let mappingTemplate = req.body?.mappingTemplate || null;
    if (typeof mappingTemplate === 'string') {
      try {
        mappingTemplate = JSON.parse(mappingTemplate);
      } catch {
        mappingTemplate = null;
      }
    }
    const strictUnknownColumns =
      req.body?.strictUnknownColumns === true || req.body?.strictUnknownColumns === 'true';

    const parsed = parseCsvReport(payload.input, {
      fileName: payload.fileName,
      mimeType: payload.mimeType,
      mappingTemplate,
      strictUnknownColumns
    });

    if (!parsed.ok) {
      return res.status(400).json({
        ok: false,
        error: parsed.error,
        canonicalFields: CANONICAL_MAPPING_FIELDS
      });
    }

    const mappingCfg = mappingTemplate || REPORT_MAPPINGS.find((m) => m.id === parsed.meta.reportType);

    return res.json({
      ok: true,
      isSample: payload.isSample,
      fileName: payload.fileName,
      meta: parsed.meta,
      requiredColumns: mappingCfg?.requiredColumns || [],
      mappedFields: Object.keys(mappingCfg?.fieldMap || {}),
      canonicalFields: CANONICAL_MAPPING_FIELDS
    });
  });

  router.post(
    '/process',
    upload.single('file'),
    (req, res, next) => (req.file ? next() : validateBody(csvPayloadSchema)(req, res, next)),
    (req, res) => {
    const payload = extractCsvInput(req);
    if (!payload) {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'NO_FILE_PROVIDED',
          message: 'Please upload a CSV file or select the SAMPLE report.'
        }
      });
    }

    let mappingTemplate = req.body?.mappingTemplate || null;
    if (typeof mappingTemplate === 'string') {
      try {
        mappingTemplate = JSON.parse(mappingTemplate);
      } catch {
        mappingTemplate = null;
      }
    }

    const parsed = parseCsvReport(payload.input, {
      fileName: payload.fileName,
      mimeType: payload.mimeType,
      mappingTemplate
    });

    if (!parsed.ok) {
      return res.status(400).json({
        ok: false,
        error: parsed.error
      });
    }

    const batch = processBatch(parsed.transactions);
    if (!batch.ok) {
      return res.status(400).json({
        ok: false,
        error: batch.error
      });
    }

    const periods = extractAvailablePeriods(batch.transactions);

    return res.json({
      ok: true,
      isSample: payload.isSample,
      fileName: payload.fileName,
      meta: parsed.meta,
      batch,
      periods
    });
  });

  router.post(
    '/revalidate-row',
    validateBody(statelessRevalidateBodySchema),
    (req, res) => {
      const { transactions, rowIndex, action, fieldName, afterValue, reason } = req.body;
      const targetIdx = transactions.findIndex((t) => Number(t.rowIndex) === rowIndex);
      if (targetIdx === -1) {
        return res.status(404).json({
          ok: false,
          error: { code: 'TRANSACTION_NOT_FOUND', message: 'Row not found in batch.' }
        });
      }

      const prevTx = transactions[targetIdx];
      const beforeSnapshot = {
        status: prevTx.validation?.status,
        category: prevTx.classification?.gstCategory,
        calculatedTax: prevTx.calculatedTax,
        issues: prevTx.validation?.issues || []
      };

      const rawBatch = transactions.map((tx, idx) => {
        const sourceSnapshot = tx.sourceSnapshot || {
          rowIndex: tx.rowIndex,
          sourceMarketplace: tx.sourceMarketplace,
          rawTransactionType: tx.rawTransactionType,
          transactionType: tx.rawTransactionType || tx.transactionType,
          invoiceNumber: tx.invoiceNumber,
          invoiceDate: tx.invoiceDate,
          originalInvoiceNumber: tx.originalInvoiceNumber,
          sellerGstin: tx.sellerGstin,
          shipFromStateCode: tx.shipFromStateCode,
          placeOfSupplyCode: tx.placeOfSupplyCode,
          buyerGstin: tx.buyerGstin,
          buyerName: tx.buyerName,
          hsnCode: tx.hsnCode,
          sku: tx.sku,
          gstRate: tx.gstRate,
          taxableValue: tx.taxableValue,
          principalAmount: tx.principalAmount,
          shippingAmount: tx.shippingAmount,
          discountAmount: tx.discountAmount,
          reportedTax: tx.reportedTax
        };

        if (idx === targetIdx) {
          if (action === 'revert') {
            return { ...sourceSnapshot };
          }
          if (fieldName) {
            const nextVal =
              afterValue === null || afterValue === undefined || String(afterValue).trim() === ''
                ? fieldName === 'hsnCode' || fieldName === 'invoiceDate'
                  ? ''
                  : null
                : fieldName === 'gstRate' && Number.isFinite(Number(afterValue))
                  ? Number(afterValue)
                  : String(afterValue).trim();

            return {
              ...tx,
              [fieldName]: nextVal,
              ...(fieldName === 'transactionType' ? { rawTransactionType: nextVal } : {})
            };
          }
        }
        return tx;
      });

      const reprocessed = processBatch(rawBatch);
      if (!reprocessed.ok) {
        return res.status(400).json({ ok: false, error: reprocessed.error });
      }

      const mergedTransactions = reprocessed.transactions.map((tx, idx) => {
        const orig = transactions[idx];
        const sourceSnapshot = orig.sourceSnapshot || {
          rowIndex: orig.rowIndex,
          sourceMarketplace: orig.sourceMarketplace,
          rawTransactionType: orig.rawTransactionType,
          transactionType: orig.rawTransactionType || orig.transactionType,
          invoiceNumber: orig.invoiceNumber,
          invoiceDate: orig.invoiceDate,
          originalInvoiceNumber: orig.originalInvoiceNumber,
          sellerGstin: orig.sellerGstin,
          shipFromStateCode: orig.shipFromStateCode,
          placeOfSupplyCode: orig.placeOfSupplyCode,
          buyerGstin: orig.buyerGstin,
          buyerName: orig.buyerName,
          hsnCode: orig.hsnCode,
          sku: orig.sku,
          gstRate: orig.gstRate,
          taxableValue: orig.taxableValue,
          principalAmount: orig.principalAmount,
          shippingAmount: orig.shippingAmount,
          discountAmount: orig.discountAmount,
          reportedTax: orig.reportedTax
        };

        const isEdited =
          idx === targetIdx ? action === 'edit' : Boolean(orig.isEdited);

        return {
          ...tx,
          isEdited,
          sourceSnapshot,
          lastEditReason: idx === targetIdx && action === 'edit' ? reason : orig.lastEditReason || null
        };
      });

      return res.json({
        ok: true,
        before: beforeSnapshot,
        after: mergedTransactions[targetIdx],
        batch: {
          ...reprocessed,
          transactions: mergedTransactions
        }
      });
    }
  );

  router.post('/export', validateBody(exportPayloadSchema), async (req, res) => {
    try {
      const { batch, meta, period } = req.body;
      const rulesVersion = TAX_RULES_VERSIONS[0]?.versionId || '2026.04.1';
      const exportedAt = new Date().toISOString();
      const firstGstin =
        batch?.transactions?.find((t) => t.sellerGstin)?.sellerGstin || '—';
      const resolvedPeriod = period && period !== 'ALL' ? period : 'ALL';
      const checksum = computeDeterministicBatchChecksum({
        businessId: 'stateless',
        gstin: firstGstin,
        period: resolvedPeriod,
        runId: 'stateless-session',
        engineVersion: ENGINE_VERSION,
        rulesVersion,
        transactions: batch?.transactions || [],
        summaries: batch?.summaries || null
      });

      const exportMetadata = {
        businessName: 'Stateless Session',
        gstin: firstGstin,
        period: resolvedPeriod,
        runId: 'stateless-session',
        engineVersion: ENGINE_VERSION,
        rulesVersion,
        exportedAt,
        exportedBy: 'Stateless User',
        checksum
      };

      const buffer = await exportBatchToBuffer(batch, {
        reportMeta: meta || null,
        period: period && period !== 'ALL' ? period : undefined,
        exportMetadata
      });

      const safePeriod =
        period && period !== 'ALL'
          ? String(period).replace(/[^0-9A-Za-z_-]/g, '')
          : 'all-periods';
      const filename = `gstflow-preparation-${safePeriod}.xlsx`;

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('X-Export-Checksum', checksum);
      res.setHeader('X-Engine-Version', ENGINE_VERSION);
      res.setHeader('X-Rules-Version', rulesVersion);
      return res.send(buffer);
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: {
          code: 'EXPORT_FAILED',
          message: err?.message || 'Failed to generate Excel workbook.'
        }
      });
    }
  });

  router.post('/ca-pack', validateBody(exportPayloadSchema), async (req, res) => {
    try {
      const { batch, meta, period } = req.body;
      const rulesVersion = TAX_RULES_VERSIONS[0]?.versionId || '2026.04.1';
      const firstGstin =
        batch?.transactions?.find((t) => t.sellerGstin)?.sellerGstin || '—';
      const resolvedPeriod = period && period !== 'ALL' ? period : 'ALL';

      const archive = await generateCaPackArchive({
        business: { id: 'stateless', legal_name: 'Stateless Session' },
        gstin: firstGstin,
        run: {
          id: 'stateless-session',
          period: resolvedPeriod,
          upload_version: 1,
          approval_status: 'reviewed',
          reviewed_at: null,
          engine_version: ENGINE_VERSION,
          rules_version: rulesVersion,
          mapping_template_version: meta?.mappingTemplateVersion || 1,
          counts_json: batch.summaries?.statusCounts || {},
          summaries_json: batch.summaries
        },
        upload: { file_name: meta?.reportDisplayName || 'Stateless Session Report' },
        transactions: batch.transactions || [],
        rulesVersionRecord: TAX_RULES_VERSIONS[0] || { versionId: rulesVersion },
        exportedBy: 'Stateless User',
        maskBuyerPii: false
      });

      const safePeriod =
        period && period !== 'ALL'
          ? String(period).replace(/[^0-9A-Za-z_-]/g, '')
          : 'all-periods';
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="gstflow-ca-pack-${safePeriod}.zip"`
      );
      res.setHeader('X-Export-Checksum', archive.checksum);
      res.setHeader('X-Engine-Version', ENGINE_VERSION);
      res.setHeader('X-Rules-Version', rulesVersion);
      return res.send(archive.zipBuffer);
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: {
          code: 'CA_PACK_FAILED',
          message: err?.message || 'Failed to generate CA Pack archive.'
        }
      });
    }
  });

  router.post(
    '/analyze-batch',
    validateBody(statelessAnalyzeBatchSchema),
    (req, res) => {
      const { transactions, currentPeriod, previousPeriod, config } = req.body;
      const periods = extractAvailablePeriods(transactions);
      const resolvedCurr =
        currentPeriod && currentPeriod !== 'ALL'
          ? currentPeriod
          : periods[periods.length - 1] || 'ALL';
      const resolvedPrev =
        previousPeriod && previousPeriod !== 'ALL'
          ? previousPeriod
          : periods.length >= 2
            ? periods[periods.indexOf(resolvedCurr) - 1] || periods[periods.length - 2]
            : null;

      const scope = (p) =>
        p && p !== 'ALL'
          ? transactions.filter((t) => typeof t.invoiceDate === 'string' && t.invoiceDate.startsWith(p))
          : transactions;

      const currTxs = scope(resolvedCurr);
      const prevTxs = resolvedPrev && resolvedPrev !== resolvedCurr ? scope(resolvedPrev) : [];

      const anomalyReport = detectBatchAnomalies(currTxs, {
        previousTransactions: prevTxs,
        config: getAnomalyConfig(config)
      });

      const comparison =
        prevTxs.length > 0
          ? compareMonthlyPeriods({
              previousPeriod: resolvedPrev,
              previousTransactions: prevTxs,
              currentPeriod: resolvedCurr,
              currentTransactions: currTxs
            })
          : null;

      return res.json({
        ok: true,
        periods,
        currentPeriod: resolvedCurr,
        previousPeriod: resolvedPrev,
        comparison,
        anomalies: anomalyReport
      });
    }
  );

  router.post(
    '/accounting-export',
    validateBody(statelessAccountingExportSchema),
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

      try {
        const { batch, period, format, ledgerConfig } = req.body;
        const safePeriod =
          period && period !== 'ALL'
            ? String(period).replace(/[^0-9A-Za-z_-]/g, '')
            : 'all-periods';

        if (format === 'tally_xml') {
          const xml = exportToTallyXml(batch, { ledgerConfig });
          res.setHeader('Content-Type', 'application/xml; charset=utf-8');
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="gstflow-tally-${safePeriod}.xml"`
          );
          return res.send(xml);
        }

        if (format === 'zoho_csv') {
          const zoho = exportToZohoBooksCsv(batch, { ledgerConfig });
          res.setHeader('Content-Type', 'application/zip');
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="gstflow-zoho-books-${safePeriod}.zip"`
          );
          return res.send(zoho.zipBuffer);
        }

        const busyBuf = await exportToBusyExcelBuffer(batch, { ledgerConfig });
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        );
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="gstflow-busy-${safePeriod}.xlsx"`
        );
        return res.send(busyBuf);
      } catch (err) {
        return res.status(500).json({
          ok: false,
          error: {
            code: 'ACCOUNTING_EXPORT_FAILED',
            message: err?.message || 'Failed to generate accounting export.'
          }
        });
      }
    }
  );

  router.post(
    '/verify-file',
    upload.single('file'),
    async (req, res) => {
      if (!req.file?.buffer || req.file.buffer.length === 0) {
        return res.status(400).json({
          ok: false,
          error: {
            code: 'NO_FILE_PROVIDED',
            message: 'Upload a GSTFlow .xlsx export or .zip CA Pack file to verify.'
          }
        });
      }

      try {
        const result = await verifyUploadedExportBuffer(req.file.buffer);
        return res.json({
          ok: true,
          ...result
        });
      } catch {
        return res.json({
          ok: true,
          status: 'unknown',
          fileType: 'unsupported',
          reason: 'UNABLE_TO_VERIFY'
        });
      }
    }
  );

  return router;
}
