-- A real, private platform administration group. It is not demo data.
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

SELECT setval(
  pg_get_serial_sequence('public.groups', 'id'),
  GREATEST(COALESCE((SELECT MAX(id) FROM public.groups), 1), 1),
  TRUE
);
