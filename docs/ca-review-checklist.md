# CA Review Checklist — GSTFlow Assumptions & Rules

This document consolidates every statutory, marketplace-mapping, and validation assumption implemented across the CSV parser (`backend/src/services/parser/`) and the GST calculation/classification/validation core (`gst-engine/`) through Step 5b. Each item must be reviewed and signed off by a Chartered Accountant (CA) before live return preparation.

---

## 1. ISO Timestamp Timezone Conversion to IST
- **Rule:** Invoice date derived from ISO 8601 timestamps with timezone offsets.
- **Where it lives in code:**
  - `backend/src/services/parser/normalizers.js` → `parseIndianDate`
  - `gst-engine/rules/taxRulesConfig.js` → `normalizeToIstDate`
  - `gst-engine/index.js` → `normalizeTransactionInput`
- **Current behaviour:** The parser preserves full ISO timestamps (including their original UTC offset, e.g. `2026-11-30T20:00:00+00:00`) and passes them to `gst-engine`, where `normalizeToIstDate` shifts each timestamp using its own offset to IST (`UTC+05:30`) before extracting the `YYYY-MM-DD` calendar date (so `2026-11-30T18:30:00+00:00` or `20:00:00+00:00` lands on `2026-12-01` in December).
- **Question to ask the CA:** Confirm that all Amazon India GST invoices and credit notes should be bucketed into return periods using IST (`UTC+05:30`) calendar dates rather than the raw UTC date printed in the CSV timestamp.

## 2. Numeric Date Format Order (`DD-MM-YYYY` vs `MM-DD-YYYY`)
- **Rule:** Parsing slash-, dash-, or dot-separated numeric dates in CSV uploads.
- **Where it lives in code:**
  - `backend/src/services/parser/normalizers.js` → `parseIndianDate`
- **Current behaviour:** Numeric dates like `02/11/2026` or `02-11-2026` are parsed strictly as Indian `DD-MM-YYYY` (2 November 2026). Invalid calendar dates (such as `30-02-2026`) are not coerced and are left raw so `gst-engine` flags `INVALID_INVOICE_DATE`.
- **Question to ask the CA:** Confirm whether any seller/accounting exports expected later could arrive in US `MM-DD-YYYY` format, or if `DD-MM-YYYY` should remain the sole non-ISO numeric standard.

## 3. Credit Note Original Invoice Date & Cross-Period Credit Notes
- **Rule:** Mapping Amazon MTR `Refund` rows (`Credit Note No`, `Invoice Number`, `Credit Note Date`) and checking original invoices in the upload.
- **Where it lives in code:**
  - `backend/src/services/parser/mappingConfig.js` → `REPORT_MAPPINGS` (`AMAZON_IN_MTR.creditNoteConfig`)
  - `backend/src/services/parser/parseCsvReport.js` → `mapRowToCommonTransaction`
  - `gst-engine/validation/validateTransaction.js` → `applyBatchChecks` (`ORIGINAL_INVOICE_NOT_IN_UPLOAD`)
- **Current behaviour:** When `Credit Note No` is present, it becomes `invoiceNumber`, `Credit Note Date` becomes `invoiceDate`, `Invoice Number` becomes `originalInvoiceNumber`, and `originalInvoiceDate` is left `null` (because Amazon MTR sets `Invoice Date` on refund rows to the refund date rather than the original sale date, while `Order Date` is the order date). If `originalInvoiceNumber` is missing from active `SALE` rows in the same upload, `applyBatchChecks` raises `WARNING: ORIGINAL_INVOICE_NOT_IN_UPLOAD` while keeping the credit note reportable.
- **Question to ask the CA:**
  1. For `CDNR`/`CDNUR` reporting, should `originalInvoiceDate` be looked up from prior-period invoice records (or left blank if not mandatory in GSTR-1 post-amendment), and should `Order Date` never be used as a substitute?
  2. Confirm that cross-period credit notes (`ORIGINAL_INVOICE_NOT_IN_UPLOAD`) should remain reportable (`WARNING` only) once verified against prior filings.

## 4. Supplier State (Seller GSTIN Prefix) vs Ship-From State (FBA / APOB)
- **Rule:** Determining supply type (`INTRASTATE` vs `INTERSTATE`) and flagging warehouse state mismatches.
- **Where it lives in code:**
  - `gst-engine/index.js` → `normalizeTransactionInput` (`supplierStateCode`)
  - `gst-engine/classification/classifyTransaction.js` → `determineSupplyType`
  - `gst-engine/validation/validateTransaction.js` → `validateSingleTransaction` (`SELLER_STATE_MISMATCH`)
- **Current behaviour:** `supplierStateCode` is derived from the first 2 digits of `sellerGstin` (falling back to `defaultShipFromState` / `shipFromStateCode` if absent). `determineSupplyType` compares `supplierStateCode` against `placeOfSupplyCode` (`Ship To State`). If `shipFromStateCode` differs from `supplierStateCode` (e.g. West Bengal GSTIN `19...` shipping from a Karnataka warehouse `29`), `validateSingleTransaction` emits `WARNING: SELLER_STATE_MISMATCH`.
- **Question to ask the CA:** Confirm that `supplierStateCode` (seller GSTIN registration state) vs `Ship To State` is always the authoritative pair for IGST vs CGST+SGST determination, and clarify how FBA multi-state dispatches without a local state GSTIN (`SELLER_STATE_MISMATCH`) should be handled during review.

