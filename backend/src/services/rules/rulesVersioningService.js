import crypto from 'node:crypto';
import { processBatch, TAX_RULES_VERSIONS, HSN_RATE_TABLE } from '@gstflow/gst-engine';
import { rupeesToPaise } from '../../config/env.js';
import { buildTransactionInsertRows, ENGINE_VERSION } from '../history/uploadIngestionService.js';
import { recordAuditEvent } from '../audit/auditService.js';

/**
 * Computes a deterministic SHA-256 checksum over the canonical processed dataset + rules_version.
 * Same input + same rules_version always yields the identical checksum.
 */
export function computeDeterministicBatchChecksum({
  businessId,
  gstin,
  period,
  runId,
  engineVersion,
  rulesVersion,
  transactions,
  summaries
}) {
  const canonicalPayload = {
    businessId: businessId || null,
    gstin: gstin || null,
    period: period || null,
    runId: runId || null,
    engineVersion,
    rulesVersion,
    summaries: summaries?.reportableTotals || null,
    rows: transactions.map((t) => ({
      rowIndex: t.rowIndex,
      invoiceNumber: t.invoiceNumber,
      invoiceDate: t.invoiceDate,
      transactionType: t.transactionType,
      gstCategory: t.classification?.gstCategory,
      supplyType: t.classification?.supplyType,
      taxableValue: t.calculatedTax?.taxableValue,
      igst: t.calculatedTax?.igst,
      cgst: t.calculatedTax?.cgst,
      sgst: t.calculatedTax?.sgst,
      totalTax: t.calculatedTax?.totalTax,
      status: t.validation?.status,
      isEdited: Boolean(t.isEdited || t.is_edited)
    }))
  };

  return crypto.createHash('sha256').update(JSON.stringify(canonicalPayload)).digest('hex');
}

export function buildDefaultRulesSeeds() {
  return TAX_RULES_VERSIONS.map((r) => ({
    version_id: r.id,
    description: r.description,
    valid_from: r.valid_from,
    valid_to: r.valid_to,
    allowed_rates_bps_json: r.allowedRates.map((rate) => Math.round(rate * 100)),
    b2cl_threshold_paise: rupeesToPaise(r.b2clThresholdInr),
    tax_comparison_tolerance_paise: rupeesToPaise(r.taxComparisonToleranceInr ?? 0.01),
    hsn_rate_table_json: HSN_RATE_TABLE
  }));
}

export function dbRuleToEngineConfig(dbRule) {
  if (!dbRule) return null;
  return {
    id: dbRule.version_id,
    description: dbRule.description,
    valid_from: dbRule.valid_from,
    valid_to: dbRule.valid_to,
    allowedRates: (dbRule.allowed_rates_bps_json || []).map((bps) => Number(bps) / 100),
    b2clThresholdInr: Number(dbRule.b2cl_threshold_paise) / 100,
    taxComparisonToleranceInr: Number(dbRule.tax_comparison_tolerance_paise ?? 1) / 100,
    taxMismatchToleranceInr: 1.0,
    hsnRateTable: Array.isArray(dbRule.hsn_rate_table_json) ? dbRule.hsn_rate_table_json : []
  };
}

/**
 * Re-runs an existing run using the exact rules_version it was originally processed with
 * (unless an explicit upgrade rulesVersionId is requested).
 */
