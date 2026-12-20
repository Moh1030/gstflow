-- 015_sessions_and_mfa_policies.sql
-- Track active authenticated sessions per user, support global sign-out revocation,
-- and enable RLS on session security metadata tables.

CREATE TABLE IF NOT EXISTS public.user_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  session_key_hash char(64) NOT NULL,
  aal text NOT NULL DEFAULT 'aal1',
  ip_hash char(64),
  user_agent_hash char(64),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE (user_id, session_key_hash)
);

ALTER TABLE public.user_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_sessions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_sessions_self ON public.user_sessions;
CREATE POLICY user_sessions_self ON public.user_sessions
  FOR ALL USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

CREATE TABLE IF NOT EXISTS public.user_session_revocations (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  revoked_before timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.user_session_revocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_session_revocations FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_session_revocations_self ON public.user_session_revocations;
CREATE POLICY user_session_revocations_self ON public.user_session_revocations
  FOR ALL USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());
