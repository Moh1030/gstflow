-- 003_uploads_runs_transactions.sql
-- Versioned uploads, processing runs, immutable transactions (integer paise), and edit overlays.

CREATE TABLE IF NOT EXISTS public.uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  gstin_registration_id uuid REFERENCES public.gstin_registrations(id) ON DELETE SET NULL,
  marketplace text NOT NULL,
  period char(7) NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),
  version integer NOT NULL CHECK (version >= 1),
  supersedes_id uuid REFERENCES public.uploads(id) ON DELETE SET NULL,
  is_current boolean NOT NULL DEFAULT true,
  file_name text NOT NULL,
  file_hash char(64) NOT NULL CHECK (file_hash ~ '^[0-9a-f]{64}$'),
  file_size_bytes bigint NOT NULL CHECK (file_size_bytes >= 0),
  storage_path text NOT NULL,
  status text NOT NULL DEFAULT 'uploaded'
    CHECK (status IN ('uploaded', 'column_check_failed', 'processing', 'processed', 'superseded', 'deleted')),
  uploaded_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Block identical file_hash re-upload for the same business + GSTIN + period
CREATE UNIQUE INDEX IF NOT EXISTS uq_uploads_no_duplicate_hash
  ON public.uploads (
    business_id,
    COALESCE(gstin_registration_id, '00000000-0000-0000-0000-000000000000'::uuid),
    period,
    file_hash
  )
  WHERE status <> 'deleted';

-- Enforce one active/current upload version per business + GSTIN + period
CREATE UNIQUE INDEX IF NOT EXISTS uq_uploads_one_current_version
  ON public.uploads (
    business_id,
    COALESCE(gstin_registration_id, '00000000-0000-0000-0000-000000000000'::uuid),
    period
  )
  WHERE is_current = true AND status <> 'deleted';

CREATE UNIQUE INDEX IF NOT EXISTS uq_uploads_version_per_period
  ON public.uploads (
    business_id,
    COALESCE(gstin_registration_id, '00000000-0000-0000-0000-000000000000'::uuid),
    period,
    version
  );

CREATE TABLE IF NOT EXISTS public.processing_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  upload_id uuid NOT NULL REFERENCES public.uploads(id) ON DELETE CASCADE,
  gstin_registration_id uuid REFERENCES public.gstin_registrations(id) ON DELETE SET NULL,
  period char(7) NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),
  run_number integer NOT NULL DEFAULT 1 CHECK (run_number >= 1),
  engine_version text NOT NULL,
  rules_version text NOT NULL REFERENCES public.rules_versions(version_id),
  mapping_template_id uuid REFERENCES public.mapping_templates(id),
  mapping_template_version integer NOT NULL CHECK (mapping_template_version >= 1),
  status text NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  approval_status text NOT NULL DEFAULT 'pending_review'
    CHECK (approval_status IN ('pending_review', 'reviewed', 'reopened')),
  reviewed_by uuid REFERENCES auth.users(id),
  reviewed_at timestamptz,
  counts_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  reportable_taxable_paise bigint NOT NULL DEFAULT 0,
  reportable_igst_paise bigint NOT NULL DEFAULT 0,
  reportable_cgst_paise bigint NOT NULL DEFAULT 0,
  reportable_sgst_paise bigint NOT NULL DEFAULT 0,
  reportable_utgst_paise bigint NOT NULL DEFAULT 0,
  reportable_cess_paise bigint NOT NULL DEFAULT 0,
  reportable_total_tax_paise bigint NOT NULL DEFAULT 0,
  reportable_invoice_total_paise bigint NOT NULL DEFAULT 0,
  is_reconciled boolean NOT NULL DEFAULT false,
  summaries_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (upload_id, run_number)
);

DROP TRIGGER IF EXISTS trg_rules_versions_immutable ON public.rules_versions;
CREATE TRIGGER trg_rules_versions_immutable
  BEFORE UPDATE OR DELETE ON public.rules_versions
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_mutating_used_rules_version();

