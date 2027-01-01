-- 0011_reading_logs_rls.sql
-- Enforce user-scoped reading activity through a dedicated NOBYPASSRLS role.
-- The normal application owner connection is deliberately not used for these queries.

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'dlfj_reading_logs') THEN
    RAISE EXCEPTION 'Provision the dlfj_reading_logs NOBYPASSRLS login role before applying this migration';
  END IF;
END
$role$;

ALTER ROLE dlfj_reading_logs NOINHERIT;
GRANT USAGE ON SCHEMA public TO dlfj_reading_logs;
GRANT USAGE ON SCHEMA app_private TO dlfj_reading_logs;

-- Revoke bootstrap grants on present and future public tables.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM dlfj_reading_logs;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM dlfj_reading_logs;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  REVOKE ALL ON TABLES FROM dlfj_reading_logs;

GRANT SELECT, INSERT ON TABLE public.reading_logs TO dlfj_reading_logs;
GRANT USAGE, SELECT ON SEQUENCE public.reading_logs_id_seq TO dlfj_reading_logs;
GRANT SELECT ON TABLE public.bible_books, public.bible_translations TO dlfj_reading_logs;

CREATE OR REPLACE FUNCTION app_private.current_reading_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $function$
  SELECT NULLIF(current_setting('app.user_id', true), '')::uuid
$function$;

CREATE OR REPLACE FUNCTION app_private.has_active_group_membership(target_group_id integer, target_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.group_members AS gm
    WHERE gm.group_id = target_group_id
      AND gm.user_id = target_user_id
      AND gm.status = 'active'
  )
$function$;

CREATE OR REPLACE FUNCTION app_private.can_read_group_reading_logs(target_group_id integer, target_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.group_members AS gm
    WHERE gm.group_id = target_group_id
      AND gm.user_id = target_user_id
      AND gm.status = 'active'
      AND gm.role IN ('teacher', 'assistant_teacher')
  )
$function$;

REVOKE ALL ON FUNCTION app_private.current_reading_user_id() FROM PUBLIC, dlfj_reading_logs;
REVOKE ALL ON FUNCTION app_private.has_active_group_membership(integer, uuid) FROM PUBLIC, dlfj_reading_logs;
REVOKE ALL ON FUNCTION app_private.can_read_group_reading_logs(integer, uuid) FROM PUBLIC, dlfj_reading_logs;
GRANT EXECUTE ON FUNCTION app_private.current_reading_user_id() TO dlfj_reading_logs;
GRANT EXECUTE ON FUNCTION app_private.has_active_group_membership(integer, uuid) TO dlfj_reading_logs;
GRANT EXECUTE ON FUNCTION app_private.can_read_group_reading_logs(integer, uuid) TO dlfj_reading_logs;

ALTER TABLE public.reading_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reading_logs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS dlfj_reading_logs_owner_select ON public.reading_logs;
DROP POLICY IF EXISTS dlfj_reading_logs_teacher_select ON public.reading_logs;
DROP POLICY IF EXISTS dlfj_reading_logs_owner_insert ON public.reading_logs;

CREATE POLICY dlfj_reading_logs_owner_select
  ON public.reading_logs
  FOR SELECT
  TO dlfj_reading_logs
  USING (user_id = app_private.current_reading_user_id());

CREATE POLICY dlfj_reading_logs_teacher_select
  ON public.reading_logs
  FOR SELECT
  TO dlfj_reading_logs
  USING (
    group_id IS NOT NULL
    AND app_private.can_read_group_reading_logs(group_id, app_private.current_reading_user_id())
  );

CREATE POLICY dlfj_reading_logs_owner_insert
  ON public.reading_logs
  FOR INSERT
  TO dlfj_reading_logs
  WITH CHECK (
    user_id = app_private.current_reading_user_id()
    AND (
      group_id IS NULL
      OR app_private.has_active_group_membership(group_id, app_private.current_reading_user_id())
    )
  );