## 5. Ship-From State vs Bill-From State in Amazon MTR
- **Rule:** Selecting the physical origin column from Amazon MTR reports.
- **Where it lives in code:**
  - `backend/src/services/parser/mappingConfig.js` → `REPORT_MAPPINGS` (`AMAZON_IN_MTR.fieldMap.shipFromStateCode`)
- **Current behaviour:** Maps `Ship From State` to `shipFromStateCode` and records `Bill From State` only as `sellerStateRaw` metadata (not used for tax calculation).
- **Question to ask the CA:** Confirm that `Ship From State` (rather than `Bill From State`) is the right column to compare against `supplierStateCode` for FBA/APOB exception detection.

## 6. Versioned GST Rate Slabs (`allowedRates`)
- **Rule:** Permitted GST rate percentages by effective date window.
- **Where it lives in code:**
  - `gst-engine/rules/taxRulesConfig.js` → `TAX_RULES_VERSIONS` (`IN_GST_2017_V1`, `IN_GST_2025_V2`)
  - `gst-engine/calculation/calculateTax.js` → `calculateTax`
  - `gst-engine/validation/validateTransaction.js` → `validateSingleTransaction` (`INVALID_GST_RATE`)
- **Current behaviour:** `IN_GST_2017_V1` (`2017-07-01` to `2025-09-21`) allows `[0, 0.25, 3, 5, 12, 18, 28]`; `IN_GST_2025_V2` (`2025-09-22` onward) allows `[0, 0.25, 3, 5, 12, 18, 28, 40]`. Any rate outside the active version's `allowedRates` triggers `ERROR: INVALID_GST_RATE` and blocks tax calculation.
- **Question to ask the CA:** Verify the exact `allowedRates` list and `valid_from` / `valid_to` cutover dates for `IN_GST_2025_V2` against applicable CBIC rate-rationalisation notifications for the seller's filing period.

## 7. B2CL Threshold (`b2clThresholdInr`)
- **Rule:** Invoice value threshold separating `B2CS` from `B2CL` (and `B2CS_REFUND` from `CDNUR`) for interstate unregistered buyers.
- **Where it lives in code:**
  - `gst-engine/rules/taxRulesConfig.js` → `TAX_RULES_VERSIONS` (`b2clThresholdInr`)
  - `gst-engine/classification/classifyTransaction.js` → `classifyTransaction`
- **Current behaviour:** Configured at `250000` INR in both `IN_GST_2017_V1` and `IN_GST_2025_V2`. Interstate B2C sales with `Math.abs(invoiceTotal) > 250000` classify as `B2CL` (and credit notes above threshold as `CDNUR`).
- **Question to ask the CA:** Confirm the statutory `b2clThresholdInr` for the seller's filing period (specifically whether `₹1,00,000` applies for any post-notification periods instead of `₹2,50,000`, and confirm comparison against `invoiceTotal` vs `taxableValue`).

## 8. B2CS Credit Notes (`B2CS_REFUND` vs `CDNUR` / Table 7 Netting)
- **Rule:** Classification of unregistered buyer credit notes at or below the B2CL threshold (or intrastate).
- **Where it lives in code:**
  - `gst-engine/classification/classifyTransaction.js` → `classifyTransaction`
- **Current behaviour:** Classifies unregistered interstate credit notes with `|invoiceTotal| > b2clThresholdInr` as `CDNUR`, and all other unregistered credit notes (intrastate or `<= b2clThresholdInr`) as `B2CS_REFUND` with negative taxable value and negative tax so they net against `B2CS` totals.
- **Question to ask the CA:** Confirm that small unregistered returns (`B2CS_REFUND`) should be netted state- and rate-wise inside GSTR-1 Table 7 (`B2CS`) rather than reported as separate credit notes.

## 9. HSN-to-Rate Master Lookup Table (`HSN_RATE_TABLE`)
- **Rule:** Cross-checking each row's GST rate against an authoritative HSN tariff table.
- **Where it lives in code:**
  - `gst-engine/rules/hsnRateConfig.js` → `HSN_RATE_TABLE`, `getHsnRateRule`
  - `gst-engine/validation/validateTransaction.js` → `validateSingleTransaction` (`HSN_RATE_MISMATCH`)
- **Current behaviour:** `HSN_RATE_TABLE` ships empty (`[]`) with zero invented tariff rates. When CA-verified entries `(hsnCode, allowedRates, valid_from, valid_to)` are added, mismatches produce `WARNING: HSN_RATE_MISMATCH` (never `ERROR`).
- **Question to ask the CA:** Provide the verified HSN-to-rate schedule (including `valid_from`/`valid_to` dates and value-based dual-slab notes if applicable) for the seller's product catalog so `HSN_RATE_TABLE` can be populated.

## 10. Dominant vs Minority Rate Consistency per HSN / SKU
- **Rule:** Detecting intra-upload rate anomalies when the same HSN or SKU is billed at different GST rates.
- **Where it lives in code:**
  - `gst-engine/validation/validateTransaction.js` → `applyBatchChecks`, `summarizeRateDistribution`, `appendRateConsistencyIssue` (`INCONSISTENT_HSN_RATE`, `INCONSISTENT_SKU_RATE`)
- **Current behaviour:** Across active non-cancelled rows with valid GST slabs, if an HSN or SKU appears with multiple rates, only rows using minority rates are flagged with `WARNING` (stating the dominant rate and its row count). If the top rates are tied in count, all rows for that HSN/SKU are flagged as tied.
- **Question to ask the CA:** Confirm whether any HSNs in the seller's catalog legitimately carry two rates in the same upload (e.g., value-threshold apparel/footwear slabs or bundled goods) and should be allow-listed rather than flagged.

