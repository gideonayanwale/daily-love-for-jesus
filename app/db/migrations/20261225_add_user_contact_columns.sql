-- Daily Love for Jesus: align Supabase account profiles with the backend schema.
-- Safe to apply more than once. This migration is intentionally not run automatically.
begin;

alter table if exists public.users
  add column if not exists phone varchar(50);

alter table if exists public.users
  add column if not exists whatsapp_number varchar(50);

commit;
