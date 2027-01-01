-- 0013_reading_activity_details (renumbered after existing production migration history)
-- Existing rows remain intact; historical records keep NULL where the client
-- did not capture these details.
alter table public.reading_logs
  add column if not exists translation_code varchar(20),
  add column if not exists start_verse integer,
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

create index if not exists idx_reading_logs_user_content_date
  on public.reading_logs(user_id, content_type, completed_at desc);
