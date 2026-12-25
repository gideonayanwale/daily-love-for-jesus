-- 0011: reconcile reading activity columns already present in the live databases.
-- Safe on both targets; no reading history is deleted or rewritten.
BEGIN;
ALTER TABLE public.reading_logs
  ADD COLUMN IF NOT EXISTS verses_read integer DEFAULT 0,
  ADD COLUMN IF NOT EXISTS session_id uuid DEFAULT gen_random_uuid();

UPDATE public.reading_logs SET verses_read = 0 WHERE verses_read IS NULL;
UPDATE public.reading_logs SET session_id = gen_random_uuid() WHERE session_id IS NULL;

ALTER TABLE public.reading_logs
  ALTER COLUMN verses_read SET DEFAULT 0,
  ALTER COLUMN verses_read SET NOT NULL,
  ALTER COLUMN session_id SET DEFAULT gen_random_uuid(),
  ALTER COLUMN session_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS reading_logs_user_session_idx
  ON public.reading_logs(user_id, session_id);
COMMIT;
