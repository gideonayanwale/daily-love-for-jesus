-- Neon Realtime invalidation clock.
-- The live query exposes only a monotonically increasing version, never application rows.
-- All public-table writes advance the clock once per SQL statement.
BEGIN;

CREATE SCHEMA IF NOT EXISTS app_private;

CREATE TABLE IF NOT EXISTS app_private.realtime_change_clock (
  id text PRIMARY KEY CHECK (id = 'all'),
  version bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO app_private.realtime_change_clock (id, version)
VALUES ('all', 0)
ON CONFLICT (id) DO NOTHING;

REVOKE ALL ON SCHEMA app_private FROM PUBLIC;
REVOKE ALL ON TABLE app_private.realtime_change_clock FROM PUBLIC;

CREATE OR REPLACE FUNCTION app_private.bump_realtime_change_clock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private
AS $$
BEGIN
  UPDATE app_private.realtime_change_clock
  SET version = version + 1,
      updated_at = clock_timestamp()
  WHERE id = 'all';
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION app_private.bump_realtime_change_clock() FROM PUBLIC;

CREATE OR REPLACE FUNCTION app_private.install_realtime_change_triggers()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private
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
    ORDER BY c.relname
  LOOP
    EXECUTE format(
      'DROP TRIGGER IF EXISTS dlfj_realtime_change_clock ON %I.%I',
      target.schema_name,
      target.table_name
    );
    EXECUTE format(
      'CREATE TRIGGER dlfj_realtime_change_clock
       AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON %I.%I
       FOR EACH STATEMENT
       EXECUTE FUNCTION app_private.bump_realtime_change_clock()',
      target.schema_name,
      target.table_name
    );
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION app_private.install_realtime_change_triggers() FROM PUBLIC;

SELECT app_private.install_realtime_change_triggers();

COMMIT;
