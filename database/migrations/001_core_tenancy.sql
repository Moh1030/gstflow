-- 001_core_tenancy.sql
-- Core multi-tenant tables: businesses, gstin_registrations, members, and RLS helper functions.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.businesses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_name text NOT NULL CHECK (length(trim(legal_name)) >= 2),
  trade_name text,
  primary_state_code char(2) CHECK (primary_state_code IS NULL OR primary_state_code ~ '^[0-9]{2}$'),
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.gstin_registrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  gstin char(15) NOT NULL CHECK (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  state_code char(2) NOT NULL CHECK (state_code = substring(gstin FROM 1 FOR 2)),
  registration_type text NOT NULL DEFAULT 'REGULAR'
    CHECK (registration_type IN ('REGULAR', 'COMPOSITION', 'ISD', 'TCS')),
  label text,
  is_primary boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, gstin)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_gstin_primary_per_business
  ON public.gstin_registrations (business_id)
  WHERE is_primary = true AND is_active = true;

CREATE TABLE IF NOT EXISTS public.members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  invited_email text NOT NULL CHECK (position('@' IN invited_email) > 1),
  role text NOT NULL CHECK (role IN ('owner', 'staff', 'ca_readonly')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'revoked')),
  invited_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  UNIQUE (business_id, invited_email)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_members_business_user
  ON public.members (business_id, user_id)
  WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_members_user_active
  ON public.members (user_id, business_id)
  WHERE status = 'active';

-- Protect against removing or demoting the last active owner of a business
CREATE OR REPLACE FUNCTION public.prevent_removing_last_owner()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  remaining_owners integer;
BEGIN
  IF (TG_OP = 'DELETE' AND OLD.role = 'owner' AND OLD.status = 'active')
     OR (TG_OP = 'UPDATE' AND OLD.role = 'owner' AND OLD.status = 'active'
         AND (NEW.role <> 'owner' OR NEW.status <> 'active')) THEN
    SELECT count(*) INTO remaining_owners
    FROM public.members
    WHERE business_id = OLD.business_id
      AND id <> OLD.id
      AND role = 'owner'
      AND status = 'active';

    IF remaining_owners = 0 THEN
      RAISE EXCEPTION 'Cannot remove or demote the last active owner of a business';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_members_keep_last_owner ON public.members;
CREATE TRIGGER trg_members_keep_last_owner
  BEFORE UPDATE OR DELETE ON public.members
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_removing_last_owner();

-- RLS helper functions (SECURITY DEFINER with fixed search_path)
CREATE OR REPLACE FUNCTION public.is_business_member(p_business_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.members m
    WHERE m.business_id = p_business_id
      AND m.user_id = auth.uid()
      AND m.status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.has_business_role(p_business_id uuid, p_roles text[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.members m
    WHERE m.business_id = p_business_id
      AND m.user_id = auth.uid()
      AND m.status = 'active'
      AND m.role = ANY(p_roles)
  );
$$;
