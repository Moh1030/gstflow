# GSTFlow

**GSTFlow** is a deterministic GST data preparation, reconciliation, and Chartered Accountant (CA) review platform built for Indian e-commerce sellers and CAs.

> **Disclaimer:** GSTFlow is a data preparation and reconciliation tool only—**not** a GST return. It does **not** perform automatic GSTN API filing, purchase matching (GSTR-2B), inventory/billing/e-way bill generation, or AI-based tax/HSN decisions, and it does **not** store GST portal passwords or OTPs. Always verify all prepared figures with your CA before filing on the GST portal.

---

## About GSTFlow

E-commerce tax exports (such as Amazon India GST Merchant Tax Reports) often contain cancelled orders, return credit notes across state lines, negative adjustments, tax calculation mismatches, or missing GSTIN/HSN details. GSTFlow processes those CSVs deterministically—without sending any seller data to an LLM—separates **Reportable** rows from **Excluded** rows, reconciles totals across HSN, State, and Tax Rate tables, and generates formula-audited Excel workbooks and CA review packs.

### Key Architectural Principles
- **Single source of tax logic (`gst-engine`):** All tax math, IGST/CGST/SGST/UTGST rules, GSTR-1 categorization (`B2B`, `B2CS`, `B2CS_REFUND`, `B2CL`, `CDNR`, `CDNUR`), GSTIN Mod-36 validation, month comparisons, and anomaly checks live inside [`gst-engine/`](gst-engine/). The frontend never calculates or classifies taxes.
- **No AI/LLM in tax or seller data paths:** Calculations, validation, month-over-month deltas, and anomaly alerts are 100% deterministic.
- **Exact money representation:** Monetary values are stored in PostgreSQL as `bigint` integer paise (`₹1.00 = 100`) and rates as integer basis points (`18% = 1800`), rounded deterministically at boundaries.
- **Auditability & source immutability:** Original CSV snapshots remain untouched (`source_row_json`); inline edits are stored as overlay records with mandatory reasons, and state-changing actions append to an immutable DB-enforced `audit_log`.

---

## Implemented Features

### Phase 1 — Core Preparation Flow
- **CSV Parser & Normalizer (`backend/src/services/parser/`):** Parses Indian currency (`1,00,000.00`, `₹`, `(amount)` negatives) and Indian/ISO dates (converting timestamps to IST before period bucketing), with explicit missing-column errors and zero header auto-guessing.
- **Excel Preparation Workbook (`backend/src/services/export/exportToExcel.js`):** Formula-audited `Summary` reconciliation sheet, `Transactions`, `B2B`, `B2CS`, `B2CL`, `CDNR`, `CDNUR`, `HSN Summary`, `State Summary`, `Tax-Rate Summary`, `Errors & Warnings`, `Excluded`, and `Assumptions` tabs.
- **Ledger Review UI (`frontend/`):** Calm tabular register styled in IBM Plex Sans with tabular lining numerals, virtualized scrolling, reconciliation strip (`total = reportable + excluded`), and slide-over transaction comparison drawer (`In the file` vs `Calculated`).

