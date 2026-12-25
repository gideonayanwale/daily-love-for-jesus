-- 0012: baseline the existing Drizzle-managed schema on both database targets.
-- The 0000–0005 journal migrations are already represented in the live schema.
-- Record the exact hash/time of the latest journal entry so migrate does not replay them.
BEGIN;
CREATE SCHEMA IF NOT EXISTS drizzle;
CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
  id serial PRIMARY KEY,
  hash text NOT NULL,
  created_at bigint
);

INSERT INTO drizzle.__drizzle_migrations (hash, created_at)
SELECT
  '0adfc41caa5b849bf7a9c26c430aa66ffa66aac95ebd530c11d880456efee063',
  1797275000000
WHERE NOT EXISTS (
  SELECT 1
  FROM drizzle.__drizzle_migrations
  WHERE created_at >= 1797275000000
);
COMMIT;
