import Papa from 'papaparse';
import { normalizeStateCode } from '@gstflow/gst-engine';
import {
  REPORT_MAPPINGS,
  SUPPORTED_FILE_EXTENSIONS,
  SUPPORTED_MIME_TYPES
} from './mappingConfig.js';
import {
  normalizeHeader,
  parseIndianDate,
  parseIndianNumber
} from './normalizers.js';

function createParserError(code, message, details = {}) {
  return {
    ok: false,
    error: {
      code,
      message,
      ...details
    },
    meta: null,
    transactions: []
  };
}

function validateFileMetadata({ fileName, mimeType } = {}) {
  if (fileName) {
    const lower = String(fileName).trim().toLowerCase();
    const dotIdx = lower.lastIndexOf('.');
    const ext = dotIdx >= 0 ? lower.slice(dotIdx) : '';
    if (!SUPPORTED_FILE_EXTENSIONS.includes(ext)) {
      return createParserError(
        'INVALID_FILE_TYPE',
        `Unsupported file extension "${ext || 'none'}". Expected a CSV file (${SUPPORTED_FILE_EXTENSIONS.join(', ')}).`
      );
    }
  }

  if (mimeType) {
    const normalizedMime = String(mimeType).split(';')[0].trim().toLowerCase();
    if (!SUPPORTED_MIME_TYPES.includes(normalizedMime)) {
      return createParserError(
        'INVALID_FILE_TYPE',
        `Unsupported file MIME type "${normalizedMime}". Expected CSV text content.`
      );
    }
  }

  return null;
}

function normalizeTemplateSpec(templateInput) {
  if (!templateInput) return null;
  const cfg =
    templateInput.config_json && typeof templateInput.config_json === 'object'
      ? templateInput.config_json
      : templateInput;

  const baseId = cfg.reportType || cfg.id || templateInput.template_key || 'CUSTOM_TEMPLATE';
  const fieldMap = cfg.fieldMap || {};
  const gstRateColumns = Array.isArray(cfg.gstRateColumns) ? cfg.gstRateColumns : [];
  const reportedTaxMap = cfg.reportedTaxMap || {};
  const creditNoteConfig = cfg.creditNoteConfig || null;

  // Derive requiredColumns & knownOptionalColumns cleanly if template only passed fieldMap/tax maps
  const derivedRequired = Array.isArray(cfg.requiredColumns)
    ? cfg.requiredColumns
    : Array.from(
        new Set([
          ...Object.values(fieldMap)
            .map((s) => s?.source)
            .filter(Boolean),
          ...gstRateColumns,
          ...Object.values(reportedTaxMap).filter(Boolean)
        ])
      );

  const derivedKnownOptional = Array.isArray(cfg.knownOptionalColumns)
    ? cfg.knownOptionalColumns
    : [
        creditNoteConfig?.creditNoteNumberColumn,
        creditNoteConfig?.creditNoteDateColumn,
        ...(Array.isArray(cfg.ignoredColumns) ? cfg.ignoredColumns : [])
      ].filter(Boolean);

  return {
    id: baseId,
    templateKey: templateInput.template_key || cfg.templateKey || baseId,
    version: Number(templateInput.version || cfg.version || 1),
    marketplace: templateInput.marketplace || cfg.marketplace || 'CUSTOM',
    displayName:
      templateInput.display_name || cfg.displayName || `${baseId} v${templateInput.version || cfg.version || 1}`,
    signatureColumns: Array.isArray(cfg.signatureColumns) ? cfg.signatureColumns : derivedRequired,
    minSignatureMatches: cfg.minSignatureMatches || Math.min(4, derivedRequired.length || 1),
    requiredColumns: derivedRequired,
    knownOptionalColumns: derivedKnownOptional,
    fieldMap,
    gstRateColumns,
    reportedTaxMap,
    creditNoteConfig
  };
}

