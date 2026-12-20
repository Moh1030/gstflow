import { z } from 'zod';
import { validateGstin, isValidIsoDate } from '@gstflow/gst-engine';

export const uuidParamSchema = z
  .object({
    businessId: z.string().uuid('Invalid business ID format.')
  })
  .strict();

export const runParamsSchema = z
  .object({
    businessId: z.string().uuid('Invalid business ID format.'),
    runId: z.string().uuid('Invalid run ID format.')
  })
  .strict();

export const periodParamsSchema = z
  .object({
    businessId: z.string().uuid('Invalid business ID format.'),
    period: z.string().regex(/^\d{4}-\d{2}$/, 'Period must use YYYY-MM format.')
  })
  .strict();

export const periodCloseBodySchema = z
  .object({
    reason: z.string().trim().max(300).optional().default('')
  })
  .strict()
  .optional()
  .default({});

export const periodReopenBodySchema = z
  .object({
    reason: z
      .string({ required_error: 'A reason is required to reopen a closed period.' })
      .trim()
      .min(3, 'Enter a reason of at least 3 characters.')
      .max(300)
  })
  .strict();

export const runReopenBodySchema = z
  .object({
    reason: z
      .string({ required_error: 'A reason is required to reopen a reviewed run.' })
      .trim()
      .min(3, 'Enter a reason of at least 3 characters.')
      .max(300)
  })
  .strict();

export const exportParamsSchema = z
  .object({
    businessId: z.string().uuid('Invalid business ID format.'),
    exportId: z.string().uuid('Invalid export ID format.')
  })
  .strict();

export const transactionEditParamsSchema = z
  .object({
    businessId: z.string().uuid('Invalid business ID format.'),
    runId: z.string().uuid('Invalid run ID format.'),
    transactionId: z.string().uuid('Invalid transaction ID format.')
  })
  .strict();

export const ALLOWED_EDIT_FIELD_ENUM = z.enum([
  'buyerGstin',
  'placeOfSupplyCode',
  'shipFromStateCode',
  'hsnCode',
  'gstRate',
  'invoiceDate',
  'originalInvoiceNumber',
  'transactionType'
]);

export const editTransactionBodySchema = z
  .object({
    fieldName: ALLOWED_EDIT_FIELD_ENUM,
    afterValue: z.union([z.string(), z.number(), z.null()]),
    reason: z
      .string({ required_error: 'A reason is required for every edit.' })
      .trim()
      .min(3, 'Enter a reason of at least 3 characters.')
      .max(300, 'Reason must be 300 characters or fewer.')
  })
  .strict();

export const revertTransactionBodySchema = z
  .object({
    reason: z
      .string({ required_error: 'A reason is required to revert to source.' })
      .trim()
      .min(3, 'Enter a reason of at least 3 characters.')
      .max(300, 'Reason must be 300 characters or fewer.')
  })
  .strict();

export const statelessRevalidateBodySchema = z
  .object({
    transactions: z.array(z.record(z.any())).min(1),
    rowIndex: z.number().int().positive(),
    action: z.enum(['edit', 'revert']).default('edit'),
    fieldName: ALLOWED_EDIT_FIELD_ENUM.optional(),
    afterValue: z.union([z.string(), z.number(), z.null()]).optional(),
    reason: z.string().trim().min(3, 'Enter a reason of at least 3 characters.').max(300)
  })
  .strict();

export const createRulesVersionSchema = z
  .object({
    versionId: z
      .string({ required_error: 'Rule version ID is required.' })
      .trim()
      .min(3)
      .max(40)
      .regex(/^[A-Z0-9_]+$/, 'Rule version ID must contain uppercase letters, numbers, or underscores.'),
    description: z.string().trim().min(4).max(200),
    validFrom: z.string().refine(isValidIsoDate, 'validFrom must be YYYY-MM-DD.'),
    validTo: z
      .string()
      .refine(isValidIsoDate, 'validTo must be YYYY-MM-DD.')
      .nullable()
      .optional(),
    allowedRates: z.array(z.number().min(0).max(100)).min(1),
    b2clThresholdInr: z.number().positive(),
    taxComparisonToleranceInr: z.number().min(0).max(10).optional().default(0.01),
    hsnRateTable: z
      .array(
        z
          .object({
            hsnCode: z.string().trim().min(4),
            allowedRates: z.array(z.number().min(0).max(100)).min(1),
            valid_from: z.string().refine(isValidIsoDate),
            valid_to: z.string().refine(isValidIsoDate).nullable().optional(),
            caVerification: z.string().default('TODO: verify with CA')
          })
          .strict()
      )
      .optional()
      .default([])
  })
  .strict();

