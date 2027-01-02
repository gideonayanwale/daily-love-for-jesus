-- 0008: align devotional language storage on both PostgreSQL targets.
-- Additive and safe to rerun; existing devotional rows default to English.
BEGIN;
ALTER TABLE public.devotionals
  ADD COLUMN IF NOT EXISTS language varchar(2) NOT NULL DEFAULT 'en';
CREATE INDEX IF NOT EXISTS idx_devotionals_language_date
  ON public.devotionals(language, devotional_date DESC);
COMMIT;