function buildSamplePreviewRows(allRows, headerRowIdx, cleanedHeaders, limit = 5) {
  const sampleRows = [];
  for (let i = headerRowIdx + 1; i < allRows.length && sampleRows.length < limit; i += 1) {
    const row = allRows[i];
    const isBlankRow =
      !Array.isArray(row) || row.every((cell) => String(cell ?? '').trim() === '');
    if (isBlankRow) continue;
    const obj = {};
    cleanedHeaders.forEach((h, idx) => {
      obj[h] = row[idx] === undefined || row[idx] === null ? '' : String(row[idx]).trim();
    });
    sampleRows.push(obj);
  }
  return sampleRows;
}

/**
 * Detects the marketplace report type from raw CSV header strings (or validates against
 * an explicit mapping template) and checks that all required columns are present.
 * Never guesses missing/unrecognised columns.
 */
export function detectReportType(rawHeaders, options = {}) {
  const cleanedHeaders = rawHeaders.map((h) => String(h ?? '').replace(/^\uFEFF/, '').trim());
  const normalizedHeaders = cleanedHeaders.map((h) => normalizeHeader(h));

  // Check for blank or duplicate headers before matching
  if (cleanedHeaders.length === 0 || cleanedHeaders.every((h) => h === '')) {
    return {
      ok: false,
      code: 'EMPTY_HEADERS',
      message: 'CSV header row is empty.',
      missingColumns: [],
      unrecognisedColumns: []
    };
  }

  const seen = new Set();
  const duplicates = [];
  for (let i = 0; i < normalizedHeaders.length; i += 1) {
    const norm = normalizedHeaders[i];
    if (!norm) {
      return {
        ok: false,
        code: 'EMPTY_HEADER_COLUMN',
        message: `Header column at position ${i + 1} is blank.`,
        missingColumns: [],
        unrecognisedColumns: []
      };
    }
    if (seen.has(norm)) {
      duplicates.push(cleanedHeaders[i]);
    }
    seen.add(norm);
  }

  if (duplicates.length > 0) {
    return {
      ok: false,
      code: 'DUPLICATE_COLUMNS',
      message: `Duplicate column(s) found in header: ${duplicates.join(', ')}`,
      missingColumns: [],
      unrecognisedColumns: []
    };
  }

  const headerSet = new Set(normalizedHeaders);
  let bestCandidate = normalizeTemplateSpec(options.mappingTemplate);
  let bestScore = bestCandidate ? bestCandidate.signatureColumns.length : 0;

  if (!bestCandidate) {
    for (const mapping of REPORT_MAPPINGS) {
      const signatureMatches = mapping.signatureColumns.filter((col) =>
        headerSet.has(normalizeHeader(col))
      ).length;

      if (signatureMatches > bestScore) {
        bestScore = signatureMatches;
        bestCandidate = normalizeTemplateSpec(mapping);
      }
    }

    if (!bestCandidate || bestScore < bestCandidate.minSignatureMatches) {
      return {
        ok: false,
        code: 'UNRECOGNISED_REPORT_FORMAT',
        message: `Unrecognised report format. Could not identify a supported marketplace report from headers: ${cleanedHeaders.join(', ')}`,
        headers: cleanedHeaders,
        missingColumns: [],
        unrecognisedColumns: cleanedHeaders,
        detectedReportType: null,
        needsGuidedMapping: true
      };
    }
  }

  const knownSet = new Set([
    ...bestCandidate.requiredColumns.map(normalizeHeader),
    ...bestCandidate.knownOptionalColumns.map(normalizeHeader),
    ...Object.values(bestCandidate.fieldMap || {})
      .map((s) => normalizeHeader(s?.source || ''))
      .filter(Boolean),
    ...(bestCandidate.gstRateColumns || []).map(normalizeHeader),
    ...Object.values(bestCandidate.reportedTaxMap || {}).map(normalizeHeader)
  ]);

  const missingColumns = bestCandidate.requiredColumns.filter(
    (col) => !headerSet.has(normalizeHeader(col))
  );

  const unrecognisedColumns = cleanedHeaders.filter(
    (col) => !knownSet.has(normalizeHeader(col))
  );

  if (missingColumns.length > 0) {
    const unrecSuffix =
      unrecognisedColumns.length > 0
        ? ` Unrecognised column(s) in file: ${unrecognisedColumns.join(', ')}.`
        : '';
    return {
      ok: false,
      code: 'MISSING_REQUIRED_COLUMNS',
      message: `Missing required column(s) for ${bestCandidate.displayName}: ${missingColumns.join(', ')}.${unrecSuffix}`,
      headers: cleanedHeaders,
      missingColumns,
      unrecognisedColumns,
      detectedReportType: bestCandidate.id,
      needsGuidedMapping: true
    };
  }

  if (options.strictUnknownColumns && unrecognisedColumns.length > 0) {
    return {
      ok: false,
      code: 'UNKNOWN_COLUMNS_REQUIRE_MAPPING',
      message: `Unknown column(s) found for ${bestCandidate.displayName} (v${bestCandidate.version}): ${unrecognisedColumns.join(', ')}. Map or explicitly acknowledge them in Guided Mapping before importing.`,
      headers: cleanedHeaders,
      missingColumns: [],
      unrecognisedColumns,
      detectedReportType: bestCandidate.id,
      needsGuidedMapping: true
    };
  }

  // Build normalized header -> column index map
  const headerIndexMap = new Map();
  normalizedHeaders.forEach((norm, idx) => {
    headerIndexMap.set(norm, idx);
  });

  return {
    ok: true,
    mapping: bestCandidate,
    headers: cleanedHeaders,
    headerIndexMap,
    extraColumns: unrecognisedColumns
  };
}