## 11. Source-Reported vs Engine-Computed Tax Tolerance
- **Rule:** Reconciling marketplace-reported `CGST`/`SGST`/`IGST`/`Total` against engine-computed tax per row.
- **Where it lives in code:**
  - `gst-engine/rules/taxRulesConfig.js` → `TAX_RULES_VERSIONS` (`taxComparisonToleranceInr`, `taxMismatchToleranceInr`)
  - `gst-engine/index.js` → `buildTaxComparison`
  - `gst-engine/validation/validateTransaction.js` → `validateSingleTransaction` (`TAX_TYPE_MISMATCH`, `TAX_CALCULATION_MISMATCH`, `TAX_COMPONENT_MISMATCH`)
- **Current behaviour:** Any wrong tax head (IGST on intrastate, or CGST/SGST/UTGST on interstate) triggers `ERROR: TAX_TYPE_MISMATCH`. Per-component and total variances exceeding `taxComparisonToleranceInr` (`0.01` INR) trigger `WARNING: TAX_CALCULATION_MISMATCH` (when total differs) or `WARNING: TAX_COMPONENT_MISMATCH` (when total matches but components differ), reporting exact rupee differences.
- **Question to ask the CA:** Confirm whether `₹0.01` (1 paise) is the desired comparison threshold or if a small rounding tolerance (e.g., `₹0.50` or `₹1.00`) is acceptable for line-level vs invoice-level marketplace rounding differences.

## 12. `Cancel` Transactions Without Invoice Numbers
- **Rule:** Handling marketplace `Cancel` rows where `Invoice Number` is blank.
- **Where it lives in code:**
  - `gst-engine/validation/validateTransaction.js` → `validateSingleTransaction` (`CANCELLED_TRANSACTION`)
  - `gst-engine/index.js` → `summarizeTransactions`
- **Current behaviour:** `Cancel` rows classify as `CANCELLED` (`supplyType: 'NONE'`, zero calculated tax), are excluded from reportable GSTR-1 summaries, do not trigger `MISSING_INVOICE_NUMBER` error, and carry `INFO: CANCELLED_TRANSACTION` with `status: 'VALID'`.
- **Question to ask the CA:** Confirm that pre-dispatch `Cancel` rows without an invoice number should always be silently excluded (`INFO` only), whereas post-invoice cancellations in a marketplace report would appear as `Refund` / `CREDIT_NOTE` rows instead.

## 13. `FreeReplacement` and Unrecognized Transaction Types
- **Rule:** Handling `FreeReplacement` rows in Amazon MTR reports.
- **Where it lives in code:**
  - `gst-engine/index.js` → `TRANSACTION_TYPE_MAP`
  - `gst-engine/classification/classifyTransaction.js` → `classifyTransaction` (`NEEDS_REVIEW`)
  - `gst-engine/validation/validateTransaction.js` → `validateSingleTransaction` (`UNKNOWN_TRANSACTION_TYPE`)
- **Current behaviour:** `FreeReplacement` is not mapped to `SALE` or `CANCELLED`; it becomes `transactionType: 'UNKNOWN'`, classifies as `NEEDS_REVIEW`, and triggers `ERROR: UNKNOWN_TRANSACTION_TYPE` (plus `MISSING_INVOICE_NUMBER` if blank), excluding it from reportable totals.
- **Question to ask the CA:** Confirm how zero-value `FreeReplacement` warranty/replacement dispatches should be treated for GST (excluded as non-taxable replacement, or documented via delivery challan / ITC reversal review).

## 14. HSN Mandatory Digit Length (4 vs 6 vs 8 Digits)
- **Rule:** Validating HSN/SAC numeric length.
- **Where it lives in code:**
  - `gst-engine/validation/validateTransaction.js` → `validateSingleTransaction` (`MISSING_HSN_CODE`, `NON_STANDARD_HSN_FORMAT`)
- **Current behaviour:** Blank HSN triggers `ERROR: MISSING_HSN_CODE`. Non-empty HSNs that are not 4, 6, or 8 digits trigger `WARNING: NON_STANDARD_HSN_FORMAT`. Currently 4-digit HSNs pass without warning.
- **Question to ask the CA:** Confirm the seller's aggregate annual turnover (> ₹5 crore requires mandatory 6-digit HSN on B2B/B2C or 6-digit minimum) so 4-digit HSNs can be flagged if required for this seller.

## 15. Union Territory Tax (`UTGST` vs `SGST`)
- **Rule:** Choosing `SGST` vs `UTGST` for intrastate supplies in Union Territories.
- **Where it lives in code:**
  - `gst-engine/rules/stateCodes.js` → `GST_STATE_CODES`
  - `gst-engine/calculation/calculateTax.js` → `calculateTax`
- **Current behaviour:** Uses `UTGST` for UTs without legislature (`04` Chandigarh, `26` Dadra & Nagar Haveli and Daman & Diu, `31` Lakshadweep, `35` A&N Islands, `38` Ladakh, `97` Other Territory) and `SGST` for UTs with legislature (`01` J&K, `07` Delhi, `34` Puducherry).
- **Question to ask the CA:** Confirm `UTGST` vs `SGST` treatment specifically for Jammu & Kashmir (`01`), Ladakh (`38`), merged DNH & Daman & Diu (`26` vs legacy `25`), and Other Territory (`97`).

