-- Add bilingual devotional support and persist every structured devotional section.
-- Existing rows remain English and retain their existing content.
ALTER TABLE public.devotionals
  ADD COLUMN IF NOT EXISTS language varchar(2) NOT NULL DEFAULT 'en',
  ADD COLUMN IF NOT EXISTS topic varchar(500),
  ADD COLUMN IF NOT EXISTS declaration_of_faith text,
  ADD COLUMN IF NOT EXISTS daily_capsule text,
  ADD COLUMN IF NOT EXISTS brothers_keeper text,
  ADD COLUMN IF NOT EXISTS daily_bible_reading text,
  ADD COLUMN IF NOT EXISTS other_info text,
  ADD COLUMN IF NOT EXISTS media_url text;

ALTER TABLE public.devotionals
  DROP CONSTRAINT IF EXISTS devotionals_language_check;

ALTER TABLE public.devotionals
  ADD CONSTRAINT devotionals_language_check CHECK (language IN ('en', 'yo'));

CREATE INDEX IF NOT EXISTS idx_devotionals_language_date
  ON public.devotionals (language, devotional_date DESC);
