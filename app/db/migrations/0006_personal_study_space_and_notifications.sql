-- Personal Study Space and private notification access.
-- Safe additive migration: preserves existing user, reading, and notification data.

create table if not exists public.personal_study_plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  title varchar(180) not null,
  description text,
  start_date date,
  target_date date,
  status varchar(20) not null default 'active'
    check (status in ('active', 'paused', 'completed', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.personal_study_notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  title varchar(180) not null default 'Untitled note',
  content text not null default '',
  scripture_reference varchar(255),
  tags text[] not null default '{}',
  is_pinned boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.personal_study_jottings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  content text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_personal_study_plans_owner_updated
  on public.personal_study_plans(user_id, updated_at desc);
create index if not exists idx_personal_study_notes_owner_updated
  on public.personal_study_notes(user_id, updated_at desc);
create index if not exists idx_personal_study_jottings_owner_created
  on public.personal_study_jottings(user_id, created_at desc);

alter table public.personal_study_plans enable row level security;
alter table public.personal_study_notes enable row level security;
alter table public.personal_study_jottings enable row level security;

drop policy if exists "Owners manage their personal study plans" on public.personal_study_plans;
create policy "Owners manage their personal study plans"
  on public.personal_study_plans for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Owners manage their personal study notes" on public.personal_study_notes;
create policy "Owners manage their personal study notes"
  on public.personal_study_notes for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Owners manage their personal study jottings" on public.personal_study_jottings;
create policy "Owners manage their personal study jottings"
  on public.personal_study_jottings for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- Notifications are written by trusted server-side workflows. Users can only
-- read and mark their own notifications; clients cannot create notifications.
drop policy if exists "Users read their own notifications" on public.notifications;
create policy "Users read their own notifications"
  on public.notifications for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users update their own notifications" on public.notifications;
create policy "Users update their own notifications"
  on public.notifications for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create index if not exists idx_notifications_owner_created
  on public.notifications(user_id, created_at desc);

-- Enable realtime delivery without failing if the table is already published.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'notifications'
     ) then
    alter publication supabase_realtime add table public.notifications;
  end if;
end $$;

-- Private Realtime topics: a signed-in user can receive only their own inbox event.
drop policy if exists "Users receive their own notification broadcasts" on realtime.messages;
create policy "Users receive their own notification broadcasts"
  on realtime.messages for select to authenticated
  using (realtime.topic() = 'user-notifications:' || (select auth.uid())::text);