## 16. Section 9(5) / GSTR-1 Table 14 (`isEcommerceOperatorSupply`)
- **Rule:** Flagging supplies where tax is payable by the e-commerce operator under Section 9(5).
- **Where it lives in code:**
  - `backend/src/services/parser/parseCsvReport.js` → `mapRowToCommonTransaction` (`isEcommerceOperatorSupply: false`)
  - `gst-engine/classification/classifyTransaction.js` → `classifyTransaction` (`table14Applicable`)
- **Current behaviour:** Defaults `isEcommerceOperatorSupply` to `false` for Amazon India MTR goods reports (`table14Applicable: false`).
- **Question to ask the CA:** Confirm whether the seller supplies any notified Section 9(5) services (where Table 14 applies) or only standard goods under Section 52 TCS.

## 17. Specialized GSTIN Formats (UIN / UN Bodies)
- **Rule:** Regex structure check for 15-character GSTINs.
- **Where it lives in code:**
  - `gst-engine/validation/gstinValidator.js` → `GSTIN_REGEX`, `validateGstin`
- **Current behaviour:** Enforces `^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$` plus valid state code and Mod-36 checksum.
- **Question to ask the CA:** Confirm whether any buyers hold specialized registrations (e.g., UN bodies / embassies / UIN or ISD/TDS/TCS GSTINs) whose positions 13–14 differ from standard `Z` registrations.

## 18. Multi-GSTIN Registration Types (`REGULAR`, `COMPOSITION`, `ISD`, `TCS`)
- **Rule:** Capturing registration type per GSTIN during business onboarding.
- **Where it lives in code:**
  - `database/migrations/001_core_tenancy.sql` → `gstin_registrations.registration_type`
  - `backend/src/validation/schemas.js` → `gstinRegistrationInputSchema`
- **Current behaviour:** Accepts `REGULAR`, `COMPOSITION`, `ISD`, or `TCS` (default `REGULAR`), and validates every GSTIN with regex + Mod-36 checksum.
- **Question to ask the CA:** Confirm whether composition-dealer (`COMPOSITION`) or ISD registrations require distinct GSTR-1 exclusion rules before enabling multi-GSTIN return generation.

## 19. CA Read-Only Access Boundary (`ca_readonly`)
- **Rule:** Limiting what an external CA user can view or download.
- **Where it lives in code:**
  - `database/migrations/006_rls_and_storage_policies.sql` → `exports_select`, `runs_update`, `uploads_write`
  - `backend/src/routes/foundationRoutes.js` → `createFoundationRouter`
- **Current behaviour:** `ca_readonly` can inspect business registrations, runs, transactions, and `audit_log`, can never upload/edit/approve, and via RLS can download `exports` only after the owner marks the run `reviewed`.
- **Question to ask the CA:** Confirm whether CAs should also inspect unapproved draft runs directly inside Review (read-only) before giving feedback, or only after owner sign-off.

## 20. Integer Paise Representation & Basis-Point Rates
- **Rule:** Storing monetary values and GST rates without floating-point rounding drift.
- **Where it lives in code:**
  - `database/migrations/003_uploads_runs_transactions.sql` → `transactions`, `processing_runs` (`*_paise`, `gst_rate_bps`)
  - `backend/src/config/env.js` → `rupeesToPaise`, `paiseToRupees`
- **Current behaviour:** Database columns store money as `bigint` integer paise (`₹1.00 = 100`) and GST rates as integer basis points (`18% = 1800`, `0.25% = 25`).
- **Question to ask the CA:** Confirm whether line-level paise rounding vs invoice-level rounding matches your client's accounting software (Tally/Zoho) reconciliation expectations.

## 21. Overlapping Multi-Period CSV Uploads & Superseding Versions
- **Rule:** Splitting multi-month CSV uploads by IST invoice month and superseding prior versions.
- **Where it lives in code:**
  - `backend/src/services/history/uploadIngestionService.js` → `partitionTransactionsByPeriod`, `ingestVersionedUpload`
  - `database/migrations/003_uploads_runs_transactions.sql` → `uq_uploads_no_duplicate_hash`, `uq_uploads_one_current_version`
- **Current behaviour:** Identical file hashes for the same business, GSTIN registration, and period are blocked. Different files for the same period create a new `version` (`v2`) that supersedes `v1` (`v1` stays read-only). When a single CSV spans multiple months (for example `2026-11` and `2026-12`), each period receives its own slice; any undated error rows attach to the latest period in that upload.
- **Question to ask the CA:** Confirm that superseding an entire period's prior upload on re-upload (rather than appending incremental rows) matches your monthly return review workflow, and confirm whether undated error rows in multi-month files should block upload until dated or attach to the latest period.

## 22. Duplicate Active Invoice Line Database Constraint
- **Rule:** Database-level prevention of double-counted active invoice lines while keeping engine-flagged duplicate rows visible for review.
- **Where it lives in code:**
  - `database/migrations/003_uploads_runs_transactions.sql` → `uq_transactions_unique_active_line`
  - `backend/src/db/inMemoryRlsStore.js` → `persistUploadAndRun`
- **Current behaviour:** The unique index enforces uniqueness on `(business_id, gstin_registration_id, period, run_id, invoice_number, transaction_type, hsn_code, sku, effective_taxable_paise)` only for active non-cancelled, non-`ERROR` rows, so accidental duplicate lines in a marketplace CSV flagged as `ERROR: DUPLICATE_INVOICE_LINE` by `gst-engine` are still persisted and visible in `Excluded` / `Errors`.
- **Question to ask the CA:** Confirm that storing flagged `ERROR` duplicate rows in `Excluded` (excluded from reportable totals) while blocking non-error duplicate lines is preferred over rejecting the entire CSV upload.

