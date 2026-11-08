-- Run by both the server and the dashboard after schema.sql, once each column below exists. Safe to run every time.

-- Applications sent before submitted_at was recorded: anything marked applied or unconfirmed, and anything whose
-- reason says Submit was clicked (such as Greenhouse's email code step), counts as sent at the time it ended.
UPDATE applications SET submitted_at = COALESCE(ended_at, started_at)
 WHERE submitted_at IS NULL AND (status IN ('applied', 'unconfirmed', 'submitting') OR reason LIKE 'After Submit:%');

-- A job whose application was sent must never go back in the queue or be offered for Reapply.
UPDATE jobs SET status = 'Unconfirmed'
 WHERE status IN ('NeedsHuman', 'New', 'ReadyToApply')
   AND url IN (SELECT job_url FROM applications WHERE submitted_at IS NOT NULL AND status = 'needs_human');
