import crypto from 'node:crypto';
import { processBatch, summarizeTransactions } from '@gstflow/gst-engine';
import { parseCsvReport } from '../parser/index.js';
import { rupeesToPaise } from '../../config/env.js';
import { recordAuditEvent } from '../audit/auditService.js';

export const ENGINE_VERSION = 'gst-engine@0.1.0';

function createServiceError(status, code, message, details = {}) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  Object.assign(err, details);
  return err;
}

function isTxReportable(tx) {
  const cat = tx.classification?.gstCategory;
  const calc = tx.calculatedTax;
  return (
    tx.validation?.status !== 'ERROR' &&
    cat !== 'CANCELLED' &&
    cat !== 'NEEDS_REVIEW' &&
    Boolean(calc && calc.totalTax !== null && calc.taxableValue !== null)
  );
}

/**
 * Splits a processed batch into per-period buckets so overlapping multi-month CSVs
 * update each affected period cleanly without double-counting or dropping undated error rows.
 */
export function partitionTransactionsByPeriod(transactions, explicitPeriod = null) {
  if (explicitPeriod && /^\d{4}-\d{2}$/.test(explicitPeriod)) {
    const matching = transactions.filter((tx) => {
      if (!tx.invoiceDate || !/^\d{4}-\d{2}-\d{2}$/.test(tx.invoiceDate)) {
        return true; // keep undated error rows with requested period
      }
      return tx.invoiceDate.startsWith(explicitPeriod);
    });
    if (matching.length === 0) {
      throw createServiceError(
        400,
        'NO_ROWS_FOR_PERIOD',
        `No transactions found in the CSV for period ${explicitPeriod}.`
      );
    }
    return new Map([[explicitPeriod, matching]]);
  }

  const datedBuckets = new Map();
  const undatedRows = [];

  for (const tx of transactions) {
    if (typeof tx.invoiceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(tx.invoiceDate)) {
      const month = tx.invoiceDate.slice(0, 7);
      if (!datedBuckets.has(month)) datedBuckets.set(month, []);
      datedBuckets.get(month).push(tx);
    } else {
      undatedRows.push(tx);
    }
  }

  if (datedBuckets.size === 0) {
    throw createServiceError(
      400,
      'NO_VALID_PERIOD_FOUND',
      'Could not determine return period because no row has a valid invoice date. Specify a period (YYYY-MM) and try again.'
    );
  }

  if (undatedRows.length > 0) {
    // Attach undated error rows to the latest valid period present in the upload
    const latestMonth = Array.from(datedBuckets.keys()).sort().pop();
    datedBuckets.get(latestMonth).push(...undatedRows);
  }

  return datedBuckets;
}

export function buildTransactionInsertRows(transactions, { businessId, gstinRegistrationId, period }) {
  return transactions.map((tx) => {
    const calc = tx.calculatedTax || {};
    const reportable = isTxReportable(tx);
    const rateBps =
      tx.gstRate !== null && tx.gstRate !== undefined && Number.isFinite(Number(tx.gstRate))
        ? Math.round(Number(tx.gstRate) * 100)
        : null;

    const taxablePaise = rupeesToPaise(calc.taxableValue ?? 0);
    const igstPaise = rupeesToPaise(calc.igst ?? 0);
    const cgstPaise = rupeesToPaise(calc.cgst ?? 0);
    const sgstPaise = rupeesToPaise(calc.sgst ?? 0);
    const utgstPaise = rupeesToPaise(calc.utgst ?? 0);
    const cessPaise = rupeesToPaise(calc.cess ?? 0);
    const totalTaxPaise = rupeesToPaise(calc.totalTax ?? 0);
    const invoiceTotalPaise = rupeesToPaise(calc.invoiceTotal ?? 0);

    return {
      business_id: businessId,
      gstin_registration_id: gstinRegistrationId || null,
      period,
      row_index: tx.rowIndex,
      invoice_number: tx.invoiceNumber || '',
      invoice_date: /^\d{4}-\d{2}-\d{2}$/.test(tx.invoiceDate || '') ? tx.invoiceDate : null,
      transaction_type: tx.transactionType,
      hsn_code: tx.hsnCode || '',
      sku: tx.sku || null,
      buyer_gstin: tx.buyerGstin || null,
      supplier_state_code: tx.supplierStateCode || null,
      ship_from_state_code: tx.shipFromStateCode || null,
      place_of_supply_code: tx.placeOfSupplyCode || null,
      gst_rate_bps: rateBps,
      source_row_json: {
        rowIndex: tx.rowIndex,
        sourceMarketplace: tx.sourceMarketplace,
        rawTransactionType: tx.rawTransactionType,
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
        reportedTax: tx.reportedTax
      },
      computed_result_json: {
        ruleVersionId: tx.ruleVersionId,
        classification: tx.classification,
        calculatedTax: tx.calculatedTax,
        taxComparison: tx.taxComparison,
        validation: tx.validation
      },
      effective_taxable_paise: taxablePaise,
      effective_igst_paise: igstPaise,
      effective_cgst_paise: cgstPaise,
      effective_sgst_paise: sgstPaise,
      effective_utgst_paise: utgstPaise,
      effective_cess_paise: cessPaise,
      effective_total_tax_paise: totalTaxPaise,
      effective_invoice_total_paise: invoiceTotalPaise,
      effective_status: tx.validation?.status || 'ERROR',
      effective_category: tx.classification?.gstCategory || 'NEEDS_REVIEW',
      is_reportable: reportable,
      is_edited: false,
      effective_json: tx
    };
  });
}

