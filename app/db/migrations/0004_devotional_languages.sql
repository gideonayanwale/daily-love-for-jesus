-- Add language support to the daily devotional archive.
-- Existing records remain English by default; Yoruba records are stored separately.
ALTER TABLE public.devotionals
  ADD COLUMN IF NOT EXISTS language varchar(2) NOT NULL DEFAULT 'en';

ALTER TABLE public.devotionals
  DROP CONSTRAINT IF EXISTS devotionals_language_check;

ALTER TABLE public.devotionals
  ADD CONSTRAINT devotionals_language_check CHECK (language IN ('en', 'yo'));

CREATE INDEX IF NOT EXISTS idx_devotionals_language_date
  ON public.devotionals (language, devotional_date DESC);
