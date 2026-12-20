-- 006_rls_and_storage_policies.sql
-- Enables and forces RLS on every table and configures private storage buckets with path-scoped policies.

-- Enable & force RLS on all 16 application tables
ALTER TABLE public.businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.businesses FORCE ROW LEVEL SECURITY;

ALTER TABLE public.gstin_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gstin_registrations FORCE ROW LEVEL SECURITY;

ALTER TABLE public.members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.members FORCE ROW LEVEL SECURITY;

ALTER TABLE public.rules_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rules_versions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.mapping_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mapping_templates FORCE ROW LEVEL SECURITY;

ALTER TABLE public.uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uploads FORCE ROW LEVEL SECURITY;

ALTER TABLE public.processing_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.processing_runs FORCE ROW LEVEL SECURITY;

ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transactions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.transaction_edits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transaction_edits FORCE ROW LEVEL SECURITY;

ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log FORCE ROW LEVEL SECURITY;

ALTER TABLE public.exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exports FORCE ROW LEVEL SECURITY;

ALTER TABLE public.share_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.share_links FORCE ROW LEVEL SECURITY;

ALTER TABLE public.retention_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.retention_settings FORCE ROW LEVEL SECURITY;

ALTER TABLE public.reminder_calendar ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reminder_calendar FORCE ROW LEVEL SECURITY;

ALTER TABLE public.notification_prefs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_prefs FORCE ROW LEVEL SECURITY;

ALTER TABLE public.saved_filters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_filters FORCE ROW LEVEL SECURITY;

-- businesses
DROP POLICY IF EXISTS businesses_select ON public.businesses;
CREATE POLICY businesses_select ON public.businesses
  FOR SELECT USING (public.is_business_member(id) OR created_by = auth.uid());

DROP POLICY IF EXISTS businesses_insert ON public.businesses;
CREATE POLICY businesses_insert ON public.businesses
  FOR INSERT WITH CHECK (auth.uid() IS NOT NULL AND created_by = auth.uid());

DROP POLICY IF EXISTS businesses_update ON public.businesses;
CREATE POLICY businesses_update ON public.businesses
  FOR UPDATE USING (public.has_business_role(id, ARRAY['owner']))
  WITH CHECK (public.has_business_role(id, ARRAY['owner']));

DROP POLICY IF EXISTS businesses_delete ON public.businesses;
CREATE POLICY businesses_delete ON public.businesses
  FOR DELETE USING (public.has_business_role(id, ARRAY['owner']));

-- gstin_registrations
DROP POLICY IF EXISTS gstins_select ON public.gstin_registrations;
CREATE POLICY gstins_select ON public.gstin_registrations
  FOR SELECT USING (public.is_business_member(business_id));

