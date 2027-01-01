-- 0013: normalize the reading-session index name across migration histories.
-- 0007 and 0011 used different names for the same (user_id, session_id) index.
-- Keep the name already used by 0011 and both Drizzle schemas.
BEGIN;

CREATE INDEX IF NOT EXISTS reading_logs_user_session_idx
  ON public.reading_logs (user_id, session_id);

DROP INDEX IF EXISTS public.idx_reading_logs_user_session;

COMMIT;
