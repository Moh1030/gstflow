-- 013_immutability_and_period_locks.sql
-- Unconditional DB immutability on rules_versions and transaction source/computed columns,
-- summary lock on reviewed runs, and owner-controlled period_locks.

-- 1) Unconditional immutability for rules_versions (UPDATE and DELETE blocked even if unreferenced)
CREATE OR REPLACE FUNCTION public.prevent_mutating_rules_versions_always()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'rules_versions are strictly immutable; % is forbidden', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS trg_rules_versions_immutable ON public.rules_versions;
CREATE TRIGGER trg_rules_versions_immutable
  BEFORE UPDATE OR DELETE ON public.rules_versions
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_mutating_rules_versions_always();

-- 2) Unconditional immutability for transactions.source_row_json and transactions.computed_result_json
CREATE OR REPLACE FUNCTION public.prevent_mutating_transaction_source()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.source_row_json IS DISTINCT FROM OLD.source_row_json
     OR NEW.computed_result_json IS DISTINCT FROM OLD.computed_result_json THEN
    RAISE EXCEPTION 'transactions.source_row_json and computed_result_json are immutable';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_transactions_source_immutable ON public.transactions;
CREATE TRIGGER trg_transactions_source_immutable
  BEFORE UPDATE ON public.transactions
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_mutating_transaction_source();

-- 3) Block changes to summary fields on processing_runs while approval_status = 'reviewed'
--    unless transitioning explicitly through the reopen flow (approval_status -> 'reopened').
CREATE OR REPLACE FUNCTION public.lock_reviewed_run_summaries()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.approval_status = 'reviewed' AND NEW.approval_status <> 'reopened' THEN
    IF NEW.counts_json IS DISTINCT FROM OLD.counts_json
       OR NEW.reportable_taxable_paise IS DISTINCT FROM OLD.reportable_taxable_paise
       OR NEW.reportable_igst_paise IS DISTINCT FROM OLD.reportable_igst_paise
       OR NEW.reportable_cgst_paise IS DISTINCT FROM OLD.reportable_cgst_paise
       OR NEW.reportable_sgst_paise IS DISTINCT FROM OLD.reportable_sgst_paise
       OR NEW.reportable_utgst_paise IS DISTINCT FROM OLD.reportable_utgst_paise
       OR NEW.reportable_cess_paise IS DISTINCT FROM OLD.reportable_cess_paise
       OR NEW.reportable_total_tax_paise IS DISTINCT FROM OLD.reportable_total_tax_paise
       OR NEW.reportable_invoice_total_paise IS DISTINCT FROM OLD.reportable_invoice_total_paise
       OR NEW.is_reconciled IS DISTINCT FROM OLD.is_reconciled
       OR NEW.summaries_json IS DISTINCT FROM OLD.summaries_json
       OR NEW.rules_version IS DISTINCT FROM OLD.rules_version
       OR NEW.engine_version IS DISTINCT FROM OLD.engine_version THEN
      RAISE EXCEPTION 'Reviewed processing run summaries are locked until reopened';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_processing_runs_reviewed_lock ON public.processing_runs;
CREATE TRIGGER trg_processing_runs_reviewed_lock
  BEFORE UPDATE ON public.processing_runs
  FOR EACH ROW
  EXECUTE FUNCTION public.lock_reviewed_run_summaries();

-- 4) Period locks table (owner closes period; closed periods block uploads & edits until audited reopen)
CREATE TABLE IF NOT EXISTS public.period_locks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  period char(7) NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),
  status text NOT NULL DEFAULT 'closed' CHECK (status IN ('closed', 'reopened')),
  closed_by uuid REFERENCES auth.users(id),
  closed_at timestamptz,
  reopened_by uuid REFERENCES auth.users(id),
  reopened_at timestamptz,
  reason text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, period)
);

ALTER TABLE public.period_locks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.period_locks FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS period_locks_select ON public.period_locks;
CREATE POLICY period_locks_select ON public.period_locks
  FOR SELECT USING (public.is_business_member(business_id));

DROP POLICY IF EXISTS period_locks_owner_write ON public.period_locks;
CREATE POLICY period_locks_owner_write ON public.period_locks
  FOR ALL USING (public.has_business_role(business_id, ARRAY['owner']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner']));

-- DB-level enforcement on uploads and transaction_edits for closed periods
CREATE OR REPLACE FUNCTION public.enforce_period_not_closed_on_upload()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.period_locks pl
    WHERE pl.business_id = NEW.business_id
      AND pl.period = NEW.period
      AND pl.status = 'closed'
  ) THEN
    RAISE EXCEPTION 'Period % is closed for this business; reopen period before uploading', NEW.period
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_uploads_block_closed_period ON public.uploads;
CREATE TRIGGER trg_uploads_block_closed_period
  BEFORE INSERT ON public.uploads
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_period_not_closed_on_upload();

CREATE OR REPLACE FUNCTION public.enforce_period_not_closed_on_edit()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_period char(7);
BEGIN
  SELECT r.period INTO v_period
  FROM public.processing_runs r
  WHERE r.id = NEW.run_id AND r.business_id = NEW.business_id;

  IF v_period IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.period_locks pl
    WHERE pl.business_id = NEW.business_id
      AND pl.period = v_period
      AND pl.status = 'closed'
  ) THEN
    RAISE EXCEPTION 'Period % is closed for this business; reopen period before editing', v_period
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_transaction_edits_block_closed_period ON public.transaction_edits;
CREATE TRIGGER trg_transaction_edits_block_closed_period
  BEFORE INSERT ON public.transaction_edits
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_period_not_closed_on_edit();
