-- Store verse counts and stable session identifiers for each reading visit.
-- Additive and safe for existing activity records.
alter table public.reading_logs
  add column if not exists verses_read integer not null default 0;

alter table public.reading_logs
  add column if not exists session_id uuid not null default gen_random_uuid();

create index if not exists idx_reading_logs_user_session
  on public.reading_logs(user_id, session_id);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'reading_logs_verses_read_nonnegative'
      and conrelid = 'public.reading_logs'::regclass
  ) then
    alter table public.reading_logs
      add constraint reading_logs_verses_read_nonnegative check (verses_read >= 0);
  end if;
end $$;
