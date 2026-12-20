-- 007_seed_default_rules_and_templates.sql
-- Idempotently seeds initial versioned GST rules and Amazon India MTR mapping template.

INSERT INTO public.rules_versions (
  version_id,
  description,
  valid_from,
  valid_to,
  allowed_rates_bps_json,
  b2cl_threshold_paise,
  tax_comparison_tolerance_paise,
  hsn_rate_table_json
)
VALUES
  (
    'IN_GST_2017_V1',
    'Standard Indian GST baseline rules (GSTR-1 structure)',
    '2017-07-01',
    '2025-09-21',
    '[0, 25, 300, 500, 1200, 1800, 2800]'::jsonb,
    25000000,
    1,
    '[]'::jsonb
  ),
  (
    'IN_GST_2025_V2',
    'Post-Sep 2025 versioned slot (update slabs/thresholds per verified CBIC notification)',
    '2025-09-22',
    NULL,
    '[0, 25, 300, 500, 1200, 1800, 2800, 4000]'::jsonb,
    25000000,
    1,
    '[]'::jsonb
  )
ON CONFLICT (version_id) DO NOTHING;

INSERT INTO public.mapping_templates (
  marketplace,
  template_key,
  version,
  display_name,
  is_system,
  business_id,
  config_json,
  is_active
)
VALUES (
  'AMAZON_IN',
  'AMAZON_IN_MTR',
  1,
  'Amazon India GST Merchant Tax Report (MTR)',
  true,
  NULL,
  '{"reportType":"AMAZON_IN_MTR","version":1}'::jsonb,
  true
)
ON CONFLICT DO NOTHING;
