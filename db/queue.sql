-- Run after schema.sql (and after adding queue_position to an older database), by both the server and the dashboard.
-- Gives every job without a queue position one, below all the others: ReadyToApply first, then the rest, each newest
-- posting first (same posting time: newest found first). On the first run this is the whole starting order.
CREATE INDEX IF NOT EXISTS jobs_queue_order ON jobs (queue_position);
DROP TABLE IF EXISTS temp.queue_fill;
CREATE TEMP TABLE queue_fill AS
  SELECT url, (SELECT COALESCE(MAX(queue_position), 0) FROM jobs) + 1024 * ROW_NUMBER() OVER (
    ORDER BY status <> 'ReadyToApply', julianday(posted_at) IS NULL, julianday(posted_at) DESC, first_seen DESC, rowid DESC) AS pos
  FROM jobs WHERE queue_position IS NULL;
UPDATE jobs SET queue_position = (SELECT pos FROM temp.queue_fill q WHERE q.url = jobs.url) WHERE queue_position IS NULL;
DROP TABLE temp.queue_fill;
