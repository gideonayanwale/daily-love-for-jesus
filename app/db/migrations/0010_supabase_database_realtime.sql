-- Supabase-only migration. Apply to the dailyloveforjesus Supabase project
-- after the core schema and public.users table exist. Do not run on Neon:
-- this migration uses Supabase's realtime schema and Broadcast API.
-- Supabase Realtime invalidation for every public application table.
-- The Broadcast contains no table names, operations, IDs, or row contents.
-- It is a change signal only; clients refetch through authenticated application APIs.
BEGIN;

CREATE SCHEMA IF NOT EXISTS app_private;

REVOKE ALL ON SCHEMA app_private FROM PUBLIC;

CREATE OR REPLACE FUNCTION app_private.broadcast_dlfj_database_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, realtime
AS $$
BEGIN
  PERFORM realtime.send(
    payload => jsonb_build_object('changed', true),
    event => 'database_changed',
    topic => 'app:database',
    private => false
  );
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION app_private.broadcast_dlfj_database_change() FROM PUBLIC;

CREATE OR REPLACE FUNCTION app_private.install_dlfj_database_change_triggers()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, realtime
AS $$
DECLARE
  target record;
BEGIN
  FOR target IN
    SELECT n.nspname AS schema_name, c.relname AS table_name
    FROM pg_class AS c
    INNER JOIN pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND NOT c.relispartition
      AND c.relname <> 'schema_migrations'
    ORDER BY c.relname
  LOOP
    EXECUTE format(
      'DROP TRIGGER IF EXISTS dlfj_database_change_broadcast ON %I.%I',
      target.schema_name,
      target.table_name
    );
    EXECUTE format(
      'CREATE TRIGGER dlfj_database_change_broadcast
       AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON %I.%I
       FOR EACH STATEMENT
       EXECUTE FUNCTION app_private.broadcast_dlfj_database_change()',
      target.schema_name,
      target.table_name
    );
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION app_private.install_dlfj_database_change_triggers() FROM PUBLIC;

DROP POLICY IF EXISTS "dlfj app database invalidations read" ON realtime.messages;
CREATE POLICY "dlfj app database invalidations read"
ON realtime.messages
FOR SELECT
TO anon, authenticated
USING (
  extension = 'broadcast'
  AND realtime.topic() = 'app:database'
);

SELECT app_private.install_dlfj_database_change_triggers();

COMMIT;