DROP POLICY IF EXISTS gstins_write ON public.gstin_registrations;
CREATE POLICY gstins_write ON public.gstin_registrations
  FOR ALL USING (public.has_business_role(business_id, ARRAY['owner']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner']));

-- members
DROP POLICY IF EXISTS members_select ON public.members;
CREATE POLICY members_select ON public.members
  FOR SELECT USING (
    public.is_business_member(business_id)
    OR lower(invited_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

DROP POLICY IF EXISTS members_insert_owner ON public.members;
CREATE POLICY members_insert_owner ON public.members
  FOR INSERT WITH CHECK (
    public.has_business_role(business_id, ARRAY['owner'])
    OR (
      -- Allow business creator to add themselves as initial owner during onboarding
      user_id = auth.uid()
      AND role = 'owner'
      AND EXISTS (
        SELECT 1 FROM public.businesses b
        WHERE b.id = business_id AND b.created_by = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS members_update_owner ON public.members;
CREATE POLICY members_update_owner ON public.members
  FOR UPDATE USING (public.has_business_role(business_id, ARRAY['owner']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner']));

DROP POLICY IF EXISTS members_delete_owner ON public.members;
CREATE POLICY members_delete_owner ON public.members
  FOR DELETE USING (public.has_business_role(business_id, ARRAY['owner']));

-- rules_versions & reminder_calendar (authenticated read; admin/service-role write)
DROP POLICY IF EXISTS rules_versions_select ON public.rules_versions;
CREATE POLICY rules_versions_select ON public.rules_versions
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS reminder_calendar_select ON public.reminder_calendar;
CREATE POLICY reminder_calendar_select ON public.reminder_calendar
  FOR SELECT TO authenticated USING (true);

-- mapping_templates
DROP POLICY IF EXISTS mapping_templates_select ON public.mapping_templates;
CREATE POLICY mapping_templates_select ON public.mapping_templates
  FOR SELECT TO authenticated USING (
    is_system = true OR (business_id IS NOT NULL AND public.is_business_member(business_id))
  );

DROP POLICY IF EXISTS mapping_templates_owner_write ON public.mapping_templates;
CREATE POLICY mapping_templates_owner_write ON public.mapping_templates
  FOR ALL USING (is_system = false AND business_id IS NOT NULL AND public.has_business_role(business_id, ARRAY['owner']))
  WITH CHECK (is_system = false AND business_id IS NOT NULL AND public.has_business_role(business_id, ARRAY['owner']));

-- uploads
DROP POLICY IF EXISTS uploads_select ON public.uploads;
CREATE POLICY uploads_select ON public.uploads
  FOR SELECT USING (public.is_business_member(business_id));

DROP POLICY IF EXISTS uploads_write ON public.uploads;
CREATE POLICY uploads_write ON public.uploads
  FOR INSERT WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'staff']));

DROP POLICY IF EXISTS uploads_update ON public.uploads;
CREATE POLICY uploads_update ON public.uploads
  FOR UPDATE USING (public.has_business_role(business_id, ARRAY['owner', 'staff']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'staff']));

DROP POLICY IF EXISTS uploads_delete ON public.uploads;
CREATE POLICY uploads_delete ON public.uploads
  FOR DELETE USING (public.has_business_role(business_id, ARRAY['owner']));

-- processing_runs
DROP POLICY IF EXISTS runs_select ON public.processing_runs;
CREATE POLICY runs_select ON public.processing_runs
  FOR SELECT USING (public.is_business_member(business_id));

DROP POLICY IF EXISTS runs_insert ON public.processing_runs;
CREATE POLICY runs_insert ON public.processing_runs
  FOR INSERT WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'staff']));

DROP POLICY IF EXISTS runs_update ON public.processing_runs;
CREATE POLICY runs_update ON public.processing_runs
  FOR UPDATE USING (public.has_business_role(business_id, ARRAY['owner', 'staff']))
  WITH CHECK (
    public.has_business_role(business_id, ARRAY['owner'])
    OR (
      public.has_business_role(business_id, ARRAY['staff'])
      AND approval_status <> 'reviewed'
    )
  );

DROP POLICY IF EXISTS runs_delete ON public.processing_runs;
CREATE POLICY runs_delete ON public.processing_runs
  FOR DELETE USING (public.has_business_role(business_id, ARRAY['owner']));

-- transactions & transaction_edits
DROP POLICY IF EXISTS transactions_select ON public.transactions;
CREATE POLICY transactions_select ON public.transactions
  FOR SELECT USING (public.is_business_member(business_id));

DROP POLICY IF EXISTS transactions_write ON public.transactions;
CREATE POLICY transactions_write ON public.transactions
  FOR INSERT WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'staff']));

DROP POLICY IF EXISTS transactions_update ON public.transactions;
CREATE POLICY transactions_update ON public.transactions
  FOR UPDATE USING (public.has_business_role(business_id, ARRAY['owner', 'staff']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'staff']));

DROP POLICY IF EXISTS transactions_delete ON public.transactions;
CREATE POLICY transactions_delete ON public.transactions
  FOR DELETE USING (public.has_business_role(business_id, ARRAY['owner']));

DROP POLICY IF EXISTS tx_edits_select ON public.transaction_edits;
CREATE POLICY tx_edits_select ON public.transaction_edits
  FOR SELECT USING (public.is_business_member(business_id));

DROP POLICY IF EXISTS tx_edits_insert ON public.transaction_edits;
CREATE POLICY tx_edits_insert ON public.transaction_edits
  FOR INSERT WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'staff']));

-- audit_log (read by members; insert by members; NO update/delete policies)
DROP POLICY IF EXISTS audit_log_select ON public.audit_log;
CREATE POLICY audit_log_select ON public.audit_log
  FOR SELECT USING (business_id IS NOT NULL AND public.is_business_member(business_id));

