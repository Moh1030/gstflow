-- 009_member_invite_accept_rls.sql
-- Allows an invited member (for example ca_readonly invited by email) to accept their own invite.

DROP POLICY IF EXISTS members_accept_own_invite ON public.members;
CREATE POLICY members_accept_own_invite ON public.members
  FOR UPDATE
  USING (
    status = 'invited'
    AND user_id IS NULL
    AND lower(invited_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  )
  WITH CHECK (
    status = 'active'
    AND user_id = auth.uid()
    AND lower(invited_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