CREATE TABLE IF NOT EXISTS public.transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES public.processing_runs(id) ON DELETE CASCADE,
  upload_id uuid NOT NULL REFERENCES public.uploads(id) ON DELETE CASCADE,
  gstin_registration_id uuid REFERENCES public.gstin_registrations(id) ON DELETE SET NULL,
  period char(7) NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),
  row_index integer NOT NULL,
  invoice_number text NOT NULL DEFAULT '',
  invoice_date date,
  transaction_type text NOT NULL,
  hsn_code text NOT NULL DEFAULT '',
  sku text,
  buyer_gstin text,
  supplier_state_code char(2),
  ship_from_state_code char(2),
  place_of_supply_code char(2),
  gst_rate_bps integer,
  -- Immutable source row + initial engine output
  source_row_json jsonb NOT NULL,
  computed_result_json jsonb NOT NULL,
  -- Effective values (updated only via edit/revert overlay re-validation)
  effective_taxable_paise bigint NOT NULL DEFAULT 0,
  effective_igst_paise bigint NOT NULL DEFAULT 0,
  effective_cgst_paise bigint NOT NULL DEFAULT 0,
  effective_sgst_paise bigint NOT NULL DEFAULT 0,
  effective_utgst_paise bigint NOT NULL DEFAULT 0,
  effective_cess_paise bigint NOT NULL DEFAULT 0,
  effective_total_tax_paise bigint NOT NULL DEFAULT 0,
  effective_invoice_total_paise bigint NOT NULL DEFAULT 0,
  effective_status text NOT NULL,
  effective_category text NOT NULL,
  is_reportable boolean NOT NULL DEFAULT false,
  is_edited boolean NOT NULL DEFAULT false,
  effective_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Prevent duplicate active/non-error invoice lines per business + GSTIN + period + run
CREATE UNIQUE INDEX IF NOT EXISTS uq_transactions_unique_active_line
  ON public.transactions (
    business_id,
    COALESCE(gstin_registration_id, '00000000-0000-0000-0000-000000000000'::uuid),
    period,
    run_id,
    upper(trim(invoice_number)),
    transaction_type,
    hsn_code,
    COALESCE(upper(trim(sku)), ''),
    effective_taxable_paise
  )
  WHERE invoice_number <> '' AND transaction_type <> 'CANCELLED' AND effective_status <> 'ERROR';

CREATE INDEX IF NOT EXISTS idx_transactions_run_status
  ON public.transactions (run_id, effective_status, effective_category);

-- Enforce immutability of source_row_json and computed_result_json
CREATE OR REPLACE FUNCTION public.prevent_mutating_immutable_tx_source()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.source_row_json IS DISTINCT FROM OLD.source_row_json
     OR NEW.computed_result_json IS DISTINCT FROM OLD.computed_result_json THEN
    RAISE EXCEPTION 'source_row_json and computed_result_json are immutable';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_transactions_immutable_source ON public.transactions;
CREATE TRIGGER trg_transactions_immutable_source
  BEFORE UPDATE ON public.transactions
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_mutating_immutable_tx_source();

CREATE TABLE IF NOT EXISTS public.transaction_edits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES public.processing_runs(id) ON DELETE CASCADE,
  transaction_id uuid NOT NULL REFERENCES public.transactions(id) ON DELETE CASCADE,
  action text NOT NULL CHECK (action IN ('edit', 'revert')),
  field_name text NOT NULL CHECK (
    field_name IN (
      'buyerGstin',
      'placeOfSupplyCode',
      'shipFromStateCode',
      'hsnCode',
      'gstRate',
      'invoiceDate',
      'originalInvoiceNumber',
      'transactionType',
      '*'
    )
  ),
  before_value text,
  after_value text,
  reason text NOT NULL CHECK (length(trim(reason)) >= 3),
  revalidated_result_json jsonb NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  edited_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
