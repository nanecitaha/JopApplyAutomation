import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyUrl } from './shared/ats.js';
import { canonicalUrl } from './shared/capture.js';
import { boardId, boardOf, platformName, postingIdOf } from './boards.js';
import { matchBigTech } from './bigTech.js';
import { classifyLocation } from './location.js';
import { placeByDate, postingDateChanged, QUEUE_STATUSES } from './queue.js';

export const STATUSES = ['New', 'ReadyToApply', 'Applying', 'Applied', 'NeedsHuman', 'Unconfirmed', 'Skipped'];

// `jobs` is the address book (what and where each job is, plus its status). `job_details` holds what the job says.
// The schema is shared with the Python server, so it lives in one file both can read.
const DB_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'db');
const SCHEMA = readFileSync(join(DB_DIR, 'schema.sql'), 'utf8');
const MIGRATE = readFileSync(join(DB_DIR, 'migrate.sql'), 'utf8');
const QUEUE_FILL = readFileSync(join(DB_DIR, 'queue.sql'), 'utf8');

// Columns added after a database was first made, then db/migrate.sql, then queue.sql (which gives every job without a
// queue position its place). The server does the same in store.py.
function migrate(db) {
  const has = (table, name) => db.prepare(`PRAGMA table_info(${table})`).all().some((column) => column.name === name);
  if (!has('applications', 'submitted_at')) db.exec('ALTER TABLE applications ADD COLUMN submitted_at TEXT');
  if (!has('jobs', 'queue_position')) db.exec('ALTER TABLE jobs ADD COLUMN queue_position REAL');
  if (!has('jobs', 'apply_checked_at')) db.exec('ALTER TABLE jobs ADD COLUMN apply_checked_at TEXT');
  db.exec(MIGRATE);
  db.exec(QUEUE_FILL);
}