export const rerunBodySchema = z
  .object({
    rulesVersionOverride: z.string().trim().min(3).max(40).optional().nullable()
  })
  .strict()
  .optional()
  .default({});

export const compareVersionsQuerySchema = z
  .object({
    baseRunId: z.string().uuid('Invalid base run ID format.'),
    targetRunId: z.string().uuid('Invalid target run ID format.')
  })
  .strict();

export const buyerGstinSearchQuerySchema = z
  .object({
    buyerGstin: z.string().trim().min(15, 'GSTIN must be 15 characters.').max(15)
  })
  .strict();

export const anomalyOverridesSchema = z
  .object({
    largeInvoiceAbsoluteInr: z.coerce.number().positive().optional(),
    largeInvoiceMedianMultiplier: z.coerce.number().positive().optional(),
    invoiceGapThreshold: z.coerce.number().int().min(1).optional(),
    highReturnRatePercent: z.coerce.number().positive().max(100).optional(),
    highReturnMinGrossSaleInr: z.coerce.number().min(0).optional(),
    minSampleForMedian: z.coerce.number().int().min(1).optional()
  })
  .strict()
  .optional()
  .default({});

export const runAnomaliesQuerySchema = z
  .object({
    previousRunId: z.string().uuid('Invalid previous run ID format.').optional(),
    largeInvoiceAbsoluteInr: z.coerce.number().positive().optional(),
    largeInvoiceMedianMultiplier: z.coerce.number().positive().optional(),
    invoiceGapThreshold: z.coerce.number().int().min(1).optional(),
    highReturnRatePercent: z.coerce.number().positive().max(100).optional(),
    highReturnMinGrossSaleInr: z.coerce.number().min(0).optional()
  })
  .strict();

export const createShareLinkSchema = z
  .object({
    expiresInHours: z.coerce.number().min(1).max(24 * 30).optional().default(72),
    expiresAt: z.string().datetime().optional(),
    maskBuyerPii: z.boolean().optional().default(true),
    passcode: z
      .string()
      .trim()
      .min(4, 'Share passcode must be 4 to 64 characters.')
      .max(64, 'Share passcode must be 4 to 64 characters.')
      .optional()
      .nullable()
  })
  .strict()
  .optional()
  .default({});

export const shareLinkParamsSchema = z
  .object({
    businessId: z.string().uuid('Invalid business ID format.'),
    linkId: z.string().uuid('Invalid share link ID format.')
  })
  .strict();

export const signOutEverywhereSchema = z.object({}).strict().optional().default({});

export const updateRetentionSchema = z
  .object({
    retentionDays: z
      .coerce
      .number()
      .int()
      .refine((n) => [30, 90, 180, 365].includes(n), 'Retention period must be 30, 90, 180, or 365 days.'),
    autoDeleteEnabled: z.boolean()
  })
  .strict();

export const retentionRunNowSchema = z
  .object({
    asOfIso: z.string().datetime().optional()
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.asOfIso !== undefined && process.env.NODE_ENV !== 'test') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['asOfIso'],
        message: 'asOfIso is forbidden outside test environments.'
      });
    }
  })
  .optional()
  .default({});

export const deleteBusinessDataSchema = z
  .object({
    confirmationText: z
      .string({ required_error: 'Typed confirmation is required.' })
      .trim(),
    deleteBusinessProfile: z.boolean().optional().default(false)
  })
  .strict();

const reminderInputShape = {
  returnType: z.string().trim().min(2).max(40),
  period: z.string().regex(/^\d{4}-\d{2}$/, 'Period must use YYYY-MM format.'),
  dueDate: z.string().refine(isValidIsoDate, 'dueDate must be a valid YYYY-MM-DD date.'),
  note: z
    .string()
    .trim()
    .max(240)
    .optional()
    .default('Verify due date on the GST portal before filing.'),
  isActive: z.boolean().optional().default(true)
};

export const reminderInputSchema = z.object(reminderInputShape).strict();

export const reminderUpdateSchema = z.object(reminderInputShape).partial().strict();

export const reminderIdParamSchema = z
  .object({
    reminderId: z.string().uuid('Invalid reminder ID format.')
  })
  .strict();

export const notificationPrefsSchema = z
  .object({
    emailOnReportReady: z.boolean().optional(),
    emailReminders: z.boolean().optional(),
    whatsappEnabled: z.boolean().optional(),
    preferredLocale: z.enum(['en', 'hi']).optional()
  })
  .strict();

