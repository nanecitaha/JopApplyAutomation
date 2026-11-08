// The apply order. Every job has a queue_position; batches take the lowest first, ReadyToApply jobs before New ones
// (the groups are applied when reading, so a position only matters inside its group). Positions are spaced STEP
// apart, so a job can be put between two others by giving it the number halfway, without renumbering the rest.

const STEP = 1024;
export const QUEUE_STATUSES = ['ReadyToApply', 'New'];
// A posting date that moves by a day or less is the same posting read more exactly, not a repost.
const REPOST_MS = 24 * 3600 * 1000;

const fail = (status, message) => Object.assign(new Error(message), { status });
const time = (value) => {
  const t = Date.parse(value ?? '');
  return Number.isNaN(t) ? null : t;
};

// The jobs of one group, in queue order. `except` leaves out the job being placed.
function group(db, status, except) {
  return db
    .prepare('SELECT url, posted_at AS postedAt, queue_position AS pos FROM jobs WHERE closed_at IS NULL AND status = ? AND url <> ? ORDER BY queue_position IS NULL, queue_position, rowid')
    .all(status, except ?? '');
}

// Spreads all positions out again, keeping the order. Only needed after very many moves into the same gap.
function renumber(db) {
  db.exec(`DROP TABLE IF EXISTS temp.queue_renumber;
    CREATE TEMP TABLE queue_renumber AS SELECT url, ${STEP} * ROW_NUMBER() OVER (ORDER BY queue_position IS NULL, queue_position, rowid) AS pos FROM jobs;
    UPDATE jobs SET queue_position = (SELECT pos FROM temp.queue_renumber r WHERE r.url = jobs.url);
    DROP TABLE temp.queue_renumber;`);
}

// Puts the job just above rows[index] (index = rows.length: last in the group).
function putAt(db, url, status, index) {
  const rows = group(db, status, url);
  const above = rows[index - 1]?.pos;
  const below = rows[index]?.pos;
  let pos;
  if (above == null && below == null) pos = (db.prepare('SELECT MAX(queue_position) AS m FROM jobs WHERE url <> ?').get(url).m ?? 0) + STEP;
  else if (above == null) pos = below - STEP;
  else if (below == null) pos = above + STEP;
  else if (below - above > 1e-6) pos = (above + below) / 2;
  else {
    renumber(db);
    return putAt(db, url, status, index);
  }
  db.prepare('UPDATE jobs SET queue_position = ? WHERE url = ?').run(pos, url);
  return pos;
}

function queuedJob(db, url) {
  const job = db.prepare('SELECT url, status, posted_at AS postedAt, closed_at AS closedAt FROM jobs WHERE url = ?').get(url);
  return job && !job.closedAt && QUEUE_STATUSES.includes(job.status) ? job : null;
}

// Where a crawled job goes: walking down its group from the top, just above the first job posted before it (or at the
// same time: newest found goes first). Jobs you moved count like any other, by their posting date. No date: last.
export function placeByDate(db, url) {
  const job = queuedJob(db, url);
  if (!job) return null;
  const rows = group(db, job.status, url);
  const t = time(job.postedAt);
  let index = t == null ? -1 : rows.findIndex((r) => {
    const other = time(r.postedAt);
    return other == null || other <= t;
  });
  if (index < 0) index = rows.length;
  return putAt(db, url, job.status, index);
}

// A posting date read again (crawl, board API, description). Returns whether the job was placed again.
export function postingDateChanged(db, url, before, after) {
  const was = time(before);
  const now = time(after);
  if (now == null || (was != null && Math.abs(now - was) <= REPOST_MS)) return false;
  return placeByDate(db, url) != null;
}

// The dashboard's moves. `to: 'top'` (the job view's Move to top), or `before`/`after` another job's URL (dragging).
export function moveJob(db, { url, to, before, after }) {
  const job = db.prepare('SELECT status, closed_at AS closedAt FROM jobs WHERE url = ?').get(String(url ?? ''));
  if (!job) throw fail(404, 'No job with that URL.');
  if (job.status === 'Applying') throw fail(409, 'This job is in a running batch.');
  if (job.closedAt || !QUEUE_STATUSES.includes(job.status)) throw fail(409, 'Only New and ReadyToApply jobs are in the queue.');
  const rows = group(db, job.status, url);
  let index;
  if (to === 'top') index = 0;
  else if (before || after) {
    const target = before ?? after;
    const at = rows.findIndex((r) => r.url === target);
    if (at < 0) {
      const other = db.prepare('SELECT status FROM jobs WHERE url = ?').get(target);
      throw fail(409, other && QUEUE_STATUSES.includes(other.status) ? 'ReadyToApply jobs always stay above New jobs.' : 'That job is no longer in the queue. Reload the list.');
    }
    index = before ? at : at + 1;
  } else throw fail(400, 'Say where to move the job.');
  db.exec('BEGIN');
  try {
    putAt(db, url, job.status, index);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { ok: true };
}