## 23. Inline Edit Allowed Fields & Source Immutability
- **Rule:** Restricting inline edits in the Review drawer to classification/metadata fields while blocking edits to monetary amounts and computed taxes.
- **Where it lives in code:**
  - `backend/src/services/edits/editRevalidationService.js` → `ALLOWED_EDITABLE_FIELDS`, `applyTransactionEditAndRevalidate`, `revertTransactionToSource`
  - `backend/src/validation/schemas.js` → `ALLOWED_EDIT_FIELD_ENUM`
- **Current behaviour:** Users with `owner` or `staff` role can edit only `buyerGstin`, `placeOfSupplyCode`, `shipFromStateCode`, `hsnCode`, `gstRate`, `invoiceDate`, `originalInvoiceNumber`, and `transactionType` (with a required reason). `taxableValue`, `principalAmount`, `discountAmount`, `reportedTax`, and `calculatedTax` cannot be edited directly; every edit re-runs the full batch through `gst-engine`, preserves `source_row_json`, marks the row `"Edited"` in UI and Excel export, and supports reverting to source.
- **Question to ask the CA:** Confirm whether `taxableValue` / `principalAmount` / `discountAmount` should remain strictly locked to the source CSV (requiring a corrected re-upload if wrong), or if any amount adjustments should be allowed as overlay edits.


## 24. Warning-Gated Export Approval (`owner`-Only Sign-Off)
- **Rule:** Blocking Excel export when warnings exist until a business `owner` explicitly marks the run `Reviewed`.
- **Where it lives in code:**
  - `backend/src/routes/approvalRoutes.js` → `POST /api/businesses/:businessId/runs/:runId/review`, `POST .../export`
  - `frontend/src/views/ExportView.jsx` → `exportBlockedByApproval`
- **Current behaviour:** Runs containing zero warnings can be exported immediately; runs with 1 or more `WARNING` rows return HTTP `409 APPROVAL_REQUIRED` (`403` for `ca_readonly`) until an `owner` calls `POST .../review` (setting `approval_status = 'reviewed'`). `staff` and `ca_readonly` cannot approve a run.
- **Question to ask the CA:** Confirm whether zero-warning runs containing `ERROR` rows (excluded from reportable totals) should also require explicit owner sign-off before export, or whether gating only `WARNING` runs + requiring review is appropriate.

## 25. Approval Re-Opening on Later Edits or New Upload Versions
- **Rule:** Invalidating an existing `'reviewed'` sign-off whenever underlying data changes.
- **Where it lives in code:**
  - `backend/src/services/edits/editRevalidationService.js` → `applyTransactionEditAndRevalidate`, `revertTransactionToSource` (`run.approval_reopened`)
  - `backend/src/services/history/uploadIngestionService.js` → `ingestVersionedUpload`
- **Current behaviour:** Editing or reverting any row in a `'reviewed'` run transitions `approval_status` to `'reopened'` and records `run.approval_reopened` in `audit_log`. Uploading a newer version (`v2`) starts as `'pending_review'` when warnings exist. Export remains blocked until the owner re-approves.
- **Question to ask the CA:** Confirm whether editing a single row's non-tax label (e.g., `buyerName`) should always re-open approval, or only edits that change tax classification/amounts/validation status.

## 26. Pinned Tax Rule Versioning (`rules_version` with `valid_from` / `valid_to`)
- **Rule:** Freezing B2CL thresholds, GST rate slabs, tolerance, and HSN effective dates per rule version ID so historical runs never silently change.
- **Where it lives in code:**
  - `gst-engine/index.js` → `TAX_RULES_VERSIONS`, `processTransaction` (`pinnedRuleConfig`)
  - `backend/src/services/rules/rulesVersioningService.js` → `rerunProcessingRunWithPinnedRules`
- **Current behaviour:** Every processing run stores its `rules_version` (default `2026.04.1` with ₹2,50,000 B2CL threshold). Adding a new rule version (`POST /api/rules/versions`) does not alter existing runs; calling `POST .../rerun` re-evaluates the run using its pinned `rules_version` unless an explicit `rulesVersionOverride` is supplied.
- **Question to ask the CA:** Confirm the exact statutory effective dates (`valid_from` / `valid_to`) for rate notifications or B2CL threshold revisions before inserting new rule versions into production.

## 27. Deterministic Export Checksum & Workbook Manifest Metadata
- **Rule:** Stamping every Excel workbook and `exports` table row with reproducible provenance metadata and SHA-256 checksum.
- **Where it lives in code:**
  - `backend/src/services/rules/rulesVersioningService.js` → `computeDeterministicBatchChecksum`
  - `backend/src/services/export/exportToExcel.js` → `populateSummarySheet` (`4. Export & Rules Metadata`)
- **Current behaviour:** Every export records `exports` + `audit_log` (`run.exported`) and prints 9 metadata fields on `Summary` rows 38–46 (`Business`, `GSTIN`, `Period`, `Run ID`, `Engine Version`, `Rules Version`, `Exported Timestamp`, `Exported By`, `Checksum (SHA-256)`). The checksum hashes canonical business/period/run/version/row figures deterministically without wall-clock timestamps.
- **Question to ask the CA:** Confirm whether the checksum should cover only reportable summary rows or all rows including `Excluded` (currently covers every row in the run plus reportable summary totals).