export async function rerunProcessingRunWithPinnedRules(
  store,
  ctx,
  { businessId, runId, actorRole, rulesVersionOverride = null }
) {
  const bundle = await store.getRunWithTransactions(ctx, businessId, runId);
  if (!bundle) {
    const err = new Error('Processing run not found.');
    err.status = 404;
    err.code = 'RUN_NOT_FOUND';
    throw err;
  }

  if (typeof store.getPeriodLock === 'function') {
    const lock = await store.getPeriodLock(ctx, businessId, bundle.run.period);
    if (lock?.status === 'closed') {
      const err = new Error(
        `Period ${bundle.run.period} is closed. Reopen the period before re-running processing.`
      );
      err.status = 409;
      err.code = 'PERIOD_LOCKED';
      throw err;
    }
  }

  const targetRulesVersionId = rulesVersionOverride || bundle.run.rules_version;
  const dbRule = await store.getRulesVersion(ctx, targetRulesVersionId);
  if (!dbRule) {
    const err = new Error(`Rules version "${targetRulesVersionId}" was not found.`);
    err.status = 404;
    err.code = 'RULES_VERSION_NOT_FOUND';
    throw err;
  }

  const engineRule = dbRuleToEngineConfig(dbRule);
  const rawBatch = bundle.transactions.map((row) => ({
    ...row.source_row_json,
    ...(row.is_edited && row.effective_json
      ? {
          buyerGstin: row.effective_json.buyerGstin,
          placeOfSupplyCode: row.effective_json.placeOfSupplyCode,
          shipFromStateCode: row.effective_json.shipFromStateCode,
          hsnCode: row.effective_json.hsnCode,
          gstRate: row.effective_json.gstRate,
          invoiceDate: row.effective_json.invoiceDate,
          originalInvoiceNumber: row.effective_json.originalInvoiceNumber,
          transactionType:
            row.effective_json.rawTransactionType || row.effective_json.transactionType
        }
      : {})
  }));

  const reprocessed = processBatch(rawBatch, {
    pinnedRuleConfig: engineRule,
    hsnRateTable: engineRule.hsnRateTable
  });
  if (!reprocessed.ok) {
    const err = new Error(reprocessed.error.message);
    err.status = 400;
    err.code = reprocessed.error.code;
    throw err;
  }

  const txRows = buildTransactionInsertRows(reprocessed.transactions, {
    businessId,
    gstinRegistrationId: bundle.run.gstin_registration_id,
    period: bundle.run.period
  });

  const rep = reprocessed.summaries.reportableTotals;
  const newRun = await store.createRerunSnapshot(ctx, {
    businessId,
    uploadId: bundle.run.upload_id,
    gstinRegistrationId: bundle.run.gstin_registration_id,
    period: bundle.run.period,
    engineVersion: ENGINE_VERSION,
    rulesVersion: targetRulesVersionId,
    mappingTemplateVersion: bundle.run.mapping_template_version || 1,
    countsJson: {
      totalRows: reprocessed.summaries.totalRows,
      valid: reprocessed.summaries.statusCounts.VALID || 0,
      warning: reprocessed.summaries.statusCounts.WARNING || 0,
      error: reprocessed.summaries.statusCounts.ERROR || 0,
      reportable: rep.count || 0,
      excluded: reprocessed.summaries.totalRows - (rep.count || 0)
    },
    reportablePaise: {
      taxable: rupeesToPaise(rep.taxableValue),
      igst: rupeesToPaise(rep.igst),
      cgst: rupeesToPaise(rep.cgst),
      sgst: rupeesToPaise(rep.sgst),
      utgst: rupeesToPaise(rep.utgst),
      cess: rupeesToPaise(rep.cess),
      totalTax: rupeesToPaise(rep.totalTax),
      invoiceTotal: rupeesToPaise(rep.invoiceTotal)
    },
    isReconciled: Boolean(reprocessed.summaries.reconciliation?.isReconciled),
    summariesJson: reprocessed.summaries,
    transactions: txRows.map((row, idx) => ({
      ...row,
      is_edited: Boolean(bundle.transactions[idx]?.is_edited),
      effective_json: {
        ...row.effective_json,
        isEdited: Boolean(bundle.transactions[idx]?.is_edited)
      }
    }))
  });

  await recordAuditEvent(store, ctx, {
    businessId,
    actorRole,
    action: 'run.rerun',
    entityType: 'processing_run',
    entityId: newRun.run.id,
    metadata: {
      sourceRunId: runId,
      rulesVersion: targetRulesVersionId,
      period: bundle.run.period
    }
  });

  return newRun;
}
