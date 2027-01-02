-- Supabase-only migration; do not run on Neon.
-- Production application: dailyloveforjesus (jxkjxrcycuvozcnezhua).
-- This records the production privilege hardening applied on 2027-01-02.
-- The original live migration was recorded as
-- 20270101185601_revoke_direct_access_to_server_managed_tables_20270101.
--
-- These tables are accessed by trusted backend services using service_role.
-- They are not intended for direct access through anon/authenticated Data API
-- clients. Existing rows and service_role privileges are preserved.
BEGIN;

REVOKE ALL PRIVILEGES ON TABLE
  public.assignment_submissions,
  public.attendance_records,
  public.attendance_sessions,
  public.push_tokens,
  public.reading_assignments,
  public.telegram_messages
FROM anon, authenticated;

COMMIT;
