-- Run by both the server and the dashboard after schema.sql and users.sql. Safe to run every time. These fix-ups are
-- for every person at once, each row against that same person's own rows (/* every person */ marks them for the check
-- in server/test_scoped_sql.py).

-- Applications sent before submitted_at was recorded: anything marked applied or unconfirmed, and anything whose
-- reason says Submit was clicked (such as Greenhouse's email code step), counts as sent at the time it ended.
UPDATE applications /* every person */ SET submitted_at = COALESCE(ended_at, started_at)
 WHERE submitted_at IS NULL AND (status IN ('applied', 'unconfirmed', 'submitting') OR reason LIKE 'After Submit:%');

-- A job whose application was sent must never go back in that person's queue or be offered for Reapply.
UPDATE user_jobs /* every person */ SET status = 'Unconfirmed'
 WHERE status IN ('NeedsHuman', 'New', 'ReadyToApply')
   AND url IN (SELECT a.job_url FROM applications a WHERE a.user_id = user_jobs.user_id AND a.submitted_at IS NOT NULL AND a.status = 'needs_human');