## 28. Versioned Marketplace Mapping Templates (`mapping_templates`)
- **Rule:** Isolating marketplace CSV column headers from `gst-engine` inside versioned templates (`template_key`, `version`, `config_json`).
- **Where it lives in code:**
  - `backend/src/services/templates/mappingTemplateService.js` → `buildDefaultSystemTemplates`, `buildValidatedTemplateConfig`
  - `backend/src/services/parser/parseCsvReport.js` → `normalizeTemplateSpec`, `detectReportType`
- **Current behaviour:** `AMAZON_IN_MTR` v1 is seeded as an immutable system template version. Creating or modifying mappings never overwrites prior template versions; it inserts `version + 1` so old CSV files pinned to `v1` continue parsing identically.
- **Question to ask the CA:** Confirm whether any marketplace-specific custom discount or shipping columns in non-Amazon CSVs (Flipkart/Meesho) should map into `taxableValue` or remain separate columns prior to adding new system templates.

## 29. Zero Auto-Guessing & Guided Column Mapping on Unknown Headers
- **Rule:** Blocking silent heuristics when CSV headers do not match the selected template.
- **Where it lives in code:**
  - `backend/src/services/parser/parseCsvReport.js` → `detectReportType` (`UNKNOWN_COLUMNS_REQUIRE_MAPPING`, `MISSING_REQUIRED_COLUMNS`)
  - `frontend/src/components/GuidedMappingPanel.jsx` → `GuidedMappingPanel`
- **Current behaviour:** Whenever required columns are missing or strict template mode detects unrecognised columns, GSTFlow rejects direct ingestion and launches Guided Column Mapping with up to 5 sample preview rows. Users must explicitly map required canonical fields (and review a 5-row parsed preview) without any fuzzy header auto-guessing.
- **Question to ask the CA:** Confirm whether unknown extra columns added by Amazon in a minor report update should always pause for explicit admin acknowledgment in Guided Mapping, or whether pre-approved optional metadata columns may be safely ignored.

## 30. Admin-Only Creation & Versioning of Mapping Templates
- **Rule:** Preventing `staff` and `ca_readonly` users from modifying parsing definitions.
- **Where it lives in code:**
  - `backend/src/db/inMemoryRlsStore.js`, `backend/src/db/supabaseFoundationStore.js` → `createMappingTemplateVersion`
  - `backend/src/routes/templateRoutes.js` → `POST /api/mapping-templates`
- **Current behaviour:** Only platform admins can create/version `is_system = true` templates, and only business admins (`owner` role) or platform admins can create/version custom business templates (`staff` and `ca_readonly` receive HTTP `403`).
- **Question to ask the CA:** Confirm whether external CAs (`ca_readonly`) should remain read-only for column mapping templates, requesting template updates from the business owner rather than creating versions directly.


## 31. Configurable Invoice Sequence Gap Anomaly Check
- **Rule:** Detecting missing integer invoice numbers within prefix-grouped series (`ANOMALY_INVOICE_SEQUENCE_GAP`).
- **Where it lives in code:**
  - `gst-engine/analysis/anomalyChecks.js` → `checkInvoiceSequenceGaps`
  - `backend/src/config/anomalyConfig.js` → `invoiceGapThreshold` (default `1`)
- **Current behaviour:** Groups non-error `SALE` and `CANCELLED` invoice numbers by string prefix + trailing digits so cancelled invoice numbers consumed in the series do not create false gap alerts, and ignores `CREDIT_NOTE` rows. Flags a `WARNING` whenever `missingCount >= invoiceGapThreshold`.
- **Question to ask the CA:** Confirm whether marketplace-generated Amazon invoice series should trigger sequence gap checks (often Amazon splits fulfillment-center prefixes across series), or whether this check should filter strictly to the seller's own direct-invoice prefixes.

## 32. Unusually Large Invoice Thresholds (Median Ratio vs Absolute INR)
- **Rule:** Highlighting outlier invoices for pre-filing verification (`ANOMALY_LARGE_INVOICE`).
- **Where it lives in code:**
  - `gst-engine/analysis/anomalyChecks.js` → `checkLargeInvoices`
  - `backend/src/config/anomalyConfig.js` → `largeInvoiceAbsoluteInr` (`100000`), `largeInvoiceMedianMultiplier` (`5`), `minSampleForMedian` (`3`)
- **Current behaviour:** Flags any positive reportable `SALE` exceeding `5x` the batch median (when at least 3 sales exist) OR `>= ₹1,00,000`.
- **Question to ask the CA:** Confirm an appropriate absolute rupee limit and median multiplier for your seller's average ticket size (for example, higher-ticket electronics sellers may raise `largeInvoiceAbsoluteInr` to `₹2,50,000` or `₹5,00,000`).

## 33. High Return Rate Threshold (`creditNoteTaxable / grossSaleTaxable`)
- **Rule:** Flagging elevated credit-note / refund ratio in a period (`ANOMALY_HIGH_RETURN_RATE`).
- **Where it lives in code:**
  - `gst-engine/analysis/anomalyChecks.js` → `checkHighReturnRate`
  - `backend/src/config/anomalyConfig.js` → `highReturnRatePercent` (`15%`), `highReturnMinGrossSaleInr` (`1000`)
- **Current behaviour:** Computes `(abs(creditNoteTaxable) / grossSaleTaxable) * 100` across reportable rows in the scoped batch and raises a `WARNING` when it exceeds `15%`.
- **Question to ask the CA:** Confirm the expected seasonal return/refund percentage for the seller's product category (apparel sellers often see 18–25% returns during post-festival months and may prefer raising `highReturnRatePercent`).

