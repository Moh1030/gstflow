-- 016_pii_column_encryption.sql
-- Column-level AES-256-GCM encryption at rest for buyer PII + keyed HMAC-SHA256 blind-index hashes.

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS buyer_name_enc text,
  ADD COLUMN IF NOT EXISTS buyer_gstin_enc text,
  ADD COLUMN IF NOT EXISTS buyer_gstin_hash char(64),
  ADD COLUMN IF NOT EXISTS buyer_name_hash char(64),
  ADD COLUMN IF NOT EXISTS pii_key_version text;

CREATE INDEX IF NOT EXISTS idx_transactions_buyer_gstin_hash
  ON public.transactions (business_id, buyer_gstin_hash);

CREATE INDEX IF NOT EXISTS idx_transactions_buyer_name_hash
  ON public.transactions (business_id, buyer_name_hash);

-- Update only encrypted PII & blind-index columns without touching immutable source_row_json
CREATE OR REPLACE FUNCTION public.upsert_transactions_pii_columns(
  p_business_id uuid,
  p_items jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_item RECORD;
BEGIN
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    UPDATE public.transactions
    SET
      buyer_gstin = NULL,
      buyer_name_enc = v_item.value ->> 'buyer_name_enc',
      buyer_gstin_enc = v_item.value ->> 'buyer_gstin_enc',
      buyer_gstin_hash = v_item.value ->> 'buyer_gstin_hash',
      buyer_name_hash = v_item.value ->> 'buyer_name_hash',
      pii_key_version = v_item.value ->> 'pii_key_version'
    WHERE business_id = p_business_id
      AND id = (v_item.value ->> 'id')::uuid;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_transactions_pii_columns(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.upsert_transactions_pii_columns(uuid, jsonb) TO authenticated, service_role;
