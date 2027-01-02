-- 0014_supabase_group_and_device_rls_20270102.sql
-- Least-privilege policies for authenticated group workflows and encrypted-chat device records.
-- Telegram ingestion remains server-managed and intentionally has no client policy.

CREATE SCHEMA IF NOT EXISTS app_private;

CREATE OR REPLACE FUNCTION app_private.dlfj_is_group_member(target_group_id integer, target_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.group_members gm
    WHERE gm.group_id = target_group_id
      AND gm.user_id = target_user_id
      AND lower(gm.status) = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION app_private.dlfj_is_group_teacher(target_group_id integer, target_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.group_members gm
    WHERE gm.group_id = target_group_id
      AND gm.user_id = target_user_id
      AND lower(gm.status) = 'active'
      AND lower(gm.role) IN ('teacher', 'assistant_teacher')
  );
$$;

CREATE OR REPLACE FUNCTION app_private.dlfj_is_admin(target_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users u
    WHERE u.id = target_user_id
      AND lower(u.role) IN ('admin', 'elevated_admin', 'superadmin')
  );
$$;

REVOKE ALL ON FUNCTION app_private.dlfj_is_group_member(integer, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.dlfj_is_group_teacher(integer, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.dlfj_is_admin(uuid) FROM PUBLIC;
GRANT USAGE ON SCHEMA app_private TO authenticated;
GRANT EXECUTE ON FUNCTION app_private.dlfj_is_group_member(integer, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION app_private.dlfj_is_group_teacher(integer, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION app_private.dlfj_is_admin(uuid) TO authenticated;

-- Group reading assignments: members can read; group teachers and global admins manage.
DROP POLICY IF EXISTS dlfj_reading_assignments_member_read ON public.reading_assignments;
CREATE POLICY dlfj_reading_assignments_member_read ON public.reading_assignments
  FOR SELECT TO authenticated
  USING (app_private.dlfj_is_group_member(group_id, auth.uid()) OR app_private.dlfj_is_admin(auth.uid()));

DROP POLICY IF EXISTS dlfj_reading_assignments_teacher_manage ON public.reading_assignments;
CREATE POLICY dlfj_reading_assignments_teacher_manage ON public.reading_assignments
  FOR ALL TO authenticated
  USING (app_private.dlfj_is_group_teacher(group_id, auth.uid()) OR app_private.dlfj_is_admin(auth.uid()))
  WITH CHECK (app_private.dlfj_is_group_teacher(group_id, auth.uid()) OR app_private.dlfj_is_admin(auth.uid()));

-- Submissions: learners see and submit their own; teachers/admins see group submissions and grade them.
DROP POLICY IF EXISTS dlfj_assignment_submissions_owner_read ON public.assignment_submissions;
CREATE POLICY dlfj_assignment_submissions_owner_read ON public.assignment_submissions
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR app_private.dlfj_is_group_teacher(group_id, auth.uid()) OR app_private.dlfj_is_admin(auth.uid()));

DROP POLICY IF EXISTS dlfj_assignment_submissions_owner_insert ON public.assignment_submissions;
CREATE POLICY dlfj_assignment_submissions_owner_insert ON public.assignment_submissions
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND app_private.dlfj_is_group_member(group_id, auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.reading_assignments ra
      WHERE ra.id = assignment_submissions.assignment_id AND ra.group_id = assignment_submissions.group_id AND ra.status = 'published'
    )
  );

DROP POLICY IF EXISTS dlfj_assignment_submissions_teacher_grade ON public.assignment_submissions;
CREATE POLICY dlfj_assignment_submissions_teacher_grade ON public.assignment_submissions
  FOR UPDATE TO authenticated
  USING (app_private.dlfj_is_group_teacher(group_id, auth.uid()) OR app_private.dlfj_is_admin(auth.uid()))
  WITH CHECK (app_private.dlfj_is_group_teacher(group_id, auth.uid()) OR app_private.dlfj_is_admin(auth.uid()));

-- Attendance sessions: group members read; teachers/admins create, update and delete.
DROP POLICY IF EXISTS dlfj_attendance_sessions_member_read ON public.attendance_sessions;
CREATE POLICY dlfj_attendance_sessions_member_read ON public.attendance_sessions
  FOR SELECT TO authenticated
  USING (app_private.dlfj_is_group_member(group_id, auth.uid()) OR app_private.dlfj_is_admin(auth.uid()));

DROP POLICY IF EXISTS dlfj_attendance_sessions_teacher_manage ON public.attendance_sessions;
CREATE POLICY dlfj_attendance_sessions_teacher_manage ON public.attendance_sessions
  FOR ALL TO authenticated
  USING (app_private.dlfj_is_group_teacher(group_id, auth.uid()) OR app_private.dlfj_is_admin(auth.uid()))
  WITH CHECK (app_private.dlfj_is_group_teacher(group_id, auth.uid()) OR app_private.dlfj_is_admin(auth.uid()));

-- Attendance records: learners read only their own records; group teachers/admins manage records.
DROP POLICY IF EXISTS dlfj_attendance_records_owner_read ON public.attendance_records;
CREATE POLICY dlfj_attendance_records_owner_read ON public.attendance_records
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR app_private.dlfj_is_group_teacher(group_id, auth.uid()) OR app_private.dlfj_is_admin(auth.uid()));

DROP POLICY IF EXISTS dlfj_attendance_records_teacher_manage ON public.attendance_records;
CREATE POLICY dlfj_attendance_records_teacher_manage ON public.attendance_records
  FOR ALL TO authenticated
  USING (app_private.dlfj_is_group_teacher(group_id, auth.uid()) OR app_private.dlfj_is_admin(auth.uid()))
  WITH CHECK (
    (app_private.dlfj_is_group_teacher(group_id, auth.uid()) OR app_private.dlfj_is_admin(auth.uid()))
    AND EXISTS (SELECT 1 FROM public.attendance_sessions s WHERE s.id = attendance_records.session_id AND s.group_id = attendance_records.group_id)
  );

-- Push tokens are strictly user-owned.
DROP POLICY IF EXISTS dlfj_push_tokens_owner_manage ON public.push_tokens;
CREATE POLICY dlfj_push_tokens_owner_manage ON public.push_tokens
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- Encryption devices are visible and manageable only by their owner.
DROP POLICY IF EXISTS dlfj_chat_devices_owner_manage ON public.chat_encryption_devices;
CREATE POLICY dlfj_chat_devices_owner_manage ON public.chat_encryption_devices
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- A key version is readable by its creator device owner or a user with a recipient envelope.
DROP POLICY IF EXISTS dlfj_chat_key_versions_owner_read ON public.chat_channel_key_versions;
CREATE POLICY dlfj_chat_key_versions_owner_read ON public.chat_channel_key_versions
  FOR SELECT TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.chat_encryption_devices d
            WHERE d.id = created_by_device_id AND d.user_id = auth.uid() AND d.revoked_at IS NULL)
    OR EXISTS (
      SELECT 1
      FROM public.chat_channel_key_envelopes e
      JOIN public.chat_encryption_devices d ON d.id = e.recipient_device_id
      WHERE e.key_version_id = chat_channel_key_versions.id AND d.user_id = auth.uid() AND d.revoked_at IS NULL
    )
  );

