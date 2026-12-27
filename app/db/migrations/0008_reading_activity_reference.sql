-- Add precise, user-private Bible reading references to activity sessions.
-- Existing rows remain valid; historical versions and verse spans stay NULL rather than guessed.
alter table public.reading_logs
  add column if not exists translation varchar(20);

alter table public.reading_logs
  add column if not exists start_verse integer;

alter table public.reading_logs
  add column if not exists end_verse integer;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'reading_logs_verse_range_valid'
      and conrelid = 'public.reading_logs'::regclass
  ) then
    alter table public.reading_logs
      add constraint reading_logs_verse_range_valid
      check (
        (start_verse is null or start_verse > 0)
        and (end_verse is null or end_verse > 0)
        and (start_verse is null or end_verse is null or end_verse >= start_verse)
      );
  end if;
end $$;

create index if not exists idx_reading_logs_user_book_chapter
  on public.reading_logs(user_id, book_number, chapter, completed_at desc);