### Phase 2 — Persistence, Governance & CA Workflow
- **Stage 1 — Multi-Tenant Foundation & Security:** Supabase Auth + Row-Level Security across all 16 tables (`database/migrations/001`–`010`), Mod-36 GSTIN onboarding, role matrix (`owner`, `staff`, `ca_readonly`), private storage signed URLs, rate limiting, Zod validation, and append-only `audit_log`.
- **Stage 2 — Versioning, History & Re-Uploads:** SHA-256 duplicate-file blocking per business/GSTIN/period, superseding upload versions (`v1`, `v2`), version diff comparison (`added`, `removed`, `changed`), and partial unique constraint preventing double-counted active invoice lines.
- **Stage 3 — Inline Edit & Re-Validation:** Owner/staff overlay edits on allowed fields (never computed tax directly), `gst-engine` batch re-validation showing before/after deltas, `"Edited"` markers in UI & Excel, and one-click revert to source.
- **Stage 4 — Owner Approval, Export Metadata & Pinned Rules:** Warning-gated owner sign-off (`Reviewed`), automatic approval re-opening on edits/new versions, pinned `rules_version` (`valid_from` / `valid_to`), deterministic SHA-256 export checksums, and a 9-row provenance manifest on the Excel `Summary` sheet.
- **Stage 5 — Versioned Mapping Templates:** Per-marketplace column mapping templates (`AMAZON_IN_MTR` v1 seeded), guided column mapping + 5-row preview on unknown/missing headers (never auto-guessing), admin-only versioning (`version + 1`), and backward compatibility for older files pinned to older template versions.
- **Stage 6 — Deterministic Month Comparison & Anomaly Checks:** Month-over-month deltas across taxable value, total tax, and credit notes by category, state, and rate with top contributing invoices/SKUs; configurable `WARNING` checks for SKU/HSN rate changes across periods, invoice number sequence gaps, unusually large invoices, and high return rates.
- **Stage 7 — CA Access, Share Links & CA Pack:** Email-invited `ca_readonly` users restricted to viewing Review/History and downloading approved exports; single-run SHA-256 hashed share links with expiry, revocation, access logging, and B2C personal detail masking; `.zip` CA Pack bundling Excel + `summary.json` + `assumptions-checklist.md` + `rules-version.json`.
- **Stage 8 — Data Retention & Deletion:** Configurable `30 / 90 / 180 / 365`-day retention policies with scheduled purge sweeps, `"Delete my data"` requiring typed `DELETE MY DATA` confirmation, unreachable exports/downloads/share links after deletion, minimal non-personal deletion audit record, and transparent backup caveats.
- **Stage 9 — Convenience:** Admin-editable `reminder_calendar` (zero hardcoded due dates; every date marked to verify on the GST portal), provider-agnostic `"report ready"` mailer + unintegrated WhatsApp placeholder, bilingual English/Hindi UI (`react-i18next`) backed by a reviewable glossary (`frontend/src/i18n/gstGlossary.json`, keeping unreviewed tax terms in English), mobile read-only summary, keyboard shortcuts (`/`, `j`/`k`, `Enter`, `Esc`), and saved filters.

### Stage 10 — Gated Differentiators (Off by Default)
- **Stage 10(e) — Tally XML / Zoho Books India CSV / Busy Excel Export:** Implemented behind `FEATURE_ACCOUNTING_EXPORT=false` (off by default) using verified specifications documented in [`docs/export-formats.md`](docs/export-formats.md).
- **Stages 10(a)–10(d):** Feature-flagged off (`FEATURE_SETTLEMENT_RECON`, `FEATURE_FEES_SUMMARY`, `FEATURE_TCS_CHECK`, `FEATURE_MULTI_GSTIN_REPORTS`) and gated pending anonymized Amazon settlement files, CA-approved fee treatments, verified TCS rules, and multi-GSTIN workflow confirmation.

---

## Workspace Structure

```text
gstflow/
├── gst-engine/           # Pure deterministic GST rules, calculation, classification, comparison & anomaly checks
├── backend/              # Express API, CSV parser, Excel/CA Pack/accounting exporters, Supabase & in-memory RLS stores
├── frontend/             # React + Vite ledger UI with EN/HI i18n
├── database/migrations/  # PostgreSQL + Supabase RLS migrations (001 through 010)
├── docs/                 # Architecture, GST rules, CA review checklist (45 items), glossary, accounting export specs
└── package.json          # npm workspaces root
```

---

## Getting Started

### Prerequisites
- Node.js `>= 20.0.0`
- Optional (for live cloud DB persistence): a Supabase project with migrations `database/migrations/001`–`010` applied. Without Supabase env vars configured, the stateless upload/review/export flow and the full offline test suite (`createInMemoryRlsStore`) run locally.