DROP POLICY IF EXISTS audit_log_insert ON public.audit_log;
CREATE POLICY audit_log_insert ON public.audit_log
  FOR INSERT WITH CHECK (
    auth.uid() IS NOT NULL
    AND actor_user_id = auth.uid()
    AND (
      (business_id IS NOT NULL AND public.is_business_member(business_id))
      OR (
        business_id IS NOT NULL
        AND action = 'business.created'
        AND EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = business_id AND b.created_by = auth.uid())
      )
    )
  );

-- exports (ca_readonly can read ONLY approved runs' exports)
DROP POLICY IF EXISTS exports_select ON public.exports;
CREATE POLICY exports_select ON public.exports
  FOR SELECT USING (
    public.has_business_role(business_id, ARRAY['owner', 'staff'])
    OR (
      public.has_business_role(business_id, ARRAY['ca_readonly'])
      AND EXISTS (
        SELECT 1 FROM public.processing_runs r
        WHERE r.id = run_id AND r.approval_status = 'reviewed'
      )
    )
  );

DROP POLICY IF EXISTS exports_insert ON public.exports;
CREATE POLICY exports_insert ON public.exports
  FOR INSERT WITH CHECK (public.has_business_role(business_id, ARRAY['owner', 'staff']));

-- share_links (owner only)
DROP POLICY IF EXISTS share_links_owner ON public.share_links;
CREATE POLICY share_links_owner ON public.share_links
  FOR ALL USING (public.has_business_role(business_id, ARRAY['owner']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner']));

-- retention_settings
DROP POLICY IF EXISTS retention_select ON public.retention_settings;
CREATE POLICY retention_select ON public.retention_settings
  FOR SELECT USING (public.is_business_member(business_id));

DROP POLICY IF EXISTS retention_owner_write ON public.retention_settings;
CREATE POLICY retention_owner_write ON public.retention_settings
  FOR ALL USING (public.has_business_role(business_id, ARRAY['owner']))
  WITH CHECK (public.has_business_role(business_id, ARRAY['owner']));

-- notification_prefs & saved_filters (user-scoped inside active membership)
DROP POLICY IF EXISTS notif_prefs_user ON public.notification_prefs;
CREATE POLICY notif_prefs_user ON public.notification_prefs
  FOR ALL USING (user_id = auth.uid() AND public.is_business_member(business_id))
  WITH CHECK (user_id = auth.uid() AND public.is_business_member(business_id));

DROP POLICY IF EXISTS saved_filters_user ON public.saved_filters;
CREATE POLICY saved_filters_user ON public.saved_filters
  FOR ALL USING (user_id = auth.uid() AND public.is_business_member(business_id))
  WITH CHECK (user_id = auth.uid() AND public.is_business_member(business_id));

-- Private Storage buckets (never public; signed URLs only)
INSERT INTO storage.buckets (id, name, public)
VALUES
  ('gstflow-uploads', 'gstflow-uploads', false),
  ('gstflow-exports', 'gstflow-exports', false)
ON CONFLICT (id) DO UPDATE SET public = false;

DROP POLICY IF EXISTS storage_uploads_read ON storage.objects;
CREATE POLICY storage_uploads_read ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'gstflow-uploads'
    AND (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
    AND public.is_business_member(((storage.foldername(name))[1])::uuid)
  );

DROP POLICY IF EXISTS storage_uploads_write ON storage.objects;
CREATE POLICY storage_uploads_write ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'gstflow-uploads'
    AND (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
    AND public.has_business_role(((storage.foldername(name))[1])::uuid, ARRAY['owner', 'staff'])
  );

DROP POLICY IF EXISTS storage_uploads_delete ON storage.objects;
CREATE POLICY storage_uploads_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'gstflow-uploads'
    AND (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
    AND public.has_business_role(((storage.foldername(name))[1])::uuid, ARRAY['owner'])
  );

DROP POLICY IF EXISTS storage_exports_read ON storage.objects;
CREATE POLICY storage_exports_read ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'gstflow-exports'
    AND (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
    AND public.is_business_member(((storage.foldername(name))[1])::uuid)
  );

DROP POLICY IF EXISTS storage_exports_write ON storage.objects;
CREATE POLICY storage_exports_write ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'gstflow-exports'
    AND (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
    AND public.has_business_role(((storage.foldername(name))[1])::uuid, ARRAY['owner', 'staff'])
  );
