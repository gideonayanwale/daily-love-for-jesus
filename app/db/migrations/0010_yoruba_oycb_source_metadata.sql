-- 0010: record the redistribution terms and source for the locally importable Yoruba OYCB.
-- The edition remains external until a complete 66-book corpus is verified.
BEGIN;

INSERT INTO public.bible_translations (
  code, short_name, full_name, language, language_code, publisher,
  publication_year, license, attribution, source_url, license_url,
  external_url, delivery_mode, is_popular, is_active, sort_order,
  created_at, updated_at
) VALUES (
  'OYCB',
  'BMYO',
  'Bíbélì Mímọ́ ní Èdè Yorùbá Òde-Òní',
  'Yorùbá',
  'yor',
  'Biblica, Inc.',
  2017,
  'CC BY-SA 4.0',
  'Biblica® Open Yoruba Contemporary Bible™; Copyright © 2009, 2017 Biblica, Inc. Original work available for free at www.biblica.com and open.bible. Licensed under Creative Commons Attribution-ShareAlike 4.0 International. USFM formatting and footnote markers are removed for verse display; translation wording is retained.',
  'https://ebible.org/details.php?id=yor',
  'https://creativecommons.org/licenses/by-sa/4.0/',
  'https://www.bible.com/bible/911/GEN.1.BMYO',
  'external',
  true,
  true,
  10,
  now(),
  now()
)
ON CONFLICT (code) DO UPDATE SET
  short_name = EXCLUDED.short_name,
  full_name = EXCLUDED.full_name,
  language = EXCLUDED.language,
  language_code = EXCLUDED.language_code,
  publisher = EXCLUDED.publisher,
  publication_year = EXCLUDED.publication_year,
  license = EXCLUDED.license,
  attribution = EXCLUDED.attribution,
  source_url = EXCLUDED.source_url,
  license_url = EXCLUDED.license_url,
  external_url = EXCLUDED.external_url,
  is_popular = EXCLUDED.is_popular,
  is_active = EXCLUDED.is_active,
  sort_order = EXCLUDED.sort_order,
  updated_at = now();

UPDATE public.bible_translations AS bt
SET delivery_mode = CASE
  WHEN EXISTS (
    SELECT 1
    FROM public.bible_verses AS bv
    WHERE bv.translation = 'OYCB'
    GROUP BY bv.translation
    HAVING count(*) >= 30000 AND count(DISTINCT bv.book_number) = 66
  ) THEN 'local'
  ELSE 'external'
END,
updated_at = now()
WHERE bt.code = 'OYCB';

COMMIT;
