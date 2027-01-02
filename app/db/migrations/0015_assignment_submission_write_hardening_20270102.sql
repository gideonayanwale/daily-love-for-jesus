-- 0015_assignment_submission_write_hardening_20270102.sql
-- Prevent learners from inserting pre-graded submissions and limit grading updates
-- to grading fields only. No existing submission rows are modified.

DROP POLICY IF EXISTS dlfj_assignment_submissions_owner_insert ON public.assignment_submissions;
CREATE POLICY dlfj_assignment_submissions_owner_insert ON public.assignment_submissions
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND status = 'submitted'
    AND graded_by IS NULL
    AND graded_at IS NULL
    AND app_private.dlfj_is_group_member(group_id, auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.reading_assignments ra
      WHERE ra.id = assignment_submissions.assignment_id
        AND ra.group_id = assignment_submissions.group_id
        AND ra.status = 'published'
    )
  );

REVOKE UPDATE ON TABLE public.assignment_submissions FROM authenticated;
GRANT UPDATE (status, teacher_feedback, graded_by, graded_at)
  ON TABLE public.assignment_submissions TO authenticated;