function getCellValue(row, headerIndexMap, sourceColumnName) {
  if (!sourceColumnName) return undefined;
  const idx = headerIndexMap.get(normalizeHeader(sourceColumnName));
  if (idx === undefined) return undefined;
  return row[idx];
}

function convertFieldValue(rawVal, spec, rowWarnings, csvLineNumber, fieldName) {
  const trimmed = rawVal === null || rawVal === undefined ? '' : String(rawVal).trim();

  switch (spec.type) {
    case 'number': {
      if (trimmed === '') {
        return spec.defaultValue !== undefined ? spec.defaultValue : null;
      }
      const parsed = parseIndianNumber(trimmed);
      if (Number.isNaN(parsed)) {
        rowWarnings.push({
          rowIndex: csvLineNumber,
          field: fieldName,
          sourceColumn: spec.source,
          rawValue: trimmed,
          message: `Invalid numeric value "${trimmed}" in column "${spec.source}"`
        });
        return NaN;
      }
      return parsed;
    }
    case 'date': {
      return parseIndianDate(trimmed);
    }
    case 'state': {
      if (trimmed === '') return null;
      // Normalize recognized Indian state names/codes to 2-digit GST codes;
      // preserve unrecognized raw value so gst-engine flags it explicitly.
      return normalizeStateCode(trimmed) || trimmed;
    }
    case 'gstin': {
      return trimmed === '' ? null : trimmed.toUpperCase();
    }
    case 'string':
    default: {
      return trimmed;
    }
  }
}

