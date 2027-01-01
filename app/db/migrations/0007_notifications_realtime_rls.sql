-- Supabase Realtime authorization for ministry-wide dashboard announcements.
-- Apply this SQL to the Supabase project used by the web and mobile clients.
-- Disable "Allow public access to channels" in Supabase Dashboard > Realtime > Settings.
-- Clients can subscribe but cannot publish; the NestJS server publishes with its service-role key.

BEGIN;

DROP POLICY IF EXISTS "dlfj_authenticated_notification_broadcast_read" ON realtime.messages;
CREATE POLICY "dlfj_authenticated_notification_broadcast_read"
ON realtime.messages
FOR SELECT
TO authenticated
USING (
  extension = 'broadcast'
  AND realtime.topic() = 'notifications:all'
  AND EXISTS (
    SELECT 1 FROM public.users AS app_user
    WHERE app_user.id = (SELECT auth.uid())
  )
);

COMMIT;
