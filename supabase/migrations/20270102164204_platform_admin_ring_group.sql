-- Restore the private platform administrators' group.
-- Reuses an existing THE RING record and never creates a duplicate.
DO $$
DECLARE
  platform_community_id uuid;
  ring_group_id integer;
BEGIN
  SELECT id INTO platform_community_id
  FROM public.communities
  WHERE slug = 'daily-love-for-jesus-platform'
    AND status = 'active'
  LIMIT 1;

  IF platform_community_id IS NULL THEN
    RAISE EXCEPTION 'Cannot initialize THE RING: active platform community is missing.';
  END IF;

  SELECT id INTO ring_group_id
  FROM public.groups
  WHERE community_id = platform_community_id
    AND upper(name) = 'THE RING'
  LIMIT 1;

  IF ring_group_id IS NULL THEN
    INSERT INTO public.groups (
      community_id, name, slug, description, category,
      join_method, privacy_setting, status, created_by
    )
    VALUES (
      platform_community_id,
      'THE RING',
      'the-ring',
      'Private coordination space for Daily Love for Jesus administrators.',
      'Admin Operations',
      'invite_only',
      'private',
      'active',
      NULL
    )
    RETURNING id INTO ring_group_id;
  END IF;

  INSERT INTO public.group_members (group_id, user_id, role, status)
  SELECT ring_group_id, eligible.user_id, 'moderator', 'active'
  FROM (
    SELECT super_admin_user_id AS user_id
    FROM public.platform_admin_settings
    WHERE id = 'primary'
    UNION
    SELECT id AS user_id
    FROM public.users
    WHERE role IN ('admin', 'elevated_admin')
    UNION
    SELECT user_id
    FROM public.community_members
    WHERE status = 'active'
      AND role IN ('COMMUNITY_OWNER', 'COMMUNITY_ADMIN')
  ) eligible
  ON CONFLICT (group_id, user_id)
  DO UPDATE SET role = 'moderator', status = 'active';
END
$$;
