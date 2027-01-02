-- 20270102163500_group_record_integrity_hardening.sql
-- Ensure attendance is only recorded for active members and graders identify themselves.

DROP POLICY IF EXISTS dlfj_assignment_submissions_teacher_grade ON public.assignment_submissions;
CREATE POLICY dlfj_assignment_submissions_teacher_grade ON public.assignment_submissions
  FOR UPDATE TO authenticated
  USING (app_private.dlfj_is_group_teacher(group_id, auth.uid()) OR app_private.dlfj_is_admin(auth.uid()))
  WITH CHECK (
    (app_private.dlfj_is_group_teacher(group_id, auth.uid()) OR app_private.dlfj_is_admin(auth.uid()))
    AND (graded_by IS NULL OR graded_by = auth.uid())
  );

DROP POLICY IF EXISTS dlfj_attendance_records_teacher_manage ON public.attendance_records;
CREATE POLICY dlfj_attendance_records_teacher_manage ON public.attendance_records
  FOR ALL TO authenticated
  USING (app_private.dlfj_is_group_teacher(group_id, auth.uid()) OR app_private.dlfj_is_admin(auth.uid()))
  WITH CHECK (
    (app_private.dlfj_is_group_teacher(group_id, auth.uid()) OR app_private.dlfj_is_admin(auth.uid()))
    AND app_private.dlfj_is_group_member(group_id, user_id)
    AND EXISTS (
      SELECT 1 FROM public.attendance_sessions s
      WHERE s.id = attendance_records.session_id
        AND s.group_id = attendance_records.group_id
    )
  );
