-- 0014: retain the upsert-required unique hymn-number index and remove its redundant copy.
-- Existing installations may already have applied 0007 before the bootstrap schema was aligned.
BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS uq_hymns_hymn_number
  ON public.hymns (hymn_number);

DROP INDEX IF EXISTS public.idx_hymns_number;

COMMIT;
