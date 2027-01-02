-- Add precise, user-private Bible reading references to activity sessions.
-- Existing rows remain valid; historical versions and verse spans stay NULL rather than guessed.
alter table public.reading_logs
  add column if not exists translation varchar(20);

alter table public.reading_logs
  add column if not exists start_verse integer;

alter table public.reading_logs
  add column if not exists end_verse integer;

create index if not exists idx_reading_logs_user_book_chapter
  on public.reading_logs(user_id, book_number, chapter, completed_at desc);

-- The session index is created by 0007 and normalized by the later dedupe migration.