function mapRowToCommonTransaction(row, csvLineNumber, detection, rowWarnings) {
  const { mapping, headerIndexMap } = detection;
  const tx = {
    rowIndex: csvLineNumber,
    sourceMarketplace: mapping.marketplace,
    isEcommerceOperatorSupply: false
  };

  for (const [targetField, spec] of Object.entries(mapping.fieldMap)) {
    const rawVal = getCellValue(row, headerIndexMap, spec.source);
    tx[targetField] = convertFieldValue(rawVal, spec, rowWarnings, csvLineNumber, targetField);
  }

  // Compute total GST rate from component rate columns
  let rateSum = 0;
  let hasRateValue = false;
  let hasInvalidRate = false;

  for (const rateCol of mapping.gstRateColumns) {
    const rawRate = getCellValue(row, headerIndexMap, rateCol);
    const trimmed = rawRate === null || rawRate === undefined ? '' : String(rawRate).trim();
    if (trimmed !== '') {
      hasRateValue = true;
      const num = parseIndianNumber(trimmed);
      if (Number.isNaN(num)) {
        hasInvalidRate = true;
        rowWarnings.push({
          rowIndex: csvLineNumber,
          field: 'gstRate',
          sourceColumn: rateCol,
          rawValue: trimmed,
          message: `Invalid GST rate "${trimmed}" in column "${rateCol}"`
        });
      } else {
        rateSum += num;
      }
    }
  }

  tx.gstRate = hasInvalidRate
    ? NaN
    : hasRateValue
      ? Number(rateSum.toFixed(2))
      : null;

  // Map reported tax breakdown
  const reportedTax = { igst: 0, cgst: 0, sgst: 0, utgst: 0, cess: 0, total: 0 };
  for (const [taxKey, taxCol] of Object.entries(mapping.reportedTaxMap)) {
    const rawTax = getCellValue(row, headerIndexMap, taxCol);
    const parsed = parseIndianNumber(rawTax);
    if (Number.isNaN(parsed)) {
      rowWarnings.push({
        rowIndex: csvLineNumber,
        field: `reportedTax.${taxKey}`,
        sourceColumn: taxCol,
        rawValue: String(rawTax ?? ''),
        message: `Invalid tax amount "${rawTax}" in column "${taxCol}"`
      });
      reportedTax[taxKey] = NaN;
    } else {
      reportedTax[taxKey] = parsed ?? 0;
    }
  }
  tx.reportedTax = reportedTax;

  // Handle Credit Note document number/date mapping when Credit Note No is populated
  const cnCfg = mapping.creditNoteConfig;
  if (cnCfg) {
    const cnNoRaw = getCellValue(row, headerIndexMap, cnCfg.creditNoteNumberColumn);
    const cnNo = cnNoRaw ? String(cnNoRaw).trim() : '';
    if (cnNo !== '') {
      const origInvRaw = getCellValue(row, headerIndexMap, cnCfg.originalInvoiceColumn);
      const origInv = origInvRaw ? String(origInvRaw).trim() : '';
      const cnDateRaw = getCellValue(row, headerIndexMap, cnCfg.creditNoteDateColumn);
      const parsedCnDate = parseIndianDate(cnDateRaw);

      tx.originalInvoiceNumber = origInv || null;
      tx.invoiceNumber = cnNo;
      if (parsedCnDate) {
        tx.invoiceDate = parsedCnDate;
      }
      // Note: Amazon MTR sets Invoice Date to the credit note date on Refund rows rather
      // than the original invoice date, so originalInvoiceDate is left null unless matched.
      tx.originalInvoiceDate = null;
    } else {
      tx.originalInvoiceNumber = null;
      tx.originalInvoiceDate = null;
    }
  }

  return tx;
}

/**
 * Parses a CSV string or Buffer into gst-engine-compatible common transaction objects.
 */
