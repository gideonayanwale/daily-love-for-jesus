-- Stable client-generated IDs make retried mobile chat posts at-most-once.
BEGIN;
ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS client_message_id varchar(100);
CREATE UNIQUE INDEX IF NOT EXISTS uq_chat_sender_client_message
  ON public.chat_messages(sender_id, client_message_id);
COMMIT;
