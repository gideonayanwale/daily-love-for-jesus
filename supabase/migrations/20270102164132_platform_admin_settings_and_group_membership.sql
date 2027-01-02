-- Reconstructed source for the already-applied platform authority bootstrap.
-- Production verification: public.platform_admin_settings is a singleton row,
-- and group_members has the (group_id, user_id) unique conflict target.
-- The version is already present in Supabase migration history; this file restores
-- source control and must not be treated as a new production migration.

CREATE TABLE IF NOT EXISTS public.platform_admin_settings (
  id varchar PRIMARY KEY,
  super_admin_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT platform_admin_settings_singleton CHECK (id = 'primary')
);

ALTER TABLE public.platform_admin_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.platform_admin_settings FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.platform_admin_settings TO service_role;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.group_members
    GROUP BY group_id, user_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot enforce unique group membership: duplicate (group_id, user_id) rows exist.';
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS group_members_group_id_user_id_key
  ON public.group_members (group_id, user_id);

-- Bootstrap only when no authority pointer exists. Never replace a successor.
INSERT INTO public.platform_admin_settings (id, super_admin_user_id)
SELECT 'primary', u.id
FROM public.users u
JOIN auth.users au ON au.id = u.id
WHERE lower(au.email) = lower('ayanwalegideon@gmail.com')
  AND NOT EXISTS (
    SELECT 1 FROM public.platform_admin_settings WHERE id = 'primary'
  )
ORDER BY u.created_at
LIMIT 1;