export const savedFilterCreateSchema = z
  .object({
    name: z.string().trim().min(1, 'Filter name is required.').max(80),
    filterJson: z
      .object({
        statusMode: z.string().optional(),
        search: z.string().optional(),
        categoryFilter: z.string().optional(),
        reconSlice: z.string().optional(),
        period: z.string().optional()
      })
      .strict()
  })
  .strict();

export const savedFilterParamsSchema = z
  .object({
    businessId: z.string().uuid('Invalid business ID format.'),
    filterId: z.string().uuid('Invalid saved filter ID format.')
  })
  .strict();

export const statelessAnalyzeBatchSchema = z
  .object({
    transactions: z.array(z.record(z.any())).min(1),
    currentPeriod: z.string().optional(),
    previousPeriod: z.string().optional().nullable(),
    config: anomalyOverridesSchema
  })
  .strict();

export const createMappingTemplateSchema = z
  .object({
    businessId: z.string().uuid().nullable().optional().default(null),
    isSystem: z.boolean().optional().default(false),
    marketplace: z.string().trim().min(2).max(40),
    templateKey: z
      .string()
      .trim()
      .min(3)
      .max(60)
      .regex(/^[A-Z0-9_]+$/, 'Template key must contain uppercase letters, numbers, or underscores.'),
    displayName: z.string().trim().min(3).max(120),
    fieldMap: z.record(
      z
        .object({
          source: z.string().trim().min(1),
          type: z.enum(['gstin', 'string', 'date', 'state', 'number']),
          defaultValue: z.any().optional()
        })
        .strict()
    ),
    gstRateColumns: z.array(z.string().trim().min(1)).min(1),
    reportedTaxMap: z
      .object({
        igst: z.string().trim().min(1),
        cgst: z.string().trim().min(1),
        sgst: z.string().trim().min(1),
        total: z.string().trim().min(1)
      })
      .strict(),
    creditNoteConfig: z
      .object({
        creditNoteNumberColumn: z.string().trim().min(1),
        creditNoteDateColumn: z.string().trim().optional().default(''),
        originalInvoiceColumn: z.string().trim().min(1)
      })
      .strict()
      .nullable()
      .optional()
      .default(null),
    ignoredColumns: z.array(z.string().trim().min(1)).optional().default([])
  })
  .strict();

export const previewMappingSchema = z
  .object({
    csvText: z.string().min(1, 'CSV content is required for preview.'),
    templateConfig: createMappingTemplateSchema
  })
  .strict();

export const versionedUploadBodySchema = z
  .object({
    useSample: z.boolean().optional(),
    csvText: z.string().optional(),
    fileName: z.string().trim().max(180).optional(),
    period: z
      .string()
      .regex(/^\d{4}-\d{2}$/, 'Period must use YYYY-MM format (for example, 2026-11).')
      .optional()
      .nullable(),
    gstinRegistrationId: z.string().uuid('Invalid GSTIN registration ID.').optional().nullable(),
    mappingTemplateId: z.string().uuid('Invalid mapping template ID.').optional().nullable(),
    strictUnknownColumns: z.boolean().optional().default(false)
  })
  .strict()
  .optional()
  .default({});

export const memberParamsSchema = z
  .object({
    businessId: z.string().uuid('Invalid business ID format.'),
    memberId: z.string().uuid('Invalid member ID format.')
  })
  .strict();

export const gstinStringSchema = z
  .string({ required_error: 'GSTIN is required.' })
  .trim()
  .transform((v) => v.toUpperCase())
  .superRefine((val, ctx) => {
    const res = validateGstin(val);
    if (!res.valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `GSTIN "${val}" is not valid (${res.reason}). Check all 15 characters and the last check digit.`
      });
    }
  });

export const gstinRegistrationInputSchema = z
  .object({
    gstin: gstinStringSchema,
    label: z.string().trim().max(80, 'Label must be 80 characters or fewer.').optional(),
    registrationType: z
      .enum(['REGULAR', 'COMPOSITION', 'ISD', 'TCS'])
      .default('REGULAR'),
    isPrimary: z.boolean().optional().default(false)
  })
  .strict();

