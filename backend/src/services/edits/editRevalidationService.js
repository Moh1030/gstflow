import { processBatch } from '@gstflow/gst-engine';
import { rupeesToPaise } from '../../config/env.js';
import { buildTransactionInsertRows } from '../history/uploadIngestionService.js';
import { recordAuditEvent } from '../audit/auditService.js';
import { dbRuleToEngineConfig } from '../rules/rulesVersioningService.js';

export const ALLOWED_EDITABLE_FIELDS = Object.freeze([
  'buyerGstin',
  'placeOfSupplyCode',
  'shipFromStateCode',
  'hsnCode',
  'gstRate',
  'invoiceDate',
  'originalInvoiceNumber',
  'transactionType'
]);

function createServiceError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function coerceFieldValue(fieldName, value) {
  if (value === null || value === undefined || String(value).trim() === '') {
    return fieldName === 'hsnCode' || fieldName === 'invoiceDate' ? '' : null;
  }
  const trimmed = String(value).trim();
  if (fieldName === 'gstRate') {
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : trimmed;
  }
  if (fieldName === 'buyerGstin') {
    return trimmed.toUpperCase();
  }
  return trimmed;
}

/**
 * Applies an allowed-field overlay edit or revert on a persisted run's transaction,
 * re-runs the entire batch through gst-engine (never calculating on frontend),
 * updates run totals & transaction effective values without mutating immutable source rows,
 * and writes to audit_log.
 */
export async function applyTransactionEditAndRevalidate(
  store,
  ctx,
  { businessId, runId, transactionId, fieldName, afterValue, reason, actorRole }
) {
  if (!ALLOWED_EDITABLE_FIELDS.includes(fieldName)) {
    throw createServiceError(
      400,
      'FIELD_NOT_EDITABLE',
      `Field "${fieldName}" cannot be edited. Only allowed input fields may be modified.`
    );
  }

  const bundle = await store.getRunWithTransactions(ctx, businessId, runId);
  if (!bundle) {
    throw createServiceError(404, 'RUN_NOT_FOUND', 'Processing run not found.');
  }
  if (bundle.upload && !bundle.upload.is_current) {
    throw createServiceError(
      409,
      'READ_ONLY_VERSION',
      'Cannot edit a superseded upload version. Edit the current version instead.'
    );
  }
  if (typeof store.getPeriodLock === 'function') {
    const lock = await store.getPeriodLock(ctx, businessId, bundle.run.period);
    if (lock?.status === 'closed') {
      throw createServiceError(
        409,
        'PERIOD_LOCKED',
        `Period ${bundle.run.period} is closed. Reopen the period before editing.`
      );
    }
  }

  const targetRow = bundle.transactions.find((t) => t.id === transactionId);
  if (!targetRow) {
    throw createServiceError(404, 'TRANSACTION_NOT_FOUND', 'Transaction row not found in this run.');
  }

  const beforeEffective = targetRow.effective_json;
  const beforeFieldValue = beforeEffective[fieldName] ?? null;
  const coercedAfter = coerceFieldValue(fieldName, afterValue);

  // Build full raw batch from current effective inputs (or source_row_json) with the target field patched
  const rawBatchInputs = bundle.transactions.map((row) => {
    const baseInput = {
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
            transactionType: row.effective_json.rawTransactionType || row.effective_json.transactionType
          }
        : {})
    };
    if (row.id === transactionId) {
      baseInput[fieldName] = coercedAfter;
      if (fieldName === 'transactionType') {
        baseInput.rawTransactionType = coercedAfter;
      }
    }
    return baseInput;
  });

  const dbRule = await store.getRulesVersion?.(ctx, bundle.run.rules_version);
  const pinnedRule = dbRuleToEngineConfig(dbRule);
  const reprocessed = processBatch(
    rawBatchInputs,
    pinnedRule ? { pinnedRuleConfig: pinnedRule, hsnRateTable: pinnedRule.hsnRateTable } : {}
  );
  if (!reprocessed.ok) {
    throw createServiceError(400, reprocessed.error.code, reprocessed.error.message);
  }

  const updatedInsertRows = buildTransactionInsertRows(reprocessed.transactions, {
    businessId,
    gstinRegistrationId: bundle.run.gstin_registration_id,
    period: bundle.run.period
  });

  const targetIndex = bundle.transactions.findIndex((t) => t.id === transactionId);
  const afterEffective = reprocessed.transactions[targetIndex];
  const rep = reprocessed.summaries.reportableTotals;

  const updatedStoreState = await store.saveTransactionEditAndRevalidation(ctx, {
    businessId,
    runId,
    transactionId,
    action: 'edit',
    fieldName,
    beforeValue: beforeFieldValue === null || beforeFieldValue === undefined ? null : String(beforeFieldValue),
    afterValue: coercedAfter === null || coercedAfter === undefined ? null : String(coercedAfter),
    reason,
    revalidatedResultJson: afterEffective,
    updatedTransactions: bundle.transactions.map((orig, idx) => ({
      id: orig.id,
      isEdited: orig.id === transactionId ? true : Boolean(orig.is_edited),
      effectiveRow: updatedInsertRows[idx]
    })),
    runSummaryPatch: {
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
      summariesJson: reprocessed.summaries
    }
  });

  await recordAuditEvent(store, ctx, {
    businessId,
    actorRole,
    action: 'tx.edited',
    entityType: 'transaction',
    entityId: transactionId,
    metadata: {
      runId,
      fieldName,
      beforeStatus: beforeEffective.validation?.status,
      afterStatus: afterEffective.validation?.status,
      reasonLength: reason.trim().length
    }
  });

  if (bundle.run.approval_status === 'reviewed' && updatedStoreState.run.approval_status === 'reopened') {
    await recordAuditEvent(store, ctx, {
      businessId,
      actorRole,
      action: 'run.approval_reopened',
      entityType: 'processing_run',
      entityId: runId,
      metadata: { reason: 'transaction_edited' }
    });
  }

  return {
    edit: updatedStoreState.edit,
    run: updatedStoreState.run,
    before: {
      status: beforeEffective.validation?.status,
      category: beforeEffective.classification?.gstCategory,
      calculatedTax: beforeEffective.calculatedTax,
      issues: beforeEffective.validation?.issues || []
    },
    after: {
      ...afterEffective,
      id: transactionId,
      isEdited: true
    },
    summaries: reprocessed.summaries,
    transactions: updatedStoreState.transactions
  };
}

