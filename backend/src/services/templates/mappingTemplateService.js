import { REPORT_MAPPINGS, CANONICAL_MAPPING_FIELDS } from '../parser/mappingConfig.js';
import { getEnvConfig } from '../../config/env.js';

export const SYSTEM_AMAZON_MTR_V1_ID = '00000000-0000-4000-8000-000000000001';

const REQUIRED_FIELD_MAP_KEYS = [
  'sellerGstin',
  'invoiceNumber',
  'invoiceDate',
  'transactionType',
  'hsnCode',
  'shipFromStateCode',
  'placeOfSupplyCode',
  'taxableValue'
];

export function buildDefaultSystemTemplates() {
  const amz = REPORT_MAPPINGS[0];
  return [
    {
      id: SYSTEM_AMAZON_MTR_V1_ID,
      marketplace: amz.marketplace,
      template_key: amz.templateKey || amz.id,
      version: 1,
      display_name: amz.displayName,
      is_system: true,
      business_id: null,
      config_json: {
        reportType: amz.id,
        templateKey: amz.templateKey || amz.id,
        version: 1,
        marketplace: amz.marketplace,
        displayName: amz.displayName,
        signatureColumns: [...amz.signatureColumns],
        minSignatureMatches: amz.minSignatureMatches,
        requiredColumns: [...amz.requiredColumns],
        knownOptionalColumns: [...amz.knownOptionalColumns],
        fieldMap: JSON.parse(JSON.stringify(amz.fieldMap)),
        gstRateColumns: [...amz.gstRateColumns],
        reportedTaxMap: { ...amz.reportedTaxMap },
        creditNoteConfig: { ...amz.creditNoteConfig }
      },
      is_active: true,
      created_by: null
    }
  ];
}

export function isPlatformAdmin(user) {
  if (!user) return false;
  if (user.isAdmin === true || user.role === 'admin') return true;
  const env = getEnvConfig();
  return Array.isArray(env.adminUserIds) && env.adminUserIds.includes(user.id);
}

/**
 * Validates and constructs canonical template `config_json` from guided-mapping input.
 * Never auto-guesses missing fields.
 */
export function buildValidatedTemplateConfig(input, targetVersion = 1) {
  const fieldMap = input.fieldMap || {};
  const missingFields = REQUIRED_FIELD_MAP_KEYS.filter((k) => !fieldMap[k]?.source);

  if (missingFields.length > 0) {
    const err = new Error(
      `Template mapping is missing required canonical field(s): ${missingFields.join(', ')}.`
    );
    err.status = 400;
    err.code = 'INCOMPLETE_TEMPLATE_MAPPING';
    throw err;
  }

  const gstRateColumns = Array.isArray(input.gstRateColumns)
    ? input.gstRateColumns.filter(Boolean)
    : [];
  if (gstRateColumns.length === 0) {
    const err = new Error('At least one GST rate column must be mapped.');
    err.status = 400;
    err.code = 'INCOMPLETE_TEMPLATE_MAPPING';
    throw err;
  }

  const requiredColumns = Array.from(
    new Set([
      ...Object.values(fieldMap)
        .map((f) => f?.source)
        .filter(Boolean),
      ...gstRateColumns,
      ...Object.values(input.reportedTaxMap || {}).filter(Boolean)
    ])
  );

  const knownOptionalColumns = Array.from(
    new Set([
      ...(input.creditNoteConfig?.creditNoteNumberColumn
        ? [input.creditNoteConfig.creditNoteNumberColumn]
        : []),
      ...(input.creditNoteConfig?.creditNoteDateColumn
        ? [input.creditNoteConfig.creditNoteDateColumn]
        : []),
      ...(Array.isArray(input.ignoredColumns) ? input.ignoredColumns : [])
    ])
  );

  return {
    reportType: input.templateKey,
    templateKey: input.templateKey,
    version: targetVersion,
    marketplace: input.marketplace,
    displayName: input.displayName,
    signatureColumns: requiredColumns.slice(0, 8),
    minSignatureMatches: Math.min(4, requiredColumns.length),
    requiredColumns,
    knownOptionalColumns,
    fieldMap,
    gstRateColumns,
    reportedTaxMap: input.reportedTaxMap,
    creditNoteConfig: input.creditNoteConfig || null,
    ignoredColumns: Array.isArray(input.ignoredColumns) ? input.ignoredColumns : []
  };
}

export { CANONICAL_MAPPING_FIELDS };
