# Yoruba Bible editions and redistribution

The Bible reader stores editions separately by translation code. It must never combine verses from different editions or present a provider link as locally stored text.

## Locally importable edition

| Code | Edition | Storage | Terms |
|---|---|---|---|
| `OYCB` | Biblica® Open Yoruba Contemporary Bible™ (2017) | Local verse rows after a complete import is verified | CC BY-SA 4.0 |

Source archive: https://ebible.org/Scriptures/yor_usfm.zip  
Edition details: https://ebible.org/details.php?id=yor  
Licence: https://creativecommons.org/licenses/by-sa/4.0/

Required attribution:

> Biblica® Open Yoruba Contemporary Bible™; Copyright © 2009, 2017 Biblica, Inc. Original work available for free at www.biblica.com and open.bible. Licensed under Creative Commons Attribution-ShareAlike 4.0 International.

The import removes USFM control markers and footnote markers for verse display while preserving the translation wording. The edition must remain under CC BY-SA 4.0 when redistributed. The Biblica trademark must not be used to imply endorsement. If the text is substantively edited, the derivative must clearly say that Biblica does not necessarily endorse the changes and must remove the Biblica trademark from the altered edition.

The seeder verifies 66 canonical books and at least 30,000 verse rows before changing `delivery_mode` to `local`. Until that verification succeeds, the catalogue keeps OYCB as `external` and directs readers to the publisher/provider page.

## Catalogue-only editions

These entries may appear in the version selector as external/provider editions. Do not download or store their verse text until the rightsholder's redistribution terms are confirmed.

| Code | Edition | Current handling |
|---|---|---|
| `DABIBLE_YO` | DaBible Yoruba Bible | Provider link; third-party reuse terms not verified |
| `YBCV` | Bible Society of Nigeria Crowther edition with section headings | External; redistribution permission required |
| `YCE` | Bible Society of Nigeria 2010 Yoruba Bible | External; publisher terms must be confirmed |
| `YORBS` | Yoruba 1960 edition | External; publisher terms not verified |
| `YOR1969` | United Bible Societies corrected 1969 edition | External; publisher terms not verified |
| `YOR1980` | Yoruba Reference Bible (KAYBAL, 1980) | External; online reading only |
| `YORBSN` | Bible Society of Nigeria 2004 edition | Reserved; no local redistribution without permission |

## Public-domain candidate

`YOROLD` represents the historical Crowther-line Yoruba Bible completed in 1884 and represented by a 1900 printing. The catalogue identifies it as public domain. It remains external until a reliable, complete, verse-aligned digital transcription is validated; a scan or OCR dump must not be imported without book/chapter/verse quality checks.

## Import and verification rules

1. Keep each translation code distinct in `bible_verses.translation`.
2. Never mark an edition `local` until its complete corpus is present and verified.
3. Use insert/upsert operations keyed by translation, book, chapter and verse; never truncate the Bible tables.
4. Preserve the canonical 66 `bible_books` rows and all user, reading, community, notification and private-study records.
5. Keep source URL, licence URL, copyright notice and attribution in `bible_translations`.
