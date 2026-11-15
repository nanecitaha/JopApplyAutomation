-- Run after schema.sql, users.sql and migrate.sql, by both the server and the dashboard. Gives every one of a person's
-- jobs without a queue position one, below all their others: ReadyToApply first, then the rest, each newest posting
-- first (same posting time: newest found first). Each person's order is their own (/* every person */: see migrate.sql).
DROP TABLE IF EXISTS temp.queue_fill;
CREATE TEMP TABLE queue_fill AS
  SELECT u.user_id, u.url, (SELECT COALESCE(MAX(o.queue_position), 0) FROM user_jobs o WHERE o.user_id = u.user_id) + 1024 * ROW_NUMBER() OVER (
    PARTITION BY u.user_id
    ORDER BY u.status <> 'ReadyToApply', julianday(j.posted_at) IS NULL, julianday(j.posted_at) DESC, j.first_seen DESC, j.rowid DESC) AS pos
  FROM user_jobs u /* every person */ JOIN jobs j ON j.url = u.url WHERE u.queue_position IS NULL;
UPDATE user_jobs /* every person */ SET queue_position = (SELECT pos FROM temp.queue_fill q WHERE q.user_id = user_jobs.user_id AND q.url = user_jobs.url)
 WHERE queue_position IS NULL;
DROP TABLE temp.queue_fill;
