-- Remove the duplicate session index reintroduced by the earlier reference migration.
-- Keep reading_logs_user_session_idx, which is the canonical index in both Drizzle schemas.
DROP INDEX IF EXISTS public.idx_reading_logs_user_session;
