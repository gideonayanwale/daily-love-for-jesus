-- Keep the canonical Supabase profile role aligned with the singleton authority pointer.
-- The pointer remains authoritative; this only repairs the corresponding profile.
UPDATE public.users AS profile
SET role = 'superadmin',
    updated_at = now()
FROM public.platform_admin_settings AS authority
WHERE authority.id = 'primary'
  AND profile.id = authority.super_admin_user_id
  AND profile.role IS DISTINCT FROM 'superadmin';