function resolveDominantRulesVersion(transactions) {
  const counts = new Map();
  for (const tx of transactions) {
    if (tx.ruleVersionId) {
      counts.set(tx.ruleVersionId, (counts.get(tx.ruleVersionId) || 0) + 1);
    }
  }
  if (counts.size === 0) return 'IN_GST_2025_V2';
  return Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0][0];
}

/**
 * Parses, hashes, validates re-upload rules, and persists versioned uploads + runs + transactions.
 */
export async function ingestVersionedUpload(
  store,
  ctx,
  {
    businessId,
    gstinRegistrationId = null,
    fileBuffer,
    fileName,
    mimeType = 'text/csv',
    explicitPeriod = null,
    actorRole = 'owner',
    mappingTemplateId = null,
    strictUnknownColumns = false
  }
) {
  const fileHash = crypto.createHash('sha256').update(fileBuffer).digest('hex');

  let selectedTemplate = null;
  if (mappingTemplateId) {
    selectedTemplate = await store.getMappingTemplate(ctx, mappingTemplateId);
    if (!selectedTemplate) {
      throw createServiceError(404, 'MAPPING_TEMPLATE_NOT_FOUND', 'Mapping template not found.');
    }
    if (!selectedTemplate.is_system && selectedTemplate.business_id !== businessId) {
      throw createServiceError(403, 'FORBIDDEN', 'Mapping template does not belong to this business.');
    }
  } else if (typeof store.listMappingTemplates === 'function') {
    const allTemplates = await store.listMappingTemplates(ctx, businessId);
    selectedTemplate =
      allTemplates.find((t) => t.template_key === 'AMAZON_IN_MTR' && t.version === 1) ||
      allTemplates[0] ||
      null;
  }

  const parsed = parseCsvReport(fileBuffer, {
    fileName,
    mimeType,
    mappingTemplate: selectedTemplate,
    strictUnknownColumns
  });
  if (!parsed.ok) {
    throw createServiceError(400, parsed.error.code, parsed.error.message, {
      details: parsed.error
    });
  }

  const fullBatch = processBatch(parsed.transactions);
  if (!fullBatch.ok) {
    throw createServiceError(400, fullBatch.error.code, fullBatch.error.message);
  }

  const periodBuckets = partitionTransactionsByPeriod(fullBatch.transactions, explicitPeriod);
  const periodKeys = Array.from(periodBuckets.keys()).sort();

  // Check period locks and duplicate file_hash upfront across all targeted periods before mutating state
  for (const period of periodKeys) {
    if (typeof store.getPeriodLock === 'function') {
      const lock = await store.getPeriodLock(ctx, businessId, period);
      if (lock?.status === 'closed') {
        throw createServiceError(
          409,
          'PERIOD_LOCKED',
          `Period ${period} is closed for this business. Reopen the period before uploading.`
        );
      }
    }
    const dup = await store.findUploadByHash(ctx, {
      businessId,
      gstinRegistrationId,
      period,
      fileHash
    });
    if (dup) {
      throw createServiceError(
        409,
        'DUPLICATE_FILE_UPLOAD',
        `This exact file has already been uploaded for period ${period} (version ${dup.version}). Upload a modified file to create a new version.`
      );
    }
  }

  const results = [];

  for (const period of periodKeys) {
    const periodTxs = periodBuckets.get(period);
    const periodSummary = summarizeTransactions(periodTxs);
    const rep = periodSummary.reportableTotals;
    const rulesVersion = resolveDominantRulesVersion(periodTxs);

    const txInsertRows = buildTransactionInsertRows(periodTxs, {
      businessId,
      gstinRegistrationId,
      period
    });

    const persisted = await store.persistUploadAndRun(ctx, {
      businessId,
      gstinRegistrationId,
      marketplace: parsed.meta.marketplace,
      period,
      fileName,
      fileHash,
      fileSizeBytes: fileBuffer.length,
      storagePath: `${businessId}/${period}/${fileHash.slice(0, 12)}-${fileName}`,
      engineVersion: ENGINE_VERSION,
      rulesVersion,
      mappingTemplateId: selectedTemplate?.id || mappingTemplateId || null,
      mappingTemplateVersion:
        parsed.meta.mappingTemplateVersion || selectedTemplate?.version || 1,
      countsJson: {
        totalRows: periodSummary.totalRows,
        valid: periodSummary.statusCounts.VALID || 0,
        warning: periodSummary.statusCounts.WARNING || 0,
        error: periodSummary.statusCounts.ERROR || 0,
        reportable: rep.count || 0,
        excluded: periodSummary.totalRows - (rep.count || 0)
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
      isReconciled: Boolean(periodSummary.reconciliation?.isReconciled),
      summariesJson: periodSummary,
      transactions: txInsertRows
    });

    if (persisted.supersededUploadId) {
      await recordAuditEvent(store, ctx, {
        businessId,
        actorRole,
        action: 'upload.superseded',
        entityType: 'upload',
        entityId: persisted.supersededUploadId,
        metadata: {
          period,
          supersededByVersion: persisted.upload.version
        }
      });
    }

    await recordAuditEvent(store, ctx, {
      businessId,
      actorRole,
      action: 'upload.created',
      entityType: 'upload',
      entityId: persisted.upload.id,
      metadata: {
        period,
        version: persisted.upload.version,
        fileHashPrefix: fileHash.slice(0, 12)
      }
    });

    await recordAuditEvent(store, ctx, {
      businessId,
      actorRole,
      action: 'run.processed',
      entityType: 'processing_run',
      entityId: persisted.run.id,
      metadata: {
        period,
        version: persisted.upload.version,
        rulesVersion,
        totalRows: periodSummary.totalRows
      }
    });

    results.push({
      period,
      upload: persisted.upload,
      run: persisted.run,
      summary: periodSummary
    });
  }

  return {
    meta: parsed.meta,
    periods: periodKeys,
    results
  };
}