export function parseCsvReport(input, options = {}) {
  const fileErr = validateFileMetadata(options);
  if (fileErr) {
    return fileErr;
  }

  if (input === null || input === undefined) {
    return createParserError('EMPTY_FILE', 'Uploaded CSV input is empty.');
  }

  const csvText = Buffer.isBuffer(input) ? input.toString('utf8') : String(input);
  const cleanedText = csvText.replace(/^\uFEFF/, '');

  if (cleanedText.trim() === '') {
    return createParserError('EMPTY_FILE', 'CSV file is empty.');
  }

  const parsed = Papa.parse(cleanedText, {
    header: false,
    skipEmptyLines: false
  });

  // Ignore trailing empty line caused by final newline, while checking real syntax errors
  const fatalErrors = (parsed.errors || []).filter(
    (err) => err.code !== 'TooFewFields' && err.code !== 'TooManyFields'
  );
  if (fatalErrors.length > 0) {
    const firstErr = fatalErrors[0];
    return createParserError(
      'CSV_PARSE_ERROR',
      `Failed to parse CSV near row ${(firstErr.row ?? 0) + 1}: ${firstErr.message}`
    );
  }

  const allRows = parsed.data || [];

  // Find first non-blank row as header row (handles leading blank lines gracefully)
  let headerRowIdx = -1;
  for (let i = 0; i < allRows.length; i += 1) {
    const row = allRows[i];
    if (Array.isArray(row) && row.some((cell) => String(cell ?? '').trim() !== '')) {
      headerRowIdx = i;
      break;
    }
  }

  if (headerRowIdx === -1) {
    return createParserError('EMPTY_FILE', 'CSV file contains no header or data rows.');
  }

  const rawHeaders = allRows[headerRowIdx];
  const detection = detectReportType(rawHeaders, options);
  if (!detection.ok) {
    const cleanedHeaders = rawHeaders.map((h) => String(h ?? '').replace(/^\uFEFF/, '').trim());
    const sampleRows = buildSamplePreviewRows(allRows, headerRowIdx, cleanedHeaders, 5);
    return createParserError(detection.code, detection.message, {
      headers: detection.headers || cleanedHeaders,
      sampleRows,
      missingColumns: detection.missingColumns,
      unrecognisedColumns: detection.unrecognisedColumns,
      detectedReportType: detection.detectedReportType ?? null,
      needsGuidedMapping: Boolean(detection.needsGuidedMapping)
    });
  }

  const transactions = [];
  const rowWarnings = [];
  let skippedBlankRows = headerRowIdx;

  for (let i = headerRowIdx + 1; i < allRows.length; i += 1) {
    const row = allRows[i];
    const isTrailingNewlineRow =
      i === allRows.length - 1 && Array.isArray(row) && row.length === 1 && row[0] === '';
    if (isTrailingNewlineRow) {
      continue;
    }

    const isBlankRow =
      !Array.isArray(row) || row.every((cell) => String(cell ?? '').trim() === '');

    if (isBlankRow) {
      skippedBlankRows += 1;
      continue;
    }

    const csvLineNumber = i + 1;

    if (row.length !== detection.headers.length) {
      rowWarnings.push({
        rowIndex: csvLineNumber,
        field: '_row',
        sourceColumn: null,
        rawValue: null,
        message: `Row ${csvLineNumber} has ${row.length} column(s), expected ${detection.headers.length}`
      });
    }

    const tx = mapRowToCommonTransaction(row, csvLineNumber, detection, rowWarnings);
    transactions.push(tx);
  }

  if (transactions.length === 0) {
    return createParserError(
      'NO_DATA_ROWS',
      'CSV file has valid headers but contains no transaction rows.',
      {
        detectedReportType: detection.mapping.id
      }
    );
  }

  return {
    ok: true,
    error: null,
    meta: {
      reportType: detection.mapping.id,
      mappingTemplateKey: detection.mapping.templateKey || detection.mapping.id,
      mappingTemplateVersion: detection.mapping.version || 1,
      reportDisplayName: detection.mapping.displayName,
      marketplace: detection.mapping.marketplace,
      totalParsedRows: transactions.length,
      skippedBlankRows,
      extraColumns: detection.extraColumns,
      rowWarnings
    },
    transactions
  };
}

/**
 * Inspects CSV headers + up to 5 preview rows against a template without auto-guessing.
 */
export function inspectCsvForTemplate(input, options = {}) {
  const parsed = parseCsvReport(input, {
    ...options,
    strictUnknownColumns: options.strictUnknownColumns !== false
  });
  if (parsed.ok) {
    return {
      ok: true,
      needsGuidedMapping: false,
      meta: parsed.meta,
      previewTransactions: parsed.transactions.slice(0, 5),
      unrecognisedColumns: parsed.meta.extraColumns || [],
      missingColumns: []
    };
  }
  return {
    ok: false,
    needsGuidedMapping: Boolean(parsed.error?.needsGuidedMapping),
    error: parsed.error,
    headers: parsed.error?.headers || [],
    sampleRows: parsed.error?.sampleRows || [],
    missingColumns: parsed.error?.missingColumns || [],
    unrecognisedColumns: parsed.error?.unrecognisedColumns || []
  };
}

/**
 * Previews up to `limit` mapped common transactions under an explicit template spec.
 */
export function previewMappedRows(input, templateSpec, limit = 5, options = {}) {
  const parsed = parseCsvReport(input, {
    ...options,
    mappingTemplate: templateSpec,
    strictUnknownColumns: false
  });
  if (!parsed.ok) {
    return parsed;
  }
  return {
    ok: true,
    meta: parsed.meta,
    previewTransactions: parsed.transactions.slice(0, limit)
  };
}
