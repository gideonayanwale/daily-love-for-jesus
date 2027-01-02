-- 0009: constrain devotional language values after language-column alignment.
BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'devotionals_language_check'
      AND conrelid = 'public.devotionals'::regclass
  ) THEN
    ALTER TABLE public.devotionals
      ADD CONSTRAINT devotionals_language_check CHECK (language IN ('en', 'yo'));
  END IF;
END
$$;
COMMIT;
