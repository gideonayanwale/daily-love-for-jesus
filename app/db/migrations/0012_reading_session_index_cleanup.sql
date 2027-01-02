-- Ensure the canonical session index exists before removing its legacy duplicate.
-- Older journal paths create only idx_reading_logs_user_session.
CREATE INDEX IF NOT EXISTS reading_logs_user_session_idx
  ON public.reading_logs (user_id, session_id);

DROP INDEX IF EXISTS public.idx_reading_logs_user_session;