## 34. Cross-Period SKU / HSN GST Rate Change Detection
- **Rule:** Flagging when the same SKU or HSN code shifts GST slab rates between months or within a batch (`ANOMALY_RATE_CHANGE_ACROSS_PERIODS`).
- **Where it lives in code:**
  - `gst-engine/analysis/anomalyChecks.js` → `checkRateChanges`
- **Current behaviour:** Compares observed effective GST rates per normalized `SKU` and `HSN` against the prior period's run (or flags multi-rate variance within a single period if no prior run exists), reporting old rate(s), new rate(s), and taxable value impacted.
- **Question to ask the CA:** Confirm that intentional statutory GST Council rate revisions (effective `valid_from` in a new `rules_version`) should still appear as an informational warning during the transition month for audit verification.


## 35. Email-Invited CA Acceptance & Approved-Only Export Boundary (`ca_readonly`)
- **Rule:** Granting external CAs read-only visibility (`ca_readonly`) while limiting exports to owner-reviewed runs.
- **Where it lives in code:**
  - `database/migrations/009_member_invite_accept_rls.sql` → `members_accept_own_invite`
  - `backend/src/routes/shareRoutes.js` → `POST /api/invites/accept`, `POST .../ca-pack`
- **Current behaviour:** Owners invite a CA by email (`role: 'ca_readonly'`). Once the CA signs in with that email and calls `POST /api/invites/accept`, they can view Review, History, and download Excel or CA Pack archives strictly for `'reviewed'` runs (unapproved runs return HTTP `403 APPROVAL_REQUIRED`).
- **Question to ask the CA:** Confirm whether your practice uses a shared CA firm email alias or individual partner emails (since each email invite binds to one authenticated user ID).

## 36. Share-Link Single-Run Snapshot & Hashed Token Revocation
- **Rule:** Exposing temporary read-only run access without storing bearer secrets in plaintext.
- **Where it lives in code:**
  - `backend/src/services/share/shareLinkService.js` → `generateShareToken`, `hashShareToken`
  - `backend/src/db/inMemoryRlsStore.js`, `backend/src/db/supabaseFoundationStore.js` → `createShareLink`, `resolveShareSnapshot`, `revokeShareLink`
- **Current behaviour:** Only a SHA-256 hash (`token_hash`) is persisted; the random token is displayed once on creation, scoped strictly to one `'reviewed'` run, expires automatically on `expires_at`, pauses automatically if the run is edited/reopened, logs every view in `audit_log` (`share_link.accessed`), and can be revoked immediately (`410 SHARE_LINK_REVOKED`).
- **Question to ask the CA:** Confirm the default link expiry window (`72` hours) and confirm whether CA share links should automatically expire once a newer monthly version (`v2`) supersedes that run.

## 37. Buyer Personal Details Masking on Share Links (`mask_buyer_pii`)
- **Rule:** Redacting B2C individual buyer PII when sharing read-only snapshots externally while preserving B2B commercial entity details.
- **Where it lives in code:**
  - `backend/src/services/share/caPackService.js` → `maskTransactionBuyerPii`
- **Current behaviour:** When `maskBuyerPii: true` (default on share links), B2C rows without a `buyerGstin` replace `buyerName` with `'Personal details masked'` (and strip optional contact fields) in both JSON responses and the CA Pack Excel workbook, whereas B2B/CDNR rows retain `buyerGstin` and corporate buyer names.
- **Question to ask the CA:** Confirm whether B2B sole-proprietor names linked to a GSTIN should remain unmasked for B2B invoice matching, or if `buyerName` should also be masked on B2B rows leaving only the 15-character `buyerGstin`.

## 38. CA Review Pack Contents (`export_type: 'ca_pack'`)
- **Rule:** Bundling workbook + machine-readable summary + assumptions + pinned rules snapshot into one reproducible ZIP archive.
- **Where it lives in code:**
  - `backend/src/services/share/caPackService.js` → `generateCaPackArchive`, `buildZipBuffer`
- **Current behaviour:** Every CA Pack `.zip` contains the Excel workbook, `summary.json`, `assumptions-checklist.md`, `rules-version.json`, and `README-CA-PACK.txt` stamped with the deterministic SHA-256 workbook checksum.
- **Question to ask the CA:** Confirm whether your practice needs any additional schedule file (such as a standalone HSN rate table CSV or GSTR-3B liability working sheet) included inside future CA Pack versions.


## 39. Configurable Data Retention Window & Scheduled Purge (`retention_settings`)
- **Rule:** Automatically removing uploaded files and processed transaction rows after the business's configured retention period (`30`, `90`, `180`, or `365` days).
- **Where it lives in code:**
  - `backend/src/services/retention/retentionService.js` → `runScheduledRetentionSweep`, `createRetentionScheduler`
  - `backend/src/routes/retentionRoutes.js` → `PUT /api/businesses/:businessId/retention`, `POST .../retention/run-now`
- **Current behaviour:** Defaults to `365` days with `auto_delete_enabled = false`. Only owners can enable automatic deletion or adjust the window. Sweeps remove expired storage files, uploads, runs, transaction rows, edits, export manifests, and share links.
- **Question to ask the CA:** Confirm the statutory GST record-keeping requirement (CGST Act Section 36 generally mandates maintaining books/records for `72` months / 6 years in offline accounting) so sellers confirm they hold local archival copies before enabling `30`- or `90`-day cloud auto-purge.

