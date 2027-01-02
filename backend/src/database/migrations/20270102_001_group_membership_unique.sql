-- Ensure group membership upserts have a matching unique conflict target.
-- Production Neon already has this key; IF NOT EXISTS makes this safe there.
-- Existing duplicate rows are checked before adding the unique index.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.group_members
    GROUP BY group_id, user_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot create group_members unique key: duplicate (group_id, user_id) rows exist.';
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS group_members_group_id_user_id_key
  ON public.group_members (group_id, user_id);

-- The unique index covers the same lookup path; remove the redundant non-unique index.
DROP INDEX IF EXISTS public.idx_group_members_group_user;