### Installation & Configuration
1. Install workspace dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` if enabling Supabase persistence or optional flags:
   ```bash
   cp .env.example .env
   ```
   Optional environment variables used by backend modules:
   - Core server: `PORT` (default `4000`), `CORS_ORIGIN` (default `http://localhost:5173`), `MAX_UPLOAD_SIZE_MB` (default `10`)
   - Supabase persistence: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_USER_IDS`
   - Anomaly thresholds: `ANOMALY_LARGE_INVOICE_INR`, `ANOMALY_LARGE_INVOICE_MULTIPLIER`, `ANOMALY_INVOICE_GAP_THRESHOLD`, `ANOMALY_HIGH_RETURN_RATE_PCT`, `ANOMALY_HIGH_RETURN_MIN_SALES_INR`, `ANOMALY_MIN_SAMPLE_FOR_MEDIAN`
   - Notifications: `MAIL_PROVIDER`
   - Stage 10 feature flags (all `false` by default): `FEATURE_ACCOUNTING_EXPORT`, `FEATURE_SETTLEMENT_RECON`, `FEATURE_FEES_SUMMARY`, `FEATURE_TCS_CHECK`, `FEATURE_MULTI_GSTIN_REPORTS`

### Running Locally
Start both the Express API (`http://localhost:4000`) and Vite React UI (`http://localhost:5173`):
```bash
npm run dev
```

Build the frontend production bundle (`frontend/dist/`):
```bash
npm run build
```

---

## Running Tests & Demos

Run all workspace test suites (`gst-engine`, `backend`, `frontend`):
```bash
npm test
```

Latest verified test suite results:
- `@gstflow/gst-engine`: **32 passed** across 5 test files
- `@gstflow/backend`: **57 passed, 5 skipped** across 16 test files (`rls.integration.test.js` skips its live PostgreSQL block when `SUPABASE_URL`/keys are not configured)
- `@gstflow/frontend`: **7 passed** across 3 test files

### Running Live RLS Integration Tests Locally (`supabase start`)
To run the live PostgreSQL RLS, `audit_log` immutability, storage prefix, and atomic RPC rollback tests against a real local Supabase stack:
1. Start local Supabase and push all migrations (`001`–`011`):
   ```bash
   npx supabase start
   npx supabase db reset
   ```
2. Copy the printed `API URL`, `anon key`, and `service_role key` into `.env`:
   ```env
   SUPABASE_URL=http://127.0.0.1:54321
   SUPABASE_ANON_KEY=<local-anon-key>
   SUPABASE_SERVICE_ROLE_KEY=<local-service-role-key>
   ```
3. Run the live integration suite:
   ```bash
   npm test
   ```

Runnable stage demos (using anonymized `SAMPLE` fixtures):
```bash
node backend/src/examples/demo-stage1.js
node backend/src/examples/demo-stage2.js
node backend/src/examples/demo-stage3.js
node backend/src/examples/demo-stage4.js
node backend/src/examples/demo-stage5.js
node backend/src/examples/demo-stage6.js
node backend/src/examples/demo-stage7.js
node backend/src/examples/demo-stage8.js
node backend/src/examples/demo-stage9.js
```

---

## Documentation
- [System Architecture](docs/architecture.md)
- [GST Rules & Specification](docs/gst-rules.md)
- [CA Verification Checklist (45 items)](docs/ca-review-checklist.md)
- [Accounting Export Format Specifications (Tally / Zoho / Busy)](docs/export-formats.md)
- [Bilingual GST Glossary Review Sheet](docs/gst-glossary-review.md)
- [Production Deployment & Retention Scheduling](docs/deployment.md)
- [PII Encryption & Migration Guide](docs/pii-encryption-migration.md)
- [OpenAPI 3.0 Specification](docs/openapi.yaml)
- [Database Migrations & RLS Guide](database/README.md)