/**
 * Reverts a transaction back to its immutable source_row_json and re-runs batch validation.
 */
export async function revertTransactionToSource(
  store,
  ctx,
  { businessId, runId, transactionId, reason, actorRole }
) {
  const bundle = await store.getRunWithTransactions(ctx, businessId, runId);
  if (!bundle) {
    throw createServiceError(404, 'RUN_NOT_FOUND', 'Processing run not found.');
  }
  if (bundle.upload && !bundle.upload.is_current) {
    throw createServiceError(
      409,
      'READ_ONLY_VERSION',
      'Cannot revert rows in a superseded upload version.'
    );
  }
  if (typeof store.getPeriodLock === 'function') {
    const lock = await store.getPeriodLock(ctx, businessId, bundle.run.period);
    if (lock?.status === 'closed') {
      throw createServiceError(
        409,
        'PERIOD_LOCKED',
        `Period ${bundle.run.period} is closed. Reopen the period before reverting rows.`
      );
    }
  }

  const targetRow = bundle.transactions.find((t) => t.id === transactionId);
  if (!targetRow) {
    throw createServiceError(404, 'TRANSACTION_NOT_FOUND', 'Transaction row not found in this run.');
  }
  if (!targetRow.is_edited) {
    throw createServiceError(
      400,
      'NOT_EDITED',
      'This row has no active edits to revert.'
    );
  }

  const beforeEffective = targetRow.effective_json;

  // Rebuild batch inputs: restore targetRow strictly to its immutable source_row_json
  const rawBatchInputs = bundle.transactions.map((row) => {
    if (row.id === transactionId) {
      return { ...row.source_row_json };
    }
    return {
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
            transactionType: row.effective_json.rawTransactionType || row.effective_json.transactionType
          }
        : {})
    };
  });

  const dbRule = await store.getRulesVersion?.(ctx, bundle.run.rules_version);
  const pinnedRule = dbRuleToEngineConfig(dbRule);
  const reprocessed = processBatch(
    rawBatchInputs,
    pinnedRule ? { pinnedRuleConfig: pinnedRule, hsnRateTable: pinnedRule.hsnRateTable } : {}
  );
  if (!reprocessed.ok) {
    throw createServiceError(400, reprocessed.error.code, reprocessed.error.message);
  }

  const updatedInsertRows = buildTransactionInsertRows(reprocessed.transactions, {
    businessId,
    gstinRegistrationId: bundle.run.gstin_registration_id,
    period: bundle.run.period
  });

  const targetIndex = bundle.transactions.findIndex((t) => t.id === transactionId);
  const afterEffective = reprocessed.transactions[targetIndex];
  const rep = reprocessed.summaries.reportableTotals;

  const updatedStoreState = await store.saveTransactionEditAndRevalidation(ctx, {
    businessId,
    runId,
    transactionId,
    action: 'revert',
    fieldName: '*',
    beforeValue: null,
    afterValue: null,
    reason,
    revalidatedResultJson: afterEffective,
    updatedTransactions: bundle.transactions.map((orig, idx) => ({
      id: orig.id,
      isEdited: orig.id === transactionId ? false : Boolean(orig.is_edited),
      effectiveRow: updatedInsertRows[idx]
    })),
    runSummaryPatch: {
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
      summariesJson: reprocessed.summaries
    }
  });

  await recordAuditEvent(store, ctx, {
    businessId,
    actorRole,
    action: 'tx.reverted',
    entityType: 'transaction',
    entityId: transactionId,
    metadata: {
      runId,
      beforeStatus: beforeEffective.validation?.status,
      afterStatus: afterEffective.validation?.status,
      reasonLength: reason.trim().length
    }
  });

  if (bundle.run.approval_status === 'reviewed' && updatedStoreState.run.approval_status === 'reopened') {
    await recordAuditEvent(store, ctx, {
      businessId,
      actorRole,
      action: 'run.approval_reopened',
      entityType: 'processing_run',
      entityId: runId,
      metadata: { reason: 'transaction_reverted' }
    });
  }

  return {
    edit: updatedStoreState.edit,
    run: updatedStoreState.run,
    before: {
      status: beforeEffective.validation?.status,
      category: beforeEffective.classification?.gstCategory,
      calculatedTax: beforeEffective.calculatedTax,
      issues: beforeEffective.validation?.issues || []
    },
    after: {
      ...afterEffective,
      id: transactionId,
      isEdited: false
    },
    summaries: reprocessed.summaries,
    transactions: updatedStoreState.transactions
  };
}