## 40. Permanent Self-Service Wipe (`"Delete my data"`) & Minimal Non-Personal Audit Record
- **Rule:** Requiring exact typed confirmation (`DELETE MY DATA`) and keeping only a non-personal deletion proof in `audit_log`.
- **Where it lives in code:**
  - `backend/src/routes/retentionRoutes.js` → `POST /api/businesses/:businessId/delete-my-data`
  - `backend/src/db/inMemoryRlsStore.js`, `backend/src/db/supabaseFoundationStore.js` → `deleteAllBusinessData`
- **Current behaviour:** Owners type `DELETE MY DATA` to delete all uploaded files, exports, share links, runs, and transactions immediately, while keeping a non-personal tombstone (`actor_user_id: null`, deleted row/file counts only) in `audit_log`.
- **Question to ask the CA:** Confirm whether deleting GST preparation workspaces mid-year should be blocked if an exported CA Pack exists for an unfiled period, or remain unrestricted under owner self-service rights.

## 41. Honest Infrastructure Backup Retention Caveat
- **Rule:** Disclosing encrypted point-in-time recovery (PITR) database snapshot lifetimes transparently in UI and API responses.
- **Where it lives in code:**
  - `backend/src/services/retention/retentionService.js` → `RETENTION_CAVEATS`
  - `frontend/src/views/SettingsView.jsx` → `Retention & backup caveats`
- **Current behaviour:** Explicitly documents that immediate deletion removes live files, rows, and download access, while hosting-provider database backups naturally age out at the end of the provider's backup retention window (`7–30` days).
- **Question to ask the CA:** No tax-rule question; disclose these infrastructure caveats inside the seller's internal data-governance terms.


## 42. Admin-Editable Reminder Calendar (`reminder_calendar`)
- **Rule:** Sourcing GST filing due dates exclusively from the admin-managed `reminder_calendar` table with zero hardcoded statutory dates.
- **Where it lives in code:**
  - `backend/src/routes/convenienceRoutes.js` → `GET /api/reminders`, `POST /api/reminders`, `PATCH /api/reminders/:reminderId`
  - `backend/src/db/inMemoryRlsStore.js`, `backend/src/db/supabaseFoundationStore.js`
- **Current behaviour:** `reminder_calendar` initializes empty; only platform admins can add or update reminders, and every entry appends `'Verify on the GST portal.'` automatically if missing.
- **Question to ask the CA:** Confirm your monthly GSTR-1 / QRMP due dates (`11th` vs `13th` vs portal extensions) before populating `reminder_calendar`.

## 43. Provider-Agnostic Mailer & Unintegrated WhatsApp Placeholder
- **Rule:** Sending aggregate non-PII `"report ready"` emails through a pluggable transport while keeping WhatsApp strictly an unintegrated placeholder interface.
- **Where it lives in code:**
  - `backend/src/services/notifications/mailer.js` → `createMailer`
  - `backend/src/services/notifications/whatsappNotifier.js` → `createWhatsAppPlaceholderAdapter`
  - `backend/src/services/notifications/notificationService.js` → `sendReportReadyNotifications`
- **Current behaviour:** Email notifications report only period and aggregate row counts (no customer names or GSTINs). Enabling `whatsapp_enabled` invokes the placeholder returning `NOT_INTEGRATED` without calling any external API.
- **Question to ask the CA:** Confirm whether CAs want automatic `"report ready"` emails sent only when a run is marked `Reviewed`, or immediately upon initial staff upload.

## 44. Bilingual Hindi + English UI & Reviewed GST Glossary (`react-i18next`)
- **Rule:** Never displaying machine-translated GST legal/tax terms in Hindi without explicit review.
- **Where it lives in code:**
  - `frontend/src/i18n/gstGlossary.json`, `docs/gst-glossary-review.md`
  - `frontend/src/i18n/index.js` → `resolveGlossaryTerm`
- **Current behaviour:** UI navigation, buttons, and notices switch cleanly between English (`en`) and Hindi (`hi`). Every entry in `gstGlossary.json` starts with `reviewed: false` so statutory/accounting terms (`GSTIN`, `GSTR-1`, `Taxable value`, `Place of supply`, `IGST`/`CGST`/`SGST`, `B2B`, `Reconciled`, etc.) render verbatim in English until reviewed and approved with `reviewed: true`.
- **Question to ask the CA:** Review [gst-glossary-review.md](./gst-glossary-review.md) and confirm which Hindi tax phrases should replace English labels vs remain statutory acronyms.


## 45. Stage 10(e) Feature-Flagged Accounting Exports (Tally / Zoho / Busy)
- **Rule:** Generating accounting voucher exports strictly from `gst-engine` reportable results only when `FEATURE_ACCOUNTING_EXPORT=true` (off by default).
- **Where it lives in code:**
  - `docs/export-formats.md`, `backend/src/config/featureFlags.js`
  - `backend/src/services/export/accountingExportService.js` → `exportToTallyXml`, `exportToZohoBooksCsv`, `exportToBusyExcelBuffer`
  - `backend/src/routes/accountingExportRoutes.js`
- **Current behaviour:** Disabled by default (`FEATURE_ACCOUNTING_EXPORT=false`, returning HTTP `403 FEATURE_DISABLED`). When enabled after reviewing [export-formats.md](./export-formats.md), exports reportable approved rows using configurable ledger names, Zoho 2-letter POS codes (`GST_TO_ALPHA_STATE`), and Busy `Sale Type` patterns.
- **Question to ask the CA:** Confirm exact Tally ledger names, Zoho `Tax Name` / 2-letter UT codes (`26`, `38`, `97`), Busy `Sale Type` strings, and whether `B2CS` vouchers should export invoice-by-invoice or summarized before setting `FEATURE_ACCOUNTING_EXPORT=true` in production.
