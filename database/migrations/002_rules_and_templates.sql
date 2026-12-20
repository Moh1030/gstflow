-- 002_rules_and_templates.sql
-- Versioned GST rule sets and per-marketplace column mapping templates.

CREATE TABLE IF NOT EXISTS public.rules_versions (
  version_id text PRIMARY KEY,
  description text NOT NULL,
  valid_from date NOT NULL,
  valid_to date,
  allowed_rates_bps_json jsonb NOT NULL,
  b2cl_threshold_paise bigint NOT NULL CHECK (b2cl_threshold_paise > 0),
  tax_comparison_tolerance_paise integer NOT NULL DEFAULT 1,
  hsn_rate_table_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.mapping_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  marketplace text NOT NULL,
  template_key text NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  display_name text NOT NULL,
  is_system boolean NOT NULL DEFAULT false,
  business_id uuid REFERENCES public.businesses(id) ON DELETE CASCADE,
  config_json jsonb NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_mapping_templates_key_version
  ON public.mapping_templates (
    template_key,
    version,
    COALESCE(business_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

-- Prevent mutation of rules_versions once any processing run references it
CREATE OR REPLACE FUNCTION public.prevent_mutating_used_rules_version()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.processing_runs WHERE rules_version = OLD.version_id) THEN
    RAISE EXCEPTION 'rules_versions row "%" is referenced by processing_runs and cannot be modified', OLD.version_id;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
