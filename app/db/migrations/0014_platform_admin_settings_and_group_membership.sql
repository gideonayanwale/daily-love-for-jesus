-- The active Super Admin identity is database-backed so authority can be transferred
-- without changing a deployment's environment variables. Access is service-role only.
CREATE TABLE IF NOT EXISTS public.platform_admin_settings (
  id varchar(64) PRIMARY KEY,
  super_admin_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT platform_admin_settings_singleton CHECK (id = 'primary')
);

ALTER TABLE public.platform_admin_settings ENABLE ROW LEVEL SECURITY;

DO $migration$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.platform_admin_settings FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.platform_admin_settings FROM authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT ALL ON TABLE public.platform_admin_settings TO service_role';
  END IF;
END
$migration$;

-- One membership per user/group makes automatic role synchronization idempotent.
CREATE UNIQUE INDEX IF NOT EXISTS group_members_group_id_user_id_key
  ON public.group_members (group_id, user_id);