// node:sqlite prints an experimental-feature warning when loaded, so only the commands that need it import it.
export async function openDb(path) {
  const { DatabaseSync } = await import('node:sqlite');
  const inMemory = path === ':memory:';
  if (!inMemory) mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.dataDir = inMemory ? null : dirname(path); // where description text files go
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000'); // the Python server uses this file too
  if (isSingleTable(db)) migrateSingleTable(db, path);
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

// The first version kept everything, descriptions included, in one `jobs` table.
function isSingleTable(db) {
  return db.prepare('PRAGMA table_info(jobs)').all().some((column) => column.name === 'description');
}

// Splits the old table into the two new ones. A backup of the database file is made first and never overwritten.
function migrateSingleTable(db, path) {
  if (path !== ':memory:' && !existsSync(`${path}.bak-v1`)) copyFileSync(path, `${path}.bak-v1`);
  const have = new Set(db.prepare('PRAGMA table_info(jobs)').all().map((column) => column.name));
  const col = (name, fallback = 'NULL') => (have.has(name) ? name : fallback);

  db.exec('BEGIN');
  try {
    db.exec('DROP INDEX IF EXISTS jobs_queue');
    db.exec('ALTER TABLE jobs RENAME TO jobs_v1');
    db.exec(SCHEMA);
    db.exec(`INSERT INTO jobs (url, ats, board, posting_id, company, title, location, region, workplace, apply_url, posted_at, first_seen, last_seen, closed_at, status, manual_only, source, search_url)
      SELECT url, ats, board, ${col('external_id')}, company, title, location, region, CASE WHEN ${col('remote', '0')} = 1 THEN 'remote' ELSE 'unknown' END,
        apply_url, posted_at, first_seen, last_seen, closed_at, 'New',
        CASE WHEN status = 'manual_priority' OR ${col('flags', "''")} LIKE '%big-tech%' THEN 1 ELSE 0 END, ${col('source')}, ${col('search_url')}
      FROM jobs_v1`);
    db.exec(`INSERT INTO job_details (url, description, described_at, describe_error, updated_at)
      SELECT url, description, ${col('described_at')}, ${col('describe_error')}, ${col('updated_at')} FROM jobs_v1`);
    for (const { url } of db.prepare('SELECT url FROM jobs WHERE posting_id IS NULL').all()) {
      db.prepare('UPDATE jobs SET posting_id = ? WHERE url = ?').run(postingIdOf(url), url);
    }
    db.exec('DROP TABLE jobs_v1');
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  for (const { url, description } of db.prepare("SELECT url, description FROM job_details WHERE description IS NOT NULL AND description <> ''").all()) {
    writeDescriptionFile(db, url, description);
  }
}

const safe = (s) => String(s).replace(/[^A-Za-z0-9._-]+/g, '-');

// One plain-text file per job, so an agent can simply open it: <Platform>_<board>_<postingId>.txt
export function writeDescriptionFile(db, url, text) {
  if (!db.dataDir) return null;
  const job = db.prepare('SELECT ats, board, posting_id FROM jobs WHERE url = ?').get(url);
  const relative = join('descriptions', `${platformName(job.ats)}_${safe(job.board)}_${safe(job.posting_id ?? 'job')}.txt`);
  const absolute = join(db.dataDir, relative);
  const content = `${text}\n`;
  if (!existsSync(absolute) || readFileSync(absolute, 'utf8') !== content) {
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);
  }
  db.prepare('UPDATE job_details SET description_file = ? WHERE url = ?').run(relative, url);
  return relative;
}

function storeDescription(db, url, text, { updatedAt = null, now }) {
  db.prepare(
    `INSERT INTO job_details (url, description, described_at, describe_error, updated_at) VALUES (?, ?, ?, NULL, ?)
     ON CONFLICT(url) DO UPDATE SET description = excluded.description, described_at = excluded.described_at, describe_error = NULL,
       updated_at = COALESCE(excluded.updated_at, job_details.updated_at)`,
  ).run(url, text, now.toISOString(), updatedAt);
  writeDescriptionFile(db, url, text);
}

export function addBoards(db, boards, now = new Date()) {
  const insert = db.prepare('INSERT OR IGNORE INTO boards (ats, region, slug, first_seen) VALUES (?, ?, ?, ?)');
  return boards.reduce((added, b) => added + Number(insert.run(b.ats, b.region, b.slug, now.toISOString()).changes), 0);
}

export function listBoards(db) {
  return db.prepare('SELECT * FROM boards ORDER BY ats, slug').all();
}

export function removeBoard(db, { ats, region = '', slug }) {
  return Number(db.prepare('DELETE FROM boards WHERE ats = ? AND region = ? AND slug = ?').run(ats, region, slug).changes);
}

// Saved search pages for the crawler: a label, the URL (the search terms are in it) and how many postings to log per run.
export function listSearches(db) {
  return db.prepare('SELECT id, label, url, max_jobs AS maxJobs, created_at AS createdAt, last_run_at AS lastRunAt FROM saved_searches ORDER BY id').all();
}

export function saveSearch(db, { id, label, url, maxJobs }, now = new Date()) {
  try {
    if (id) {
      if (!Number(db.prepare('UPDATE saved_searches SET label = ?, url = ?, max_jobs = ? WHERE id = ?').run(label, url, maxJobs, id).changes)) throw new Error('No such saved search.');
      return id;
    }
    return Number(db.prepare('INSERT INTO saved_searches (label, url, max_jobs, created_at) VALUES (?, ?, ?, ?)').run(label, url, maxJobs, now.toISOString()).lastInsertRowid);
  } catch (e) {
    if (/UNIQUE/.test(e.message)) throw new Error('That search URL is already saved.');
    throw e;
  }
}

export function deleteSearch(db, id) {
  return Number(db.prepare('DELETE FROM saved_searches WHERE id = ?').run(id).changes);
}

export function touchSearches(db, ids, now = new Date()) {
  const touch = db.prepare('UPDATE saved_searches SET last_run_at = ? WHERE id = ?');
  for (const id of ids) touch.run(now.toISOString(), id);
}

export function recordPollFailure(db, board, message, now = new Date()) {
  db.prepare('UPDATE boards SET last_polled = ?, last_status = ? WHERE ats = ? AND region = ? AND slug = ?').run(now.toISOString(), `error: ${message}`, board.ats, board.region, board.slug);
}

// Jobs at your special-care companies are flagged manual_only: logged, never queued. Advisory; the status is untouched.
export function isManualOnly(company, slug, bigTech) {
  return Boolean(matchBigTech(company ?? String(slug ?? '').replace(/[-_:]+/g, ' '), bigTech));
}

// Writes one successful poll of a board. New jobs start as "New". Jobs already known are updated in place and their
// status is NEVER written here, so a job you marked Applied stays Applied however often it is seen again.
// Jobs that disappeared from the board are marked closed.
export function recordPoll(db, board, jobs, { now = new Date(), bigTech }) {
  const stamp = now.toISOString();
  const known = db.prepare('SELECT company, posted_at FROM jobs WHERE url = ?');
  const insert = db.prepare(
    `INSERT INTO jobs (url, ats, board, posting_id, company, title, location, region, workplace, apply_url, posted_at, first_seen, last_seen, status, manual_only)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'New', ?)`,
  );
  const update = db.prepare(
    `UPDATE jobs SET apply_url = ?, company = COALESCE(?, company), title = ?, location = ?, region = ?, workplace = ?,
       posted_at = COALESCE(?, posted_at), last_seen = ?, closed_at = NULL, manual_only = ? WHERE url = ?`,
  );
  const currentText = db.prepare('SELECT description FROM job_details WHERE url = ?');
  const result = { total: jobs.length, added: 0, closed: 0 };

  db.exec('BEGIN');
  try {
    for (const job of jobs) {
      const url = canonicalUrl(job.url);
      const existing = known.get(url);
      const region = classifyLocation(job.location, { country: job.country });
      const manualOnly = isManualOnly(job.company ?? existing?.company, job.slug, bigTech) ? 1 : 0;
      if (existing) {
        update.run(job.applyUrl, job.company, job.title, job.location, region, job.workplace, job.postedAt, stamp, manualOnly, url);
        if (job.postedAt) postingDateChanged(db, url, existing.posted_at, job.postedAt); // reposted: it moves by its new date
      } else {
        insert.run(url, job.ats, job.board, job.externalId ?? postingIdOf(url), job.company, job.title, job.location, region, job.workplace, job.applyUrl, job.postedAt, stamp, stamp, manualOnly);
        db.prepare('INSERT OR IGNORE INTO job_details (url) VALUES (?)').run(url);
        placeByDate(db, url);
        result.added++;
      }
      if (job.text && currentText.get(url)?.description !== job.text) storeDescription(db, url, job.text, { updatedAt: job.updatedAt, now });
    }
    result.closed = Number(
      db.prepare('UPDATE jobs SET closed_at = ? WHERE ats = ? AND board = ? AND closed_at IS NULL AND last_seen <> ?').run(stamp, board.ats, boardId(board), stamp).changes,
    );
    db.prepare('UPDATE boards SET last_polled = ?, last_status = ?, job_count = ? WHERE ats = ? AND region = ? AND slug = ?').run(stamp, 'ok', jobs.length, board.ats, board.region, board.slug);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return result;
}

// Logs jobs found by a site crawler. New URLs are inserted with status "New" and placed in the queue by posting date.
// A job already in the table is left as it is, except when the site now shows it posted more than a day later than we
// had: it was reposted, so it gets that date and moves to it. (Search pages give rough dates like "3 days ago", so an
// earlier or nearly equal date is never written over a known one.) Crawled jobs get a description in the describe stage.
export function recordCrawled(db, items, { now = new Date(), bigTech }) {
  const stamp = now.toISOString();
  const exists = db.prepare('SELECT posted_at FROM jobs WHERE url = ?');
  const insert = db.prepare(
    `INSERT INTO jobs (url, ats, board, posting_id, company, title, location, region, workplace, apply_url, posted_at, first_seen, last_seen, status, manual_only, source, search_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'New', ?, ?, ?)`,
  );
  const result = { total: items.length, added: 0, existing: 0 };

  db.exec('BEGIN');
  try {
    for (const item of items) {
      const url = canonicalUrl(item.url);
      const existing = exists.get(url);
      if (existing) {
        result.existing++;
        const was = Date.parse(existing.posted_at ?? '');
        const seen = Date.parse(item.postedAt ?? '');
        if (!Number.isNaN(seen) && (Number.isNaN(was) || seen > was)) {
          db.prepare('UPDATE jobs SET posted_at = ? WHERE url = ?').run(item.postedAt, url);
          postingDateChanged(db, url, existing.posted_at, item.postedAt);
        }
        continue;
      }
      const board = boardOf(url);
      insert.run(
        url, classifyUrl(url)?.ats ?? 'other', board ? boardId(board) : item.source, postingIdOf(url), item.company ?? null, item.title || '(untitled)',
        item.location ?? null, classifyLocation(item.location), item.workplace ?? 'unknown', url, item.postedAt ?? null, stamp, stamp,
        isManualOnly(item.company, board?.slug, bigTech) ? 1 : 0, item.source, item.searchUrl,
      );
      db.prepare('INSERT OR IGNORE INTO job_details (url) VALUES (?)').run(url);
      placeByDate(db, url);
      result.added++;
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return result;
}

// Jobs still waiting for a description. By default only the queue (status New, not manual-only); `all` ignores that.
export function jobsToDescribe(db, { all = false, limit = 50 } = {}) {
  const queue = all ? '' : "AND j.status = 'New' AND j.manual_only = 0";
  return db
    .prepare(
      `SELECT j.url, j.ats, j.title, j.company, j.location, j.posted_at FROM jobs j LEFT JOIN job_details d ON d.url = j.url
       WHERE j.closed_at IS NULL AND (d.description IS NULL OR d.description = '') ${queue} ORDER BY j.first_seen, j.rowid LIMIT ?`,
    )
    .all(limit);
}

// Stores a fetched description (and its text file). Company, location and the posted date are filled in or refined from the
// posting when it has them (a card's "Newark, CA" becomes the API's "Newark, California, United States"); the region is re-checked.
export function saveDescription(db, url, posting, now = new Date()) {
  const current = db.prepare('SELECT company, location, posted_at FROM jobs WHERE url = ?').get(url);
  const location = posting.location ?? current.location;
  db.prepare('UPDATE jobs SET company = ?, location = ?, region = ?, posted_at = ? WHERE url = ?').run(
    current.company ?? posting.company ?? null, location, classifyLocation(location), posting.postedAt ?? current.posted_at, url,
  );
  // The posting's own date. Within a day of what the search page said, it's the same date read exactly; further off, it moves.
  if (posting.postedAt) postingDateChanged(db, url, current.posted_at, posting.postedAt);
  storeDescription(db, url, posting.text, { updatedAt: posting.updatedAt, now });
}

// A job found on one site (LinkedIn) whose application is on another (Workday, Greenhouse...): the application address
// becomes its apply_url and its site type follows it, so the fillers can apply. When that address is already a job in the
// list (found another way), nothing changes: the same job is never queued twice. Returns 'set' | 'duplicate' | 'same'.
export function setApplyUrl(db, url, applyUrl) {
  const apply = canonicalUrl(applyUrl);
  const job = db.prepare('SELECT apply_url FROM jobs WHERE url = ?').get(url);
  if (!job) return 'missing';
  if (job.apply_url === apply) return 'same';
  const other = db.prepare('SELECT url FROM jobs WHERE (url = ? OR apply_url = ?) AND url <> ?').get(apply, apply, url);
  if (other) return 'duplicate';
  db.prepare('UPDATE jobs SET apply_url = ?, ats = ? WHERE url = ?').run(apply, classifyUrl(apply)?.ats ?? 'other', url);
  return 'set';
}

// Jobs from a listing site (LinkedIn) whose Apply link was never read: new in a crawl that stopped early, or found
// before links were read at all. Open, still unapplied jobs only, oldest first.
export function uncheckedApplyLinks(db, source, limit = 200) {
  return db.prepare(`SELECT url FROM jobs WHERE source = ? AND ats = ? AND apply_checked_at IS NULL AND closed_at IS NULL
    AND status IN ('New', 'ReadyToApply', 'NeedsHuman') ORDER BY rowid LIMIT ?`).all(source, source, limit).map((r) => r.url);
}

// The job's Apply link was read (company link saved, already listed, or Easy Apply), so it's never opened for it again.
export function markApplyChecked(db, url, now = new Date()) {
  db.prepare('UPDATE jobs SET apply_checked_at = ? WHERE url = ?').run(now.toISOString(), url);
}

export function saveDescribeError(db, url, message, now = new Date()) {
  db.prepare(
    `INSERT INTO job_details (url, describe_error, described_at) VALUES (?, ?, ?)
     ON CONFLICT(url) DO UPDATE SET describe_error = excluded.describe_error, described_at = excluded.described_at`,
  ).run(url, message, now.toISOString());
}

export function markClosed(db, url, now = new Date()) {
  db.prepare('UPDATE jobs SET closed_at = ? WHERE url = ?').run(now.toISOString(), url);
  db.prepare('UPDATE job_details SET describe_error = NULL WHERE url = ?').run(url);
}

// Company names: Lever and Ashby give none, so each company's real name is read once from a job page and remembered.
export function saveCompanyName(db, ats, board, name, now = new Date()) {
  db.prepare('INSERT OR REPLACE INTO company_names (ats, board, name, fetched_at) VALUES (?, ?, ?, ?)').run(ats, board, name, now.toISOString());
}

// Fills `company` from remembered names, and flags manual_only where the name now matches a special-care company.
export function applyCompanyNames(db, bigTech) {
  db.exec(
    `UPDATE jobs SET company = (SELECT name FROM company_names c WHERE c.ats = jobs.ats AND c.board = jobs.board)
     WHERE company IS NULL AND EXISTS (SELECT 1 FROM company_names c WHERE c.ats = jobs.ats AND c.board = jobs.board)`,
  );
  const rows = db.prepare('SELECT j.url, j.company, j.board FROM jobs j JOIN company_names c ON c.ats = j.ats AND c.board = j.board WHERE j.manual_only = 0').all();
  for (const row of rows) {
    if (isManualOnly(row.company, row.board, bigTech)) db.prepare('UPDATE jobs SET manual_only = 1 WHERE url = ?').run(row.url);
  }
}

// One open job per board whose company name is still unknown (and not remembered), to read the name from.
export function boardsMissingCompany(db) {
  return db.prepare('SELECT ats, board, MIN(url) AS url FROM jobs WHERE company IS NULL AND closed_at IS NULL GROUP BY ats, board').all();
}

// The user's status changes. The crawlers never call this. A job that joins a queue group (a Needs you job set back to
// New, a New job set to ReadyToApply) is placed in it by posting date, like a newly found job.
export function setStatus(db, url, status) {
  const canonical = STATUSES.find((s) => s.toLowerCase() === String(status).toLowerCase());
  if (!canonical) throw new Error(`Status must be one of: ${STATUSES.join(', ')}.`);
  const key = canonicalUrl(url);
  const before = db.prepare('SELECT status FROM jobs WHERE url = ?').get(key);
  if (!before) throw new Error(`No job with the URL ${key}. Copy it from: node src/cli.js jobs`);
  db.prepare('UPDATE jobs SET status = ? WHERE url = ?').run(canonical, key);
  if (before.status !== canonical && QUEUE_STATUSES.includes(canonical)) placeByDate(db, key);
  return canonical;
}

// `queue` = status New and not manual-only: the jobs waiting for you.
export function queryJobs(db, { queue = false, status, manual = false, region, limit = 50 } = {}) {
  const where = ['closed_at IS NULL'];
  const params = [];
  if (queue) where.push("status = 'New'", 'manual_only = 0');
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (manual) where.push('manual_only = 1');
  if (region && region !== 'all') {
    where.push('region = ?');
    params.push(region);
  }
  return db
    .prepare(`SELECT url, board, company, title, location, region, workplace, status, manual_only FROM jobs WHERE ${where.join(' AND ')} ORDER BY first_seen DESC, rowid DESC LIMIT ?`)
    .all(...params, limit);
}
