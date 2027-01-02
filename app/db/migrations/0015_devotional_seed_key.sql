-- Ensure every Neon database migrated through Drizzle supports deterministic
-- devotional seed upserts; the legacy production parity migration is not in
-- the Neon journal.
ALTER TABLE public.devotionals
  ADD COLUMN IF NOT EXISTS seed_key varchar(100);

CREATE UNIQUE INDEX IF NOT EXISTS uq_devotionals_seed_key
  ON public.devotionals (seed_key);
