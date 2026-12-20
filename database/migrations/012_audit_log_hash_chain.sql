-- 012_audit_log_hash_chain.sql
-- Tamper-evident hash chain on append-only audit_log + verification RPC.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE public.audit_log
  ADD COLUMN IF NOT EXISTS prev_hash text,
  ADD COLUMN IF NOT EXISTS row_hash char(64);

CREATE OR REPLACE FUNCTION public.compute_audit_log_row_hash(
  p_prev_hash text,
  p_id bigint,
  p_business_id uuid,
  p_actor_user_id uuid,
  p_actor_role text,
  p_action text,
  p_entity_type text,
  p_entity_id text,
  p_metadata_json jsonb,
  p_created_at timestamptz
)
RETURNS char(64)
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT encode(
    digest(
      COALESCE(p_prev_hash, repeat('0', 64)) || '|' ||
      jsonb_build_object(
        'action', COALESCE(p_action, ''),
        'actor_role', COALESCE(p_actor_role, ''),
        'actor_user_id', COALESCE(p_actor_user_id::text, ''),
        'business_id', COALESCE(p_business_id::text, ''),
        'created_at', to_char(p_created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'entity_id', COALESCE(p_entity_id, ''),
        'entity_type', COALESCE(p_entity_type, ''),
        'id', p_id,
        'metadata_json', COALESCE(p_metadata_json, '{}'::jsonb)
      )::text,
      'sha256'
    ),
    'hex'
  )::char(64);
$$;

CREATE OR REPLACE FUNCTION public.compute_audit_log_chain_trigger()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_lock_key text;
  v_prev_hash text;
BEGIN
  v_lock_key := 'audit_chain:' || COALESCE(NEW.business_id::text, 'global');
  PERFORM pg_advisory_xact_lock(hashtext(v_lock_key));

  SELECT a.row_hash
  INTO v_prev_hash
  FROM public.audit_log a
  WHERE a.business_id IS NOT DISTINCT FROM NEW.business_id
    AND a.id <> NEW.id
  ORDER BY a.id DESC
  LIMIT 1;

  NEW.prev_hash := COALESCE(v_prev_hash, repeat('0', 64));
  NEW.created_at := COALESCE(NEW.created_at, now());
  NEW.row_hash := public.compute_audit_log_row_hash(
    NEW.prev_hash,
    NEW.id,
    NEW.business_id,
    NEW.actor_user_id,
    NEW.actor_role,
    NEW.action,
    NEW.entity_type,
    NEW.entity_id,
    NEW.metadata_json,
    NEW.created_at
  );

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_log_hash_chain ON public.audit_log;
CREATE TRIGGER trg_audit_log_hash_chain
  BEFORE INSERT ON public.audit_log
  FOR EACH ROW
  EXECUTE FUNCTION public.compute_audit_log_chain_trigger();

-- Safely backfill any legacy rows created prior to migration 012 inside this migration transaction
DO $$
DECLARE
  r RECORD;
  v_prev text;
  v_hash char(64);
  v_biz text;
  v_prev_by_biz jsonb := '{}'::jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM public.audit_log WHERE row_hash IS NULL LIMIT 1) THEN
    ALTER TABLE public.audit_log DISABLE TRIGGER trg_audit_log_append_only;

    FOR r IN
      SELECT * FROM public.audit_log ORDER BY id ASC
    LOOP
      v_biz := COALESCE(r.business_id::text, 'global');
      v_prev := COALESCE(v_prev_by_biz ->> v_biz, repeat('0', 64));
      v_hash := public.compute_audit_log_row_hash(
        v_prev,
        r.id,
        r.business_id,
        r.actor_user_id,
        r.actor_role,
        r.action,
        r.entity_type,
        r.entity_id,
        r.metadata_json,
        r.created_at
      );

      UPDATE public.audit_log
      SET prev_hash = v_prev,
          row_hash = v_hash
      WHERE id = r.id;

      v_prev_by_biz := jsonb_set(v_prev_by_biz, ARRAY[v_biz], to_jsonb(v_hash::text));
    END LOOP;

    ALTER TABLE public.audit_log ENABLE TRIGGER trg_audit_log_append_only;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_audit_log_chain(p_business_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  r RECORD;
  v_expected_prev text := repeat('0', 64);
  v_expected_hash char(64);
  v_count integer := 0;
BEGIN
  IF p_business_id IS NULL THEN
    RAISE EXCEPTION 'business_id is required';
  END IF;

  FOR r IN
    SELECT *
    FROM public.audit_log
    WHERE business_id = p_business_id
    ORDER BY id ASC
  LOOP
    v_count := v_count + 1;

    IF r.prev_hash IS DISTINCT FROM v_expected_prev THEN
      RETURN jsonb_build_object(
        'valid', false,
        'checkedCount', v_count,
        'brokenId', r.id,
        'reason', 'PREV_HASH_MISMATCH',
        'tipHash', v_expected_prev
      );
    END IF;

    v_expected_hash := public.compute_audit_log_row_hash(
      r.prev_hash,
      r.id,
      r.business_id,
      r.actor_user_id,
      r.actor_role,
      r.action,
      r.entity_type,
      r.entity_id,
      r.metadata_json,
      r.created_at
    );

    IF r.row_hash IS DISTINCT FROM v_expected_hash THEN
      RETURN jsonb_build_object(
        'valid', false,
        'checkedCount', v_count,
        'brokenId', r.id,
        'reason', 'ROW_HASH_MISMATCH',
        'tipHash', v_expected_prev
      );
    END IF;

    v_expected_prev := r.row_hash;
  END LOOP;

  RETURN jsonb_build_object(
    'valid', true,
    'checkedCount', v_count,
    'brokenId', null,
    'reason', null,
    'tipHash', CASE WHEN v_count > 0 THEN v_expected_prev ELSE null END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_audit_log_chain(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_audit_log_chain(uuid) TO authenticated, service_role;
