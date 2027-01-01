-- Supabase-owned account and notification updates publish metadata-only invalidations.
-- No profile fields, notification bodies, reading history, or message content is broadcast.
BEGIN;

CREATE SCHEMA IF NOT EXISTS app_private;

CREATE OR REPLACE FUNCTION app_private.broadcast_dlfj_database_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, realtime
AS $$
DECLARE
  subject_id uuid;
  event_payload jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF TG_TABLE_NAME = 'users' THEN
      subject_id := OLD.id;
    ELSE
      subject_id := OLD.user_id;
    END IF;
  ELSE
    IF TG_TABLE_NAME = 'users' THEN
      subject_id := NEW.id;
    ELSE
      subject_id := NEW.user_id;
    END IF;
  END IF;

  event_payload := jsonb_build_object(
    'table', TG_TABLE_NAME,
    'operation', TG_OP
  );

  IF subject_id IS NOT NULL THEN
    PERFORM realtime.send(
      payload => event_payload,
      event => 'database_changed',
      topic => 'user-database:' || subject_id::text,
      private => true
    );
  END IF;

  IF TG_TABLE_NAME = 'users' THEN
    PERFORM realtime.send(
      payload => event_payload,
      event => 'database_changed',
      topic => 'admin:database',
      private => true
    );
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION app_private.broadcast_dlfj_database_change() FROM PUBLIC;

DROP TRIGGER IF EXISTS dlfj_realtime_database_change ON public.users;
CREATE TRIGGER dlfj_realtime_database_change
AFTER INSERT OR UPDATE OR DELETE ON public.users
FOR EACH ROW EXECUTE FUNCTION app_private.broadcast_dlfj_database_change();

DROP TRIGGER IF EXISTS dlfj_realtime_database_change ON public.notifications;
CREATE TRIGGER dlfj_realtime_database_change
AFTER INSERT OR UPDATE OR DELETE ON public.notifications
FOR EACH ROW EXECUTE FUNCTION app_private.broadcast_dlfj_database_change();

DROP POLICY IF EXISTS "dlfj users receive own database invalidations" ON realtime.messages;
CREATE POLICY "dlfj users receive own database invalidations"
ON realtime.messages
FOR SELECT TO authenticated
USING (
  extension = 'broadcast'
  AND topic = 'user-database:' || (SELECT auth.uid())::text
);

DROP POLICY IF EXISTS "dlfj admins receive account invalidations" ON realtime.messages;
CREATE POLICY "dlfj admins receive account invalidations"
ON realtime.messages
FOR SELECT TO authenticated
USING (
  extension = 'broadcast'
  AND topic = 'admin:database'
  AND EXISTS (
    SELECT 1
    FROM public.users AS account
    WHERE account.id = (SELECT auth.uid())
      AND account.role IN ('admin', 'elevated_admin', 'superadmin')
  )
);

COMMIT;