DROP POLICY IF EXISTS dlfj_chat_key_versions_creator_insert ON public.chat_channel_key_versions;
CREATE POLICY dlfj_chat_key_versions_creator_insert ON public.chat_channel_key_versions
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.chat_encryption_devices d
            WHERE d.id = created_by_device_id AND d.user_id = auth.uid() AND d.revoked_at IS NULL)
  );

-- Envelopes: only sender/recipient device owners may read; sender device owner may create.
DROP POLICY IF EXISTS dlfj_chat_key_envelopes_device_read ON public.chat_channel_key_envelopes;
CREATE POLICY dlfj_chat_key_envelopes_device_read ON public.chat_channel_key_envelopes
  FOR SELECT TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.chat_encryption_devices d
            WHERE d.id = sender_device_id AND d.user_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.chat_encryption_devices d
               WHERE d.id = recipient_device_id AND d.user_id = auth.uid())
  );

DROP POLICY IF EXISTS dlfj_chat_key_envelopes_sender_insert ON public.chat_channel_key_envelopes;
CREATE POLICY dlfj_chat_key_envelopes_sender_insert ON public.chat_channel_key_envelopes
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.chat_encryption_devices d
            WHERE d.id = sender_device_id AND d.user_id = auth.uid() AND d.revoked_at IS NULL)
    AND EXISTS (SELECT 1 FROM public.chat_encryption_devices d
                WHERE d.id = recipient_device_id AND d.revoked_at IS NULL)
  );

-- Chat media metadata is uploader-owned. Actual channel authorization remains in the server upload flow.
DROP POLICY IF EXISTS dlfj_chat_media_owner_manage ON public.chat_media_uploads;
CREATE POLICY dlfj_chat_media_owner_manage ON public.chat_media_uploads
  FOR ALL TO authenticated
  USING (uploader_id = auth.uid())
  WITH CHECK (uploader_id = auth.uid());

-- telegram_messages intentionally remains server-managed: RLS enabled, no client-facing policy.
