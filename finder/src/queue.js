// Each person's apply order. Every job in their list has a queue_position (user_jobs); batches take the lowest first,
// ReadyToApply jobs before New ones (the groups are applied when reading, so a position only matters inside its group).
// Positions are spaced STEP apart, so a job can be put between two others by giving it the number halfway, without
// renumbering the rest. One person's moves never touch anyone else's order.
import { forUser, uidOf } from './shared/scoped.js';

const STEP = 1024;
export const QUEUE_STATUSES = ['ReadyToApply', 'New'];
// A posting date that moves by a day or less is the same posting read more exactly, not a repost.
const REPOST_MS = 24 * 3600 * 1000;

const fail = (status, message) => Object.assign(new Error(message), { status });
const time = (value) => {
  const t = Date.parse(value ?? '');
  return Number.isNaN(t) ? null : t;
};

// The jobs of one group, in this person's queue order. `except` leaves out the job being placed.
function group(db, status, except) {
  return db
    .prepare(`SELECT u.url, j.posted_at AS postedAt, u.queue_position AS pos FROM user_jobs u JOIN jobs j ON j.url = u.url
      WHERE u.user_id = ? AND j.closed_at IS NULL AND u.status = ? AND u.url <> ? ORDER BY u.queue_position IS NULL, u.queue_position, u.rowid`)
    .all(uidOf(db), status, except ?? '');
}

// Spreads this person's positions out again, keeping the order. Only needed after very many moves into the same gap.
function renumber(db) {
  const rows = db.prepare('SELECT url FROM user_jobs WHERE user_id = ? ORDER BY queue_position IS NULL, queue_position, rowid').all(uidOf(db));
  const set = db.prepare('UPDATE user_jobs SET queue_position = ? WHERE user_id = ? AND url = ?');
  rows.forEach((r, i) => set.run(STEP * (i + 1), uidOf(db), r.url));
}

// Puts the job just above rows[index] (index = rows.length: last in the group).
function putAt(db, url, status, index) {
  const rows = group(db, status, url);
  const above = rows[index - 1]?.pos;
  const below = rows[index]?.pos;
  let pos;
  if (above == null && below == null) pos = (db.prepare('SELECT MAX(queue_position) AS m FROM user_jobs WHERE user_id = ? AND url <> ?').get(uidOf(db), url).m ?? 0) + STEP;
  else if (above == null) pos = below - STEP;
  else if (below == null) pos = above + STEP;
  else if (below - above > 1e-6) pos = (above + below) / 2;
  else {
    renumber(db);
    return putAt(db, url, status, index);
  }
  db.prepare('UPDATE user_jobs SET queue_position = ? WHERE user_id = ? AND url = ?').run(pos, uidOf(db), url);
  return pos;
}

function queuedJob(db, url) {
  const job = db.prepare(`SELECT u.url, u.status, j.posted_at AS postedAt, j.closed_at AS closedAt FROM user_jobs u JOIN jobs j ON j.url = u.url
    WHERE u.user_id = ? AND u.url = ?`).get(uidOf(db), url);
  return job && !job.closedAt && QUEUE_STATUSES.includes(job.status) ? job : null;
}

// Where a found job goes in this person's queue: walking down its group from the top, just above the first job posted
// before it (or at the same time: newest found goes first). Jobs they moved count like any other, by their posting
// date. No date: last.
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

// A posting date read again (crawl, board API, description): the posting is shared, so it moves in the queue of
// everyone who has it. Returns whether it was placed again for anyone.
export function postingDateChanged(db, url, before, after) {
  const was = time(before);
  const now = time(after);
  if (now == null || (was != null && Math.abs(now - was) <= REPOST_MS)) return false;
  let placed = false;
  for (const { user_id: person } of db.prepare('SELECT user_id FROM user_jobs /* every person */ WHERE url = ?').all(url)) {
    placed = placeByDate(forUser(db, person), url) != null || placed;
  }
  return placed;
}

// The dashboard's moves. `to: 'top'` (the job view's Move to top), or `before`/`after` another job's URL (dragging).
export function moveJob(db, { url, to, before, after }) {
  const job = db.prepare('SELECT u.status, j.closed_at AS closedAt FROM user_jobs u JOIN jobs j ON j.url = u.url WHERE u.user_id = ? AND u.url = ?')
    .get(uidOf(db), String(url ?? ''));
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
      const other = db.prepare('SELECT status FROM user_jobs WHERE user_id = ? AND url = ?').get(uidOf(db), target);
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
