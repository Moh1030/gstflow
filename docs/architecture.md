# GSTFlow Architecture

## Workspace Modules
- `gst-engine/` — Standalone, pure-JavaScript GST core (zero UI, Express, or database dependencies).
  - `rules/` — Versioned tax rules (`taxRulesConfig.js`) and GST state/UT master (`stateCodes.js`).
  - `classification/` — Deterministic supply type and GSTR-1 category classifier (`classifyTransaction.js`).
  - `calculation/` — Precision-safe tax calculator (`calculateTax.js`).
  - `validation/` — GSTIN Mod-36 validator (`gstinValidator.js`) and transaction/batch validator (`validateTransaction.js`).
  - `__tests__/` — Vitest unit tests using clearly labelled SAMPLE data.
- `backend/` — *(Upcoming in Steps 4–6)* Express REST API, PapaParse CSV mapper, ExcelJS exporter.
- `frontend/` — *(Upcoming in Step 7)* React + Vite + Tailwind UI.
- `database/` — *(Upcoming in Phase 2)* Supabase PostgreSQL migrations with RLS.