export const createBusinessSchema = z
  .object({
    legalName: z
      .string({ required_error: 'Business legal name is required.' })
      .trim()
      .min(2, 'Legal name must be at least 2 characters.')
      .max(160, 'Legal name must be 160 characters or fewer.'),
    tradeName: z.string().trim().max(160).optional().nullable(),
    gstins: z
      .array(gstinRegistrationInputSchema)
      .min(1, 'At least one valid GSTIN is required.')
      .max(20, 'Maximum 20 GSTINs per onboarding request.')
  })
  .strict();

export const inviteMemberSchema = z
  .object({
    email: z
      .string({ required_error: 'Member email is required.' })
      .trim()
      .toLowerCase()
      .email('Enter a valid email address.'),
    role: z.enum(['owner', 'staff', 'ca_readonly'], {
      errorMap: () => ({ message: 'Role must be owner, staff, or ca_readonly.' })
    })
  })
  .strict();

export const updateMemberSchema = z
  .object({
    role: z.enum(['owner', 'staff', 'ca_readonly']).optional(),
    status: z.enum(['invited', 'active', 'revoked']).optional()
  })
  .strict()
  .refine((data) => data.role !== undefined || data.status !== undefined, {
    message: 'Provide role or status to update.'
  });

export const signedUploadUrlSchema = z
  .object({
    fileName: z
      .string({ required_error: 'File name is required.' })
      .trim()
      .min(5, 'File name is too short.')
      .max(180, 'File name is too long.')
      .refine((name) => !name.includes('..') && !name.includes('/') && !name.includes('\\'), {
        message: 'File name must not contain path separators.'
      })
      .refine((name) => name.toLowerCase().endsWith('.csv'), {
        message: 'Only .csv files are accepted for upload.'
      }),
    period: z
      .string({ required_error: 'Return period is required.' })
      .regex(/^\d{4}-\d{2}$/, 'Period must use YYYY-MM format (for example, 2026-11).'),
    contentType: z
      .enum(['text/csv', 'application/csv', 'application/vnd.ms-excel', 'text/plain'])
      .default('text/csv')
  })
  .strict();

export const signedDownloadUrlSchema = z
  .object({
    bucket: z.enum(['gstflow-uploads', 'gstflow-exports']),
    storagePath: z
      .string({ required_error: 'Storage path is required.' })
      .trim()
      .min(10, 'Invalid storage path.')
      .refine((p) => !p.includes('..') && !p.startsWith('/'), {
        message: 'Storage path must be relative without parent traversal.'
      }),
    runId: z.string().uuid().optional()
  })
  .strict();

export const csvPayloadSchema = z
  .object({
    useSample: z.boolean().optional(),
    isSample: z.boolean().optional(),
    csvText: z.string().optional(),
    fileName: z.string().trim().max(180).optional(),
    mappingTemplate: z.record(z.any()).nullable().optional(),
    strictUnknownColumns: z.boolean().optional().default(false)
  })
  .strict()
  .optional()
  .default({});

const exportPayloadShape = {
  batch: z
    .object({
      ok: z.literal(true),
      error: z.any().nullable().optional(),
      transactions: z.array(z.record(z.any())).min(1, 'At least one transaction is required.'),
      summaries: z.record(z.any())
    })
    .strict(),
  meta: z.record(z.any()).nullable().optional(),
  period: z
    .string()
    .trim()
    .refine(
      (v) => v === 'ALL' || /^\d{4}-\d{2}$/.test(v) || isValidIsoDate(v),
      'Invalid period format.'
    )
    .optional()
};

export const exportPayloadSchema = z.object(exportPayloadShape).strict();

export const accountingLedgerConfigSchema = z
  .object({
    companyName: z.string().trim().max(120).optional(),
    salesLedger: z.string().trim().max(80).optional(),
    creditNoteLedger: z.string().trim().max(80).optional(),
    b2cPartyLedger: z.string().trim().max(80).optional(),
    cgstLedger: z.string().trim().max(80).optional(),
    sgstLedger: z.string().trim().max(80).optional(),
    igstLedger: z.string().trim().max(80).optional(),
    utgstLedger: z.string().trim().max(80).optional(),
    cessLedger: z.string().trim().max(80).optional()
  })
  .strict()
  .optional()
  .default({});

export const accountingExportRunBodySchema = z
  .object({
    format: z.enum(['tally_xml', 'zoho_csv', 'busy_xlsx']),
    ledgerConfig: accountingLedgerConfigSchema
  })
  .strict();

export const statelessAccountingExportSchema = z
  .object({
    ...exportPayloadShape,
    format: z.enum(['tally_xml', 'zoho_csv', 'busy_xlsx']),
    ledgerConfig: accountingLedgerConfigSchema
  })
  .strict();
