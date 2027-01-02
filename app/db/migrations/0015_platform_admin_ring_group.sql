-- A real, private platform administration group. It is not demo data.
-- Persist the verified bootstrap owner so later transfers do not depend on
-- a deployment environment variable. A later transfer updates this singleton.
INSERT INTO public.platform_admin_settings (id, super_admin_user_id, updated_by)
SELECT 'primary', u.id, u.id
FROM public.users u
WHERE u.id = '52a2ed16-db2c-4257-afc7-820cd88e4404'
  AND lower(coalesce(u.email, '')) = lower('ayanwalegideon@gmail.com')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.communities (
  id, name, slug, description, timezone, status, created_at, updated_at
)
VALUES (
  '6b3f4f3e-7d9c-4ad4-8c74-812b4af0e5e1',
  'Daily Love for Jesus Platform',
  'daily-love-for-jesus-platform',
  'Platform-wide administration and operational coordination for Daily Love for Jesus.',
  'Africa/Lagos',
  'active',
  now(),
  now()
)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO public.groups (
  id, community_id, name, slug, description, category, join_method,
  invite_code, privacy_setting, only_admins_can_post, status, created_at, updated_at
)
SELECT
  1, c.id, 'THE RING', 'the-ring',
  'Private administration, operational coordination, and platform utility group.',
  'Administration', 'invite_only', NULL, 'private', TRUE, 'active', now(), now()
FROM public.communities c
WHERE c.slug = 'daily-love-for-jesus-platform'
  AND NOT EXISTS (
    SELECT 1 FROM public.groups g
    WHERE g.community_id = c.id AND g.slug = 'the-ring'
  )
ON CONFLICT DO NOTHING;

-- Preserve the current, verified Super Admin identity in the database. The
-- same migration runs on Supabase and Neon, keeping the mirrored setting aligned.
INSERT INTO public.platform_admin_settings (id, super_admin_user_id, updated_by)
SELECT 'primary', u.id, u.id
FROM public.users u
WHERE u.id = '52a2ed16-db2c-4257-afc7-820cd88e4404'
  AND lower(coalesce(u.email, '')) = lower('ayanwalegideon@gmail.com')
ON CONFLICT (id) DO NOTHING;

-- All platform and community administrators begin with a real THE RING
-- membership; regular users are never added by this seed.
INSERT INTO public.group_members (group_id, user_id, role, status)
SELECT DISTINCT ring.id, eligible.user_id, 'moderator', 'active'
FROM public.groups ring
CROSS JOIN (
  SELECT u.id AS user_id
  FROM public.users u
  WHERE u.role IN ('admin', 'elevated_admin', 'superadmin')
  UNION
  SELECT cm.user_id
  FROM public.community_members cm
  WHERE cm.status = 'active'
    AND cm.role IN ('COMMUNITY_OWNER', 'COMMUNITY_ADMIN')
  UNION
  SELECT s.super_admin_user_id
  FROM public.platform_admin_settings s
  WHERE s.id = 'primary'
) eligible
WHERE ring.slug = 'the-ring'
ON CONFLICT (group_id, user_id) DO UPDATE
SET role = 'moderator', status = 'active';

SELECT setval(
  pg_get_serial_sequence('public.groups', 'id'),
  GREATEST(COALESCE((SELECT MAX(id) FROM public.groups), 1), 1),
  TRUE
);
