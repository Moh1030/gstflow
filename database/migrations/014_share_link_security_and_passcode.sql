-- 014_share_link_security_and_passcode.sql
-- Optional passcode protection (scrypt hash stored only) and narrow SECURITY DEFINER RPC
-- replacing broad service-role reads in resolveShareSnapshot.

ALTER TABLE public.share_links
  ADD COLUMN IF NOT EXISTS passcode_hash text;

CREATE OR REPLACE FUNCTION public.resolve_share_link_snapshot(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_link public.share_links%ROWTYPE;
  v_run public.processing_runs%ROWTYPE;
  v_upload public.uploads%ROWTYPE;
  v_biz public.businesses%ROWTYPE;
  v_gstins jsonb;
  v_txs jsonb;
  v_rules jsonb;
BEGIN
  IF p_token_hash IS NULL OR length(p_token_hash) <> 64 THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_link
  FROM public.share_links
  WHERE token_hash = p_token_hash;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_link.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'SHARE_LINK_REVOKED');
  END IF;

  IF v_link.expires_at <= now() THEN
    RETURN jsonb_build_object('status', 'SHARE_LINK_EXPIRED');
  END IF;

  SELECT * INTO v_run
  FROM public.processing_runs
  WHERE id = v_link.run_id AND business_id = v_link.business_id;

  SELECT * INTO v_biz
  FROM public.businesses
  WHERE id = v_link.business_id;

  IF v_run.id IS NULL OR v_biz.id IS NULL THEN
    RETURN NULL;
  END IF;

  IF v_run.approval_status <> 'reviewed' THEN
    RETURN jsonb_build_object('status', 'APPROVAL_REQUIRED');
  END IF;

  SELECT * INTO v_upload
  FROM public.uploads
  WHERE id = v_run.upload_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', g.id,
    'business_id', g.business_id,
    'gstin', g.gstin,
    'state_code', g.state_code,
    'is_primary', g.is_primary
  )), '[]'::jsonb)
  INTO v_gstins
  FROM public.gstin_registrations g
  WHERE g.business_id = v_link.business_id;

  SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.row_index ASC), '[]'::jsonb)
  INTO v_txs
  FROM public.transactions t
  WHERE t.run_id = v_run.id AND t.business_id = v_link.business_id;

  SELECT to_jsonb(rv) INTO v_rules
  FROM public.rules_versions rv
  WHERE rv.version_id = v_run.rules_version;

  RETURN jsonb_build_object(
    'status', 'OK',
    'hasPasscode', (v_link.passcode_hash IS NOT NULL),
    'passcodeHash', v_link.passcode_hash,
    'link', jsonb_build_object(
      'id', v_link.id,
      'business_id', v_link.business_id,
      'run_id', v_link.run_id,
      'expires_at', v_link.expires_at,
      'revoked_at', v_link.revoked_at,
      'mask_buyer_pii', v_link.mask_buyer_pii,
      'has_passcode', (v_link.passcode_hash IS NOT NULL),
      'last_accessed_at', v_link.last_accessed_at,
      'access_count', v_link.access_count,
      'created_at', v_link.created_at
    ),
    'business', jsonb_build_object(
      'id', v_biz.id,
      'legal_name', v_biz.legal_name,
      'trade_name', v_biz.trade_name
    ),
    'gstins', v_gstins,
    'upload', CASE WHEN v_upload.id IS NOT NULL THEN jsonb_build_object(
      'id', v_upload.id,
      'version', v_upload.version,
      'file_name', v_upload.file_name,
      'period', v_upload.period
    ) ELSE NULL END,
    'run', to_jsonb(v_run),
    'transactions', v_txs,
    'rulesVersionRecord', v_rules
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.record_share_link_access(
  p_token_hash text,
  p_ip_hash text DEFAULT NULL,
  p_user_agent_hash text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_link public.share_links%ROWTYPE;
  v_run public.processing_runs%ROWTYPE;
  v_now timestamptz := now();
  v_next_count integer;
BEGIN
  SELECT * INTO v_link
  FROM public.share_links
  WHERE token_hash = p_token_hash;

  IF NOT FOUND OR v_link.revoked_at IS NOT NULL OR v_link.expires_at <= v_now THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_run
  FROM public.processing_runs
  WHERE id = v_link.run_id AND business_id = v_link.business_id;

  IF v_run.id IS NULL OR v_run.approval_status <> 'reviewed' THEN
    RETURN NULL;
  END IF;

  v_next_count := COALESCE(v_link.access_count, 0) + 1;

  UPDATE public.share_links
  SET access_count = v_next_count,
      last_accessed_at = v_now
  WHERE id = v_link.id;

  INSERT INTO public.audit_log (
    business_id,
    actor_user_id,
    actor_role,
    action,
    entity_type,
    entity_id,
    metadata_json,
    created_at
  )
  VALUES (
    v_link.business_id,
    NULL,
    'share_link',
    'share_link.accessed',
    'share_link',
    v_link.id::text,
    jsonb_build_object(
      'runId', v_run.id,
      'period', v_run.period,
      'accessCount', v_next_count,
      'ipHash', p_ip_hash,
      'userAgentHash', p_user_agent_hash
    ),
    v_now
  );

  RETURN jsonb_build_object(
    'accessCount', v_next_count,
    'lastAccessedAt', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_share_link_snapshot(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_share_link_snapshot(text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.record_share_link_access(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_share_link_access(text, text, text) TO anon, authenticated;
