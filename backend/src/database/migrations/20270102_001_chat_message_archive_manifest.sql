-- Durable per-message archive index for Cloudinary cold storage.
-- Additive only: no chat messages, users, or existing archive records are changed.
CREATE TABLE IF NOT EXISTS public.chat_message_archives (
  id serial PRIMARY KEY,
  message_id integer NOT NULL,
  channel_type varchar(50) NOT NULL,
  channel_id varchar(100) NOT NULL,
  storage_provider varchar(30) NOT NULL DEFAULT 'cloudinary',
  storage_public_id text,
  storage_url text,
  checksum varchar(64),
  file_size_bytes bigint NOT NULL DEFAULT 0,
  status varchar(20) NOT NULL DEFAULT 'pending',
  attempt_count integer NOT NULL DEFAULT 0,
  last_error text,
  archived_at timestamptz,
  next_retry_at timestamptz,
  metadata jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chat_message_archives_status_check
    CHECK (status IN ('pending', 'uploaded', 'failed'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_chat_message_archives_message
  ON public.chat_message_archives (message_id);
CREATE INDEX IF NOT EXISTS idx_chat_message_archives_status_retry
  ON public.chat_message_archives (status, next_retry_at);
CREATE INDEX IF NOT EXISTS idx_chat_message_archives_channel
  ON public.chat_message_archives (channel_type, channel_id);
