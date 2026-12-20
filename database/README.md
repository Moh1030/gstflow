# GSTFlow Database Migrations (Supabase PostgreSQL)

## Applying Migrations
Run migrations in numerical order against your Supabase project (`supabase db push` or SQL Editor):

1. `001_core_tenancy.sql`
2. `002_rules_and_templates.sql`
3. `003_uploads_runs_transactions.sql`
4. `004_audit_exports_sharing.sql`
5. `005_retention_and_preferences.sql`
6. `006_rls_and_storage_policies.sql`

## Security Guarantees
- **RLS enabled & forced** on all 16 tables.
- **`audit_log` is append-only:** `REVOKE UPDATE, DELETE, TRUNCATE` plus `BEFORE UPDATE OR DELETE` trigger blocking modifications.
- **Private storage buckets:** `gstflow-uploads` and `gstflow-exports` have `public = false`, scoped by `{business_id}/...` folder prefix and accessed via short-lived signed URLs only.
- **Money representation:** All amounts use `bigint` integer paise (`₹1.00 = 100`) and rates use `integer` basis points (`18% = 1800`).
