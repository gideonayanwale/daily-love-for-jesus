-- Keep the profile role aligned with the singleton platform authority setting.
-- The singleton remains the only source of truth for granting Super Admin access.
UPDATE public.users
SET role = 'superadmin',
    updated_at = now()
WHERE id = (
  SELECT super_admin_user_id
  FROM public.platform_admin_settings
  WHERE id = 'primary'
);
