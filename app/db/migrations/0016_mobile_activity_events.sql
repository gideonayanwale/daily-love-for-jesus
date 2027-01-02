-- Append-only, authenticated mobile event ingestion.
-- The server supplies user_id from the verified Supabase session; it is never
-- accepted from the mobile payload. client_event_id makes retries idempotent.
BEGIN;
CREATE TABLE IF NOT EXISTS public.mobile_activity_events (
  id serial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  client_event_id varchar(100) NOT NULL,
  event_type varchar(80) NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL,
  device_id varchar(100),
  app_version varchar(40),
  received_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_mobile_activity_user_event UNIQUE (user_id, client_event_id)
);
CREATE INDEX IF NOT EXISTS idx_mobile_activity_user_occurred
  ON public.mobile_activity_events(user_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_mobile_activity_event_type
  ON public.mobile_activity_events(event_type, occurred_at DESC);
COMMIT;
