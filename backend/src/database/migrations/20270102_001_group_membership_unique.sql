-- Ensure group membership upserts have a matching unique conflict target.
-- Production Neon already has this key; IF NOT EXISTS makes this safe there.
-- Existing duplicate rows are checked before adding the unique index.
-- Keep the existing non-unique lookup index for now; removing it is a separate
-- optional maintenance operation and is not required for membership correctness.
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

