-- Multi-version Bible support. Existing verse rows remain the KJV by default.
ALTER TABLE public.bible_verses
  ADD COLUMN IF NOT EXISTS translation varchar(20) NOT NULL DEFAULT 'KJV';

CREATE UNIQUE INDEX IF NOT EXISTS uq_bible_verses_translation_ref
  ON public.bible_verses (translation, book_number, chapter, verse);

CREATE TABLE IF NOT EXISTS public.bible_translations (
  code varchar(20) PRIMARY KEY,
  short_name varchar(20) NOT NULL,
  full_name varchar(255) NOT NULL,
  language varchar(100) NOT NULL,
  language_code varchar(10) NOT NULL,
  publisher varchar(255),
  publication_year integer,
  license varchar(255),
  attribution text,
  source_url text,
  license_url text,
  external_url text,
  delivery_mode varchar(20) NOT NULL DEFAULT 'local',
  is_popular boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bible_translations_delivery_mode_check
    CHECK (delivery_mode IN ('local', 'external', 'provider'))
);

CREATE INDEX IF NOT EXISTS idx_bible_translations_language
  ON public.bible_translations (language_code);
CREATE INDEX IF NOT EXISTS idx_bible_translations_active_order
  ON public.bible_translations (is_active, sort_order);
