-- Supabase-side operational index for encrypted Cloudinary chat archives.
-- No message bodies or user identifiers are stored in this monitoring table.
CREATE TABLE IF NOT EXISTS public.chat_message_archive_monitor (
  message_id bigint PRIMARY KEY,
  channel_type text NOT NULL,
  channel_id text NOT NULL,
  storage_provider text NOT NULL DEFAULT 'cloudinary',
  storage_public_id text,
  storage_url text,
  checksum varchar(64),
  file_size_bytes bigint NOT NULL DEFAULT 0 CHECK (file_size_bytes >= 0),
  status text NOT NULL CHECK (status IN ('pending', 'uploaded', 'failed')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error text,
  archived_at timestamptz,
  next_retry_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_chat_message_archive_monitor_status
  ON public.chat_message_archive_monitor (status, next_retry_at);
CREATE INDEX IF NOT EXISTS idx_chat_message_archive_monitor_channel
  ON public.chat_message_archive_monitor (channel_type, channel_id);

ALTER TABLE public.chat_message_archive_monitor ENABLE ROW LEVEL SECURITY;
-- Deliberately no anon/authenticated policies: only the backend service role writes
-- this operational index. Super Admin visibility is exposed through backend APIs.
