-- Restore chat tables declared in backend/src/database/schema.ts.
-- Content ownership: Neon production database.
-- Safe to re-run: no existing rows or user records are modified.

CREATE TABLE IF NOT EXISTS public.chat_messages (
  id serial PRIMARY KEY,
  channel_type varchar(50) NOT NULL DEFAULT 'group',
  community_id uuid REFERENCES public.communities(id) ON DELETE CASCADE,
  group_id integer REFERENCES public.groups(id) ON DELETE CASCADE,
  sender_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  receiver_id uuid REFERENCES public.users(id) ON DELETE CASCADE,
  content text NOT NULL,
  media_url text,
  is_encrypted boolean NOT NULL DEFAULT false,
  is_pinned boolean NOT NULL DEFAULT false,
  is_kept boolean NOT NULL DEFAULT false,
  is_announcement boolean NOT NULL DEFAULT false,
  is_deleted boolean NOT NULL DEFAULT false,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_chat_channel
  ON public.chat_messages (channel_type, group_id);
CREATE INDEX IF NOT EXISTS idx_chat_community
  ON public.chat_messages (community_id);
CREATE INDEX IF NOT EXISTS idx_chat_dm
  ON public.chat_messages (sender_id, receiver_id);
CREATE INDEX IF NOT EXISTS idx_chat_created
  ON public.chat_messages (created_at);
CREATE INDEX IF NOT EXISTS idx_chat_expires
  ON public.chat_messages (expires_at);

CREATE TABLE IF NOT EXISTS public.chat_bulk_snapshots (
  id serial PRIMARY KEY,
  community_id uuid REFERENCES public.communities(id) ON DELETE CASCADE,
  group_id integer REFERENCES public.groups(id) ON DELETE CASCADE,
  channel_type varchar(50) NOT NULL,
  archive_year_month varchar(7) NOT NULL,
  archive_date varchar(10) NOT NULL,
  storage_provider varchar(50) NOT NULL DEFAULT 'supabase_secondary',
  storage_path text NOT NULL,
  storage_url text,
  message_count integer NOT NULL DEFAULT 0,
  file_size_bytes integer NOT NULL DEFAULT 0,
  checksum text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_bulk_snapshots_comm
  ON public.chat_bulk_snapshots (community_id);
CREATE INDEX IF NOT EXISTS idx_bulk_snapshots_group
  ON public.chat_bulk_snapshots (group_id);
CREATE INDEX IF NOT EXISTS idx_bulk_snapshots_ym
  ON public.chat_bulk_snapshots (archive_year_month);
