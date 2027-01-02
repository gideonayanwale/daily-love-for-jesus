-- Service-role-only sequence repair used by the REST content mirror when
-- direct Supabase PostgreSQL connectivity is unavailable.
CREATE OR REPLACE FUNCTION public.sync_public_content_sequence(p_table_name text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_table text;
  v_sequence text;
BEGIN
  IF p_table_name NOT IN ('bible_books', 'bible_verses', 'hymns', 'devotionals') THEN
    RAISE EXCEPTION 'Unsupported public content table for sequence repair'
      USING ERRCODE = '22023';
  END IF;

  v_table := p_table_name;
  v_sequence := pg_get_serial_sequence('public.' || v_table, 'id');
  IF v_sequence IS NULL THEN
    RAISE EXCEPTION 'No id sequence exists for public.%', v_table;
  END IF;

  EXECUTE format(
    'SELECT setval(%L, GREATEST(COALESCE((SELECT MAX(id) FROM public.%I), 1), 1), true)',
    v_sequence,
    v_table
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.sync_public_content_sequence(text) FROM PUBLIC;

DO $permissions$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.sync_public_content_sequence(text) FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.sync_public_content_sequence(text) FROM authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.sync_public_content_sequence(text) TO service_role';
  END IF;
END
$permissions$;
