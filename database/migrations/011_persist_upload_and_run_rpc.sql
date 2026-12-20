-- 011_persist_upload_and_run_rpc.sql
-- Atomic, SECURITY INVOKER PostgreSQL RPC functions for upload/run persistence,
-- pinned-rules reruns, and inline edit/revalidation so partial failures roll back cleanly
-- while strictly honoring RLS and auth.uid().

CREATE OR REPLACE FUNCTION public.persist_upload_and_run_atomic(
  p_business_id uuid,
  p_gstin_registration_id uuid,
  p_marketplace text,
  p_period char(7),
  p_file_name text,
  p_file_hash char(64),
  p_file_size_bytes bigint,
  p_storage_path text,
  p_engine_version text,
  p_rules_version text,
  p_mapping_template_id uuid,
  p_mapping_template_version integer,
  p_counts_json jsonb,
  p_reportable_paise jsonb,
  p_is_reconciled boolean,
  p_summaries_json jsonb,
  p_transactions jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_max_version integer := 0;
  v_prev_current_id uuid := NULL;
  v_upload public.uploads%ROWTYPE;
  v_run public.processing_runs%ROWTYPE;
  v_tx_count integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  -- Lock matching period uploads to prevent concurrent version races
  PERFORM 1
  FROM public.uploads u
  WHERE u.business_id = p_business_id
    AND u.period = p_period
    AND u.status <> 'deleted'
    AND (
      (p_gstin_registration_id IS NULL AND u.gstin_registration_id IS NULL)
      OR u.gstin_registration_id = p_gstin_registration_id
    )
  FOR UPDATE;

  SELECT
    COALESCE(MAX(u.version), 0),
    MAX(CASE WHEN u.is_current THEN u.id::text ELSE NULL END)::uuid
  INTO v_max_version, v_prev_current_id
  FROM public.uploads u
  WHERE u.business_id = p_business_id
    AND u.period = p_period
    AND u.status <> 'deleted'
    AND (
      (p_gstin_registration_id IS NULL AND u.gstin_registration_id IS NULL)
      OR u.gstin_registration_id = p_gstin_registration_id
    );

  IF v_prev_current_id IS NOT NULL THEN
    UPDATE public.uploads
    SET is_current = false,
        status = 'superseded'
    WHERE id = v_prev_current_id
      AND business_id = p_business_id;
  END IF;

  INSERT INTO public.uploads (
    business_id,
    gstin_registration_id,
    marketplace,
    period,
    version,
    supersedes_id,
    is_current,
    file_name,
    file_hash,
    file_size_bytes,
    storage_path,
    status,
    uploaded_by
  )
  VALUES (
    p_business_id,
    p_gstin_registration_id,
    p_marketplace,
    p_period,
    v_max_version + 1,
    v_prev_current_id,
    true,
    p_file_name,
    p_file_hash,
    p_file_size_bytes,
    p_storage_path,
    'processed',
    v_uid
  )
  RETURNING * INTO v_upload;

  INSERT INTO public.processing_runs (
    business_id,
    upload_id,
    gstin_registration_id,
    period,
    run_number,
    engine_version,
    rules_version,
    mapping_template_id,
    mapping_template_version,
    status,
    approval_status,
    counts_json,
    reportable_taxable_paise,
    reportable_igst_paise,
    reportable_cgst_paise,
    reportable_sgst_paise,
    reportable_utgst_paise,
    reportable_cess_paise,
    reportable_total_tax_paise,
    reportable_invoice_total_paise,
    is_reconciled,
    summaries_json,
    started_by
  )
  VALUES (
    p_business_id,
    v_upload.id,
    p_gstin_registration_id,
    p_period,
    1,
    p_engine_version,
    p_rules_version,
    p_mapping_template_id,
    COALESCE(p_mapping_template_version, 1),
    'completed',
    'pending_review',
    p_counts_json,
    COALESCE((p_reportable_paise ->> 'taxable')::bigint, 0),
    COALESCE((p_reportable_paise ->> 'igst')::bigint, 0),
    COALESCE((p_reportable_paise ->> 'cgst')::bigint, 0),
    COALESCE((p_reportable_paise ->> 'sgst')::bigint, 0),
    COALESCE((p_reportable_paise ->> 'utgst')::bigint, 0),
    COALESCE((p_reportable_paise ->> 'cess')::bigint, 0),
    COALESCE((p_reportable_paise ->> 'totalTax')::bigint, 0),
    COALESCE((p_reportable_paise ->> 'invoiceTotal')::bigint, 0),
    p_is_reconciled,
    p_summaries_json,
    v_uid
  )
  RETURNING * INTO v_run;

  INSERT INTO public.transactions (
    business_id,
    run_id,
    upload_id,
    gstin_registration_id,
    period,
    row_index,
    invoice_number,
    invoice_date,
    transaction_type,
    hsn_code,
    sku,
    buyer_gstin,
    supplier_state_code,
    ship_from_state_code,
    place_of_supply_code,
    gst_rate_bps,
    source_row_json,
    computed_result_json,
    effective_taxable_paise,
    effective_igst_paise,
    effective_cgst_paise,
    effective_sgst_paise,
    effective_utgst_paise,
    effective_cess_paise,
    effective_total_tax_paise,
    effective_invoice_total_paise,
    effective_status,
    effective_category,
    is_reportable,
    is_edited,
    effective_json
  )
  SELECT
    p_business_id,
    v_run.id,
    v_upload.id,
    COALESCE(r.gstin_registration_id, p_gstin_registration_id),
    p_period,
    r.row_index,
    COALESCE(r.invoice_number, ''),
    r.invoice_date,
    r.transaction_type,
    COALESCE(r.hsn_code, ''),
    r.sku,
    r.buyer_gstin,
    r.supplier_state_code,
    r.ship_from_state_code,
    r.place_of_supply_code,
    r.gst_rate_bps,
    r.source_row_json,
    r.computed_result_json,
    COALESCE(r.effective_taxable_paise, 0),
    COALESCE(r.effective_igst_paise, 0),
    COALESCE(r.effective_cgst_paise, 0),
    COALESCE(r.effective_sgst_paise, 0),
    COALESCE(r.effective_utgst_paise, 0),
    COALESCE(r.effective_cess_paise, 0),
    COALESCE(r.effective_total_tax_paise, 0),
    COALESCE(r.effective_invoice_total_paise, 0),
    r.effective_status,
    r.effective_category,
    COALESCE(r.is_reportable, false),
    COALESCE(r.is_edited, false),
    r.effective_json
  FROM jsonb_to_recordset(p_transactions) AS r(
    gstin_registration_id uuid,
    row_index integer,
    invoice_number text,
    invoice_date date,
    transaction_type text,
    hsn_code text,
    sku text,
    buyer_gstin text,
    supplier_state_code char(2),
    ship_from_state_code char(2),
    place_of_supply_code char(2),
    gst_rate_bps integer,
    source_row_json jsonb,
    computed_result_json jsonb,
    effective_taxable_paise bigint,
    effective_igst_paise bigint,
    effective_cgst_paise bigint,
    effective_sgst_paise bigint,
    effective_utgst_paise bigint,
    effective_cess_paise bigint,
    effective_total_tax_paise bigint,
    effective_invoice_total_paise bigint,
    effective_status text,
    effective_category text,
    is_reportable boolean,
    is_edited boolean,
    effective_json jsonb
  );

  GET DIAGNOSTICS v_tx_count = ROW_COUNT;

  RETURN jsonb_build_object(
    'upload', to_jsonb(v_upload),
    'run', to_jsonb(v_run),
    'supersededUploadId', v_prev_current_id,
    'transactionCount', v_tx_count
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.create_rerun_snapshot_atomic(
  p_business_id uuid,
  p_upload_id uuid,
  p_gstin_registration_id uuid,
  p_period char(7),
  p_engine_version text,
  p_rules_version text,
  p_mapping_template_id uuid,
  p_mapping_template_version integer,
  p_counts_json jsonb,
  p_reportable_paise jsonb,
  p_is_reconciled boolean,
  p_summaries_json jsonb,
  p_transactions jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_next_run_no integer := 1;
  v_run public.processing_runs%ROWTYPE;
  v_txs jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(MAX(run_number), 0) + 1
  INTO v_next_run_no
  FROM public.processing_runs
  WHERE upload_id = p_upload_id
    AND business_id = p_business_id;

  INSERT INTO public.processing_runs (
    business_id,
    upload_id,
    gstin_registration_id,
    period,
    run_number,
    engine_version,
    rules_version,
    mapping_template_id,
    mapping_template_version,
    status,
    approval_status,
    counts_json,
    reportable_taxable_paise,
    reportable_igst_paise,
    reportable_cgst_paise,
    reportable_sgst_paise,
    reportable_utgst_paise,
    reportable_cess_paise,
    reportable_total_tax_paise,
    reportable_invoice_total_paise,
    is_reconciled,
    summaries_json,
    started_by
  )
  VALUES (
    p_business_id,
    p_upload_id,
    p_gstin_registration_id,
    p_period,
    v_next_run_no,
    p_engine_version,
    p_rules_version,
    p_mapping_template_id,
    COALESCE(p_mapping_template_version, 1),
    'completed',
    'pending_review',
    p_counts_json,
    COALESCE((p_reportable_paise ->> 'taxable')::bigint, 0),
    COALESCE((p_reportable_paise ->> 'igst')::bigint, 0),
    COALESCE((p_reportable_paise ->> 'cgst')::bigint, 0),
    COALESCE((p_reportable_paise ->> 'sgst')::bigint, 0),
    COALESCE((p_reportable_paise ->> 'utgst')::bigint, 0),
    COALESCE((p_reportable_paise ->> 'cess')::bigint, 0),
    COALESCE((p_reportable_paise ->> 'totalTax')::bigint, 0),
    COALESCE((p_reportable_paise ->> 'invoiceTotal')::bigint, 0),
    p_is_reconciled,
    p_summaries_json,
    v_uid
  )
  RETURNING * INTO v_run;

  INSERT INTO public.transactions (
    business_id,
    run_id,
    upload_id,
    gstin_registration_id,
    period,
    row_index,
    invoice_number,
    invoice_date,
    transaction_type,
    hsn_code,
    sku,
    buyer_gstin,
    supplier_state_code,
    ship_from_state_code,
    place_of_supply_code,
    gst_rate_bps,
    source_row_json,
    computed_result_json,
    effective_taxable_paise,
    effective_igst_paise,
    effective_cgst_paise,
    effective_sgst_paise,
    effective_utgst_paise,
    effective_cess_paise,
    effective_total_tax_paise,
    effective_invoice_total_paise,
    effective_status,
    effective_category,
    is_reportable,
    is_edited,
    effective_json
  )
  SELECT
    p_business_id,
    v_run.id,
    p_upload_id,
    COALESCE(r.gstin_registration_id, p_gstin_registration_id),
    p_period,
    r.row_index,
    COALESCE(r.invoice_number, ''),
    r.invoice_date,
    r.transaction_type,
    COALESCE(r.hsn_code, ''),
    r.sku,
    r.buyer_gstin,
    r.supplier_state_code,
    r.ship_from_state_code,
    r.place_of_supply_code,
    r.gst_rate_bps,
    r.source_row_json,
    r.computed_result_json,
    COALESCE(r.effective_taxable_paise, 0),
    COALESCE(r.effective_igst_paise, 0),
    COALESCE(r.effective_cgst_paise, 0),
    COALESCE(r.effective_sgst_paise, 0),
    COALESCE(r.effective_utgst_paise, 0),
    COALESCE(r.effective_cess_paise, 0),
    COALESCE(r.effective_total_tax_paise, 0),
    COALESCE(r.effective_invoice_total_paise, 0),
    r.effective_status,
    r.effective_category,
    COALESCE(r.is_reportable, false),
    COALESCE(r.is_edited, false),
    r.effective_json
  FROM jsonb_to_recordset(p_transactions) AS r(
    gstin_registration_id uuid,
    row_index integer,
    invoice_number text,
    invoice_date date,
    transaction_type text,
    hsn_code text,
    sku text,
    buyer_gstin text,
    supplier_state_code char(2),
    ship_from_state_code char(2),
    place_of_supply_code char(2),
    gst_rate_bps integer,
    source_row_json jsonb,
    computed_result_json jsonb,
    effective_taxable_paise bigint,
    effective_igst_paise bigint,
    effective_cgst_paise bigint,
    effective_sgst_paise bigint,
    effective_utgst_paise bigint,
    effective_cess_paise bigint,
    effective_total_tax_paise bigint,
    effective_invoice_total_paise bigint,
    effective_status text,
    effective_category text,
    is_reportable boolean,
    is_edited boolean,
    effective_json jsonb
  );

  SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.row_index), '[]'::jsonb)
  INTO v_txs
  FROM public.transactions t
  WHERE t.run_id = v_run.id;

  RETURN jsonb_build_object(
    'run', to_jsonb(v_run),
    'transactions', v_txs
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.save_transaction_edit_and_revalidation_atomic(
  p_business_id uuid,
  p_run_id uuid,
  p_transaction_id uuid,
  p_action text,
  p_field_name text,
  p_before_value text,
  p_after_value text,
  p_reason text,
  p_revalidated_result_json jsonb,
  p_updated_transactions jsonb,
  p_run_summary_patch jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_edit public.transaction_edits%ROWTYPE;
  v_run public.processing_runs%ROWTYPE;
  v_curr_approval text;
  v_next_approval text;
  v_txs jsonb := '[]'::jsonb;
  v_item record;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  IF p_action = 'revert' THEN
    UPDATE public.transaction_edits
    SET is_active = false
    WHERE business_id = p_business_id
      AND transaction_id = p_transaction_id
      AND is_active = true;
  END IF;

  INSERT INTO public.transaction_edits (
    business_id,
    run_id,
    transaction_id,
    action,
    field_name,
    before_value,
    after_value,
    reason,
    revalidated_result_json,
    is_active,
    edited_by
  )
  VALUES (
    p_business_id,
    p_run_id,
    p_transaction_id,
    p_action,
    p_field_name,
    p_before_value,
    p_after_value,
    p_reason,
    p_revalidated_result_json,
    p_action = 'edit',
    v_uid
  )
  RETURNING * INTO v_edit;

  FOR v_item IN
    SELECT * FROM jsonb_array_elements(p_updated_transactions)
  LOOP
    UPDATE public.transactions
    SET
      invoice_date = NULLIF(v_item.value -> 'effectiveRow' ->> 'invoice_date', '')::date,
      transaction_type = v_item.value -> 'effectiveRow' ->> 'transaction_type',
      hsn_code = COALESCE(v_item.value -> 'effectiveRow' ->> 'hsn_code', ''),
      buyer_gstin = v_item.value -> 'effectiveRow' ->> 'buyer_gstin',
      ship_from_state_code = v_item.value -> 'effectiveRow' ->> 'ship_from_state_code',
      place_of_supply_code = v_item.value -> 'effectiveRow' ->> 'place_of_supply_code',
      gst_rate_bps = (v_item.value -> 'effectiveRow' ->> 'gst_rate_bps')::integer,
      effective_taxable_paise = (v_item.value -> 'effectiveRow' ->> 'effective_taxable_paise')::bigint,
      effective_igst_paise = (v_item.value -> 'effectiveRow' ->> 'effective_igst_paise')::bigint,
      effective_cgst_paise = (v_item.value -> 'effectiveRow' ->> 'effective_cgst_paise')::bigint,
      effective_sgst_paise = (v_item.value -> 'effectiveRow' ->> 'effective_sgst_paise')::bigint,
      effective_utgst_paise = (v_item.value -> 'effectiveRow' ->> 'effective_utgst_paise')::bigint,
      effective_cess_paise = (v_item.value -> 'effectiveRow' ->> 'effective_cess_paise')::bigint,
      effective_total_tax_paise = (v_item.value -> 'effectiveRow' ->> 'effective_total_tax_paise')::bigint,
      effective_invoice_total_paise = (v_item.value -> 'effectiveRow' ->> 'effective_invoice_total_paise')::bigint,
      effective_status = v_item.value -> 'effectiveRow' ->> 'effective_status',
      effective_category = v_item.value -> 'effectiveRow' ->> 'effective_category',
      is_reportable = (v_item.value -> 'effectiveRow' ->> 'is_reportable')::boolean,
      is_edited = (v_item.value ->> 'isEdited')::boolean,
      effective_json = (v_item.value -> 'effectiveRow' -> 'effective_json')
        || jsonb_build_object(
             'id', v_item.value ->> 'id',
             'isEdited', (v_item.value ->> 'isEdited')::boolean
           )
    WHERE business_id = p_business_id
      AND id = (v_item.value ->> 'id')::uuid;
  END LOOP;

  SELECT approval_status INTO v_curr_approval
  FROM public.processing_runs
  WHERE id = p_run_id AND business_id = p_business_id;

  v_next_approval := CASE
    WHEN v_curr_approval = 'reviewed' THEN 'reopened'
    ELSE COALESCE(v_curr_approval, 'pending_review')
  END;

  UPDATE public.processing_runs
  SET
    approval_status = v_next_approval,
    counts_json = p_run_summary_patch -> 'countsJson',
    reportable_taxable_paise = (p_run_summary_patch -> 'reportablePaise' ->> 'taxable')::bigint,
    reportable_igst_paise = (p_run_summary_patch -> 'reportablePaise' ->> 'igst')::bigint,
    reportable_cgst_paise = (p_run_summary_patch -> 'reportablePaise' ->> 'cgst')::bigint,
    reportable_sgst_paise = (p_run_summary_patch -> 'reportablePaise' ->> 'sgst')::bigint,
    reportable_utgst_paise = (p_run_summary_patch -> 'reportablePaise' ->> 'utgst')::bigint,
    reportable_cess_paise = (p_run_summary_patch -> 'reportablePaise' ->> 'cess')::bigint,
    reportable_total_tax_paise = (p_run_summary_patch -> 'reportablePaise' ->> 'totalTax')::bigint,
    reportable_invoice_total_paise = (p_run_summary_patch -> 'reportablePaise' ->> 'invoiceTotal')::bigint,
    is_reconciled = (p_run_summary_patch ->> 'isReconciled')::boolean,
    summaries_json = p_run_summary_patch -> 'summariesJson'
  WHERE business_id = p_business_id
    AND id = p_run_id
  RETURNING * INTO v_run;

  SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.row_index), '[]'::jsonb)
  INTO v_txs
  FROM public.transactions t
  WHERE t.run_id = p_run_id AND t.business_id = p_business_id;

  RETURN jsonb_build_object(
    'edit', to_jsonb(v_edit),
    'run', to_jsonb(v_run),
    'transactions', v_txs
  );
END;
$$;

REVOKE ALL ON FUNCTION public.persist_upload_and_run_atomic(
  uuid, uuid, text, char, text, char, bigint, text, text, text, uuid, integer, jsonb, jsonb, boolean, jsonb, jsonb
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.persist_upload_and_run_atomic(
  uuid, uuid, text, char, text, char, bigint, text, text, text, uuid, integer, jsonb, jsonb, boolean, jsonb, jsonb
) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_rerun_snapshot_atomic(
  uuid, uuid, uuid, char, text, text, uuid, integer, jsonb, jsonb, boolean, jsonb, jsonb
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_rerun_snapshot_atomic(
  uuid, uuid, uuid, char, text, text, uuid, integer, jsonb, jsonb, boolean, jsonb, jsonb
) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.save_transaction_edit_and_revalidation_atomic(
  uuid, uuid, uuid, text, text, text, text, text, jsonb, jsonb, jsonb
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_transaction_edit_and_revalidation_atomic(
  uuid, uuid, uuid, text, text, text, text, text, jsonb, jsonb, jsonb
) TO authenticated, service_role;
