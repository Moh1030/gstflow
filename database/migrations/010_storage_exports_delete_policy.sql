-- 010_storage_exports_delete_policy.sql
-- Allows business owners to delete generated export objects and records during Stage 8 retention/deletion.

DROP POLICY IF EXISTS storage_exports_delete ON storage.objects;
CREATE POLICY storage_exports_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'gstflow-exports'
    AND (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
    AND public.has_business_role(((storage.foldername(name))[1])::uuid, ARRAY['owner'])
  );

DROP POLICY IF EXISTS exports_delete ON public.exports;
CREATE POLICY exports_delete ON public.exports
  FOR DELETE USING (public.has_business_role(business_id, ARRAY['owner']));
