-- 0017_encrypted_chat_rls_epoch_hardening_20270102.sql
-- Close encrypted-chat RLS gaps and bind key-version creation to channel membership
-- and the next valid epoch. Safe to apply when RLS was already enabled.

ALTER TABLE public.chat_encryption_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_channel_key_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_channel_key_envelopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_media_uploads ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION app_private.dlfj_can_create_chat_key_version(
  target_channel_type text,
  target_channel_id text,
  target_device_id integer,
  target_epoch integer
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT
    target_channel_type IN ('group', 'community')
    AND target_epoch IS NOT NULL
    AND target_epoch > 0
    AND EXISTS (
      SELECT 1
      FROM public.chat_encryption_devices d
      WHERE d.id = target_device_id
        AND d.user_id = auth.uid()
        AND d.revoked_at IS NULL
    )
    AND CASE target_channel_type
      WHEN 'group' THEN EXISTS (
        SELECT 1
        FROM public.group_members gm
        WHERE gm.group_id::text = target_channel_id
          AND gm.user_id = auth.uid()
          AND lower(gm.status) = 'active'
      )
      WHEN 'community' THEN EXISTS (
        SELECT 1
        FROM public.community_members cm
        WHERE cm.community_id::text = target_channel_id
          AND cm.user_id = auth.uid()
          AND lower(cm.status) = 'active'
      )
      ELSE false
    END
    AND target_epoch::bigint = (
      COALESCE((
        SELECT max(kv.epoch)::bigint
        FROM public.chat_channel_key_versions kv
        WHERE kv.channel_type = target_channel_type
          AND kv.channel_id = target_channel_id
      ), 0::bigint) + 1
    );
$$;

REVOKE ALL ON FUNCTION app_private.dlfj_can_create_chat_key_version(text, text, integer, integer) FROM PUBLIC;
GRANT USAGE ON SCHEMA app_private TO authenticated;
GRANT EXECUTE ON FUNCTION app_private.dlfj_can_create_chat_key_version(text, text, integer, integer) TO authenticated;

DROP POLICY IF EXISTS dlfj_chat_key_versions_creator_insert ON public.chat_channel_key_versions;
CREATE POLICY dlfj_chat_key_versions_creator_insert
  ON public.chat_channel_key_versions
  FOR INSERT TO authenticated
  WITH CHECK (
    app_private.dlfj_can_create_chat_key_version(
      channel_type,
      channel_id,
      created_by_device_id,
      epoch
    )
  );
