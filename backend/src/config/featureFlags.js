/**
 * Stage 10 Differentiator Feature Flags — ALL OFF BY DEFAULT.
 * Must be explicitly enabled via environment variables (`=true`).
 */
export function getFeatureFlags(overrides = {}) {
  return {
    settlementRecon:
      overrides.settlementRecon !== undefined
        ? Boolean(overrides.settlementRecon)
        : process.env.FEATURE_SETTLEMENT_RECON === 'true',
    feesSummary:
      overrides.feesSummary !== undefined
        ? Boolean(overrides.feesSummary)
        : process.env.FEATURE_FEES_SUMMARY === 'true',
    tcsCheck:
      overrides.tcsCheck !== undefined
        ? Boolean(overrides.tcsCheck)
        : process.env.FEATURE_TCS_CHECK === 'true',
    multiGstinReports:
      overrides.multiGstinReports !== undefined
        ? Boolean(overrides.multiGstinReports)
        : process.env.FEATURE_MULTI_GSTIN_REPORTS === 'true',
    accountingExport:
      overrides.accountingExport !== undefined
        ? Boolean(overrides.accountingExport)
        : process.env.FEATURE_ACCOUNTING_EXPORT === 'true'
  };
}
