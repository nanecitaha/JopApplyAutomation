import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyUrl } from './shared/ats.js';
import { canonicalUrl } from './shared/capture.js';
import { boardId, boardOf, platformName, postingIdOf } from './boards.js';
import { matchBigTech } from './bigTech.js';
import { classifyLocation } from './location.js';
import { placeByDate, postingDateChanged, QUEUE_STATUSES } from './queue.js';
import { everyone, forUser, uidOf } from './shared/scoped.js';

export const STATUSES = ['New', 'ReadyToApply', 'Applying', 'Applied', 'NeedsHuman', 'Unconfirmed', 'Skipped'];

// `jobs` is the address book of postings (what and where each is), shared by everyone; each person's own state for a
// posting (status, queue place) is in `user_jobs`. `job_details` holds what the job says. The schema is shared with
// the Python server, so it lives in files both read (docs/multi-user.md).
const DB_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'db');
const SCHEMA = readFileSync(join(DB_DIR, 'schema.sql'), 'utf8');
const USERS = readFileSync(join(DB_DIR, 'users.sql'), 'utf8');
const MIGRATE = readFileSync(join(DB_DIR, 'migrate.sql'), 'utf8');
const QUEUE_FILL = readFileSync(join(DB_DIR, 'queue.sql'), 'utf8');
const ADDED_COLUMNS = JSON.parse(readFileSync(join(DB_DIR, 'added-columns.json'), 'utf8')).columns;

// Columns added after their table was first made (db/added-columns.json; store.py adds the same ones).
function addColumns(db) {
  for (const [table, column, kind] of ADDED_COLUMNS) {
    const have = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!have.length || have.includes(column)) continue;
    try {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${kind}`);
    } catch (e) {
      if (!/duplicate column/i.test(e.message)) throw e; // the server added it a moment ago
    }
  }
}

// db/migrate.sql, then queue.sql (which gives every job without a queue position its place), for every person. The
// server does the same in store.py.
function migrate(db) {
  addColumns(db);
  db.exec(MIGRATE);
  db.exec(QUEUE_FILL);
}

// A database made by the one-person app: settings has no user_id, or jobs still holds a status. Never changed here.
function isLegacy(db) {
  const columns = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  const settings = columns('settings');
  return (settings.length > 0 && !settings.includes('user_id')) || columns('jobs').includes('status');
}

// node:sqlite prints an experimental-feature warning when loaded, so only the commands that need it import it.
export async function openDb(path) {
  const { DatabaseSync } = await import('node:sqlite');
  const inMemory = path === ':memory:';
  if (!inMemory) mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.dataDir = inMemory ? null : dirname(path); // where description text files go
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000'); // the Python server uses this file too
  if (isLegacy(db)) {
    db.close();
    throw new Error(`${path} is still in the one-person shape. Back it up, then run: python -m server.multi_user_migrate --db PATH --admin-name NAME --admin-email EMAIL`);
  }
  db.exec(SCHEMA);
  db.exec(USERS);
  migrate(db);
  return db;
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

// Each person's saved search pages for the crawler: a label, the URL (the search terms are in it) and how many postings
// to log per run.
export function listSearches(db) {
  return db.prepare('SELECT id, label, url, max_jobs AS maxJobs, created_at AS createdAt, last_run_at AS lastRunAt FROM saved_searches WHERE user_id = ? ORDER BY id').all(uidOf(db));
}

export function saveSearch(db, { id, label, url, maxJobs }, now = new Date()) {
  try {
    if (id) {
      if (!Number(db.prepare('UPDATE saved_searches SET label = ?, url = ?, max_jobs = ? WHERE user_id = ? AND id = ?').run(label, url, maxJobs, uidOf(db), id).changes)) throw new Error('No such saved search.');
      return id;
    }
    return Number(db.prepare('INSERT INTO saved_searches (user_id, label, url, max_jobs, created_at) VALUES (?, ?, ?, ?, ?)').run(uidOf(db), label, url, maxJobs, now.toISOString()).lastInsertRowid);
  } catch (e) {
    if (/UNIQUE/.test(e.message)) throw new Error('That search URL is already saved.');
    throw e;
  }
}

export function deleteSearch(db, id) {
  return Number(db.prepare('DELETE FROM saved_searches WHERE user_id = ? AND id = ?').run(uidOf(db), id).changes);
}

export function touchSearches(db, ids, now = new Date()) {
  const touch = db.prepare('UPDATE saved_searches SET last_run_at = ? WHERE user_id = ? AND id = ?');
  for (const id of ids) touch.run(now.toISOString(), uidOf(db), id);
}

// A run of one of the person's searches (search_runs): started, then finished with what it found.
export function startSearchRun(db, { searchId = null, sites = null, query = null }, now = new Date()) {
  return Number(db.prepare('INSERT INTO search_runs (user_id, search_id, sites, query, started_at) VALUES (?, ?, ?, ?, ?)')
    .run(uidOf(db), searchId, sites, query, now.toISOString()).lastInsertRowid);
}

export function finishSearchRun(db, id, { found = 0, newJobs = 0, newPostings = 0, status = 'ok', error = null }, now = new Date()) {
  const run = db.prepare('SELECT started_at FROM search_runs WHERE user_id = ? AND id = ?').get(uidOf(db), id);
  if (!run) return;
  db.prepare(`UPDATE search_runs SET ended_at = ?, seconds = ?, jobs_found = ?, new_jobs = ?, new_postings = ?, status = ?, error = ?
    WHERE user_id = ? AND id = ?`).run(now.toISOString(), (now - new Date(run.started_at)) / 1000, found, newJobs, newPostings, status, error, uidOf(db), id);
}

export function recordPollFailure(db, board, message, now = new Date()) {
  db.prepare('UPDATE boards SET last_polled = ?, last_status = ? WHERE ats = ? AND region = ? AND slug = ?').run(now.toISOString(), `error: ${message}`, board.ats, board.region, board.slug);
}

// Jobs at your special-care companies are flagged manual_only: logged, never queued. Advisory; the status is untouched.
export function isManualOnly(company, slug, bigTech) {
  return Boolean(matchBigTech(company ?? String(slug ?? '').replace(/[-_:]+/g, ' '), bigTech));
}

// Adds a posting to this person's list (status New) unless they have it; places it in their queue. Returns whether it
// was new to them.
function addToList(db, url, { manualOnly = 0, source = null, searchUrl = null, stamp }) {
  const added = Number(db.prepare(`INSERT OR IGNORE INTO user_jobs (user_id, url, status, manual_only, source, search_url, added_at, updated_at)
    VALUES (?, ?, 'New', ?, ?, ?, ?, ?)`).run(uidOf(db), url, manualOnly, source, searchUrl, stamp, stamp).changes);
  if (added) placeByDate(db, url);
  return Boolean(added);
}

// Writes one successful poll of a board. Boards are shared, so a new posting goes into every approved person's list
// as "New". Postings already known are updated in place and nobody's status is EVER written here, so a job someone
// marked Applied stays Applied however often it is seen again. Postings that disappeared from the board are closed.
export function recordPoll(db, board, jobs, { now = new Date(), bigTech, people = everyone(db) }) {
  const stamp = now.toISOString();
  const known = db.prepare('SELECT company, posted_at FROM jobs WHERE url = ?');
  const insert = db.prepare(
    `INSERT INTO jobs (url, ats, board, posting_id, company, title, location, region, workplace, apply_url, posted_at, first_seen, last_seen)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const update = db.prepare(
    `UPDATE jobs SET apply_url = ?, company = COALESCE(?, company), title = ?, location = ?, region = ?, workplace = ?,
       posted_at = COALESCE(?, posted_at), last_seen = ?, closed_at = NULL WHERE url = ?`,
  );
  const flag = db.prepare('UPDATE user_jobs /* every person */ SET manual_only = ? WHERE url = ?');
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
        update.run(job.applyUrl, job.company, job.title, job.location, region, job.workplace, job.postedAt, stamp, url);
        flag.run(manualOnly, url);
        if (job.postedAt) postingDateChanged(db, url, existing.posted_at, job.postedAt); // reposted: it moves by its new date
      } else {
        insert.run(url, job.ats, job.board, job.externalId ?? postingIdOf(url), job.company, job.title, job.location, region, job.workplace, job.applyUrl, job.postedAt, stamp, stamp);
        db.prepare('INSERT OR IGNORE INTO job_details (url) VALUES (?)').run(url);
        for (const person of people) addToList(forUser(db, person), url, { manualOnly, stamp });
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

// Logs jobs a person's search found (a site crawler, or links they added). A posting new to the database is added;
// either way it goes into this person's list as "New" if they don't have it, placed in their queue by posting date.
// A posting already known keeps its details, except when the site now shows it posted more than a day later than we
// had: it was reposted, so it gets that date and moves to it for everyone who has it. (Search pages give rough dates
// like "3 days ago", so an earlier or nearly equal date is never written over a known one.) Crawled jobs get a
// description in the describe stage. added: new to this person; existing: they had it; newPostings: new to the database.
export function recordCrawled(db, items, { now = new Date(), bigTech }) {
  uidOf(db);
  const stamp = now.toISOString();
  const exists = db.prepare('SELECT posted_at FROM jobs WHERE url = ?');
  const insert = db.prepare(
    `INSERT INTO jobs (url, ats, board, posting_id, company, title, location, region, workplace, apply_url, posted_at, first_seen, last_seen)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const result = { total: items.length, added: 0, existing: 0, newPostings: 0 };

  db.exec('BEGIN');
  try {
    for (const item of items) {
      const url = canonicalUrl(item.url);
      const existing = exists.get(url);
      const board = boardOf(url);
      const manualOnly = isManualOnly(item.company, board?.slug, bigTech) ? 1 : 0;
      if (existing) {
        const was = Date.parse(existing.posted_at ?? '');
        const seen = Date.parse(item.postedAt ?? '');
        if (!Number.isNaN(seen) && (Number.isNaN(was) || seen > was)) {
          db.prepare('UPDATE jobs SET posted_at = ? WHERE url = ?').run(item.postedAt, url);
          postingDateChanged(db, url, existing.posted_at, item.postedAt);
        }
      } else {
        insert.run(
          url, classifyUrl(url)?.ats ?? 'other', board ? boardId(board) : item.source, postingIdOf(url), item.company ?? null, item.title || '(untitled)',
          item.location ?? null, classifyLocation(item.location), item.workplace ?? 'unknown', url, item.postedAt ?? null, stamp, stamp,
        );
        db.prepare('INSERT OR IGNORE INTO job_details (url) VALUES (?)').run(url);
        result.newPostings++;
      }
      if (addToList(db, url, { manualOnly, source: item.source, searchUrl: item.searchUrl, stamp })) result.added++;
      else result.existing++;
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return result;
}

// Jobs still waiting for a description (descriptions are shared). By default only postings in someone's queue (New,
// not manual-only); `all` ignores that.
// The VPS describes jobs in admins' lists only: everyone else's Smart Filler reads their postings (extCrawl.js).
export function jobsToDescribe(db, { all = false, limit = 50 } = {}) {
  const queue = `AND EXISTS (SELECT 1 FROM user_jobs u /* every person */ WHERE u.url = j.url ${all ? '' : "AND u.status = 'New' AND u.manual_only = 0"}
    AND u.user_id IN (SELECT id FROM users WHERE role = 'admin' AND status = 'approved'))`;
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
  return db.prepare(`SELECT j.url FROM jobs j WHERE j.ats = ? AND j.apply_checked_at IS NULL AND j.closed_at IS NULL
    AND EXISTS (SELECT 1 FROM user_jobs u /* every person */ WHERE u.url = j.url AND u.source = ? AND u.status IN ('New', 'ReadyToApply', 'NeedsHuman')
      AND u.user_id IN (SELECT id FROM users WHERE role = 'admin' AND status = 'approved'))
    ORDER BY j.rowid LIMIT ?`).all(source, source, limit).map((r) => r.url);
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
  const rows = db.prepare(`SELECT j.url, j.company, j.board FROM jobs j JOIN company_names c ON c.ats = j.ats AND c.board = j.board
    WHERE EXISTS (SELECT 1 FROM user_jobs u /* every person */ WHERE u.url = j.url AND u.manual_only = 0)`).all();
  for (const row of rows) {
    if (isManualOnly(row.company, row.board, bigTech)) db.prepare('UPDATE user_jobs /* every person */ SET manual_only = 1 WHERE url = ?').run(row.url);
  }
}

// One open job per board whose company name is still unknown (and not remembered), to read the name from.
export function boardsMissingCompany(db) {
  return db.prepare('SELECT ats, board, MIN(url) AS url FROM jobs WHERE company IS NULL AND closed_at IS NULL GROUP BY ats, board').all();
}

// The person's own status changes. The crawlers never call this. A job that joins a queue group (a Needs you job set
// back to New, a New job set to ReadyToApply) is placed in it by posting date, like a newly found job.
export function setStatus(db, url, status) {
  const canonical = STATUSES.find((s) => s.toLowerCase() === String(status).toLowerCase());
  if (!canonical) throw new Error(`Status must be one of: ${STATUSES.join(', ')}.`);
  const key = canonicalUrl(url);
  const before = db.prepare('SELECT status FROM user_jobs WHERE user_id = ? AND url = ?').get(uidOf(db), key);
  if (!before) throw new Error(`No job with the URL ${key}. Copy it from: node src/cli.js jobs`);
  db.prepare('UPDATE user_jobs SET status = ?, updated_at = ? WHERE user_id = ? AND url = ?').run(canonical, new Date().toISOString(), uidOf(db), key);
  if (before.status !== canonical && QUEUE_STATUSES.includes(canonical)) placeByDate(db, key);
  return canonical;
}

// Takes jobs off this person's list of jobs to apply to: they become Skipped, so batches never pick them and a later
// search or board poll doesn't add them again (a job is added only once per person). It can be set back to New any
// time. urls: these jobs, whatever their status but Applying or Applied (a job being applied to, or one already applied
// to, stays as it is); no urls: the whole queue (New and ReadyToApply). Returns how many changed.
export function skipJobs(db, urls = null, now = new Date()) {
  const me = uidOf(db);
  const stamp = now.toISOString();
  if (urls === null) {
    const marks = QUEUE_STATUSES.map(() => '?').join(', ');
    return Number(db.prepare(`UPDATE user_jobs SET status = 'Skipped', updated_at = ? WHERE user_id = ? AND status IN (${marks})`)
      .run(stamp, me, ...QUEUE_STATUSES).changes);
  }
  const one = db.prepare("UPDATE user_jobs SET status = 'Skipped', updated_at = ? WHERE user_id = ? AND url = ? AND status NOT IN ('Applying', 'Applied', 'Skipped')");
  let changed = 0;
  db.exec('BEGIN');
  try {
    for (const url of new Set(urls.map((u) => canonicalUrl(String(u))))) changed += Number(one.run(stamp, me, url).changes);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return changed;
}

// `queue` = status New and not manual-only: the jobs waiting for this person.
export function queryJobs(db, { queue = false, status, manual = false, region, limit = 50 } = {}) {
  const where = ['j.closed_at IS NULL'];
  const params = [];
  if (queue) where.push("u.status = 'New'", 'u.manual_only = 0');
  if (status) {
    where.push('u.status = ?');
    params.push(status);
  }
  if (manual) where.push('u.manual_only = 1');
  if (region && region !== 'all') {
    where.push('j.region = ?');
    params.push(region);
  }
  return db
    .prepare(`SELECT j.url, j.board, j.company, j.title, j.location, j.region, j.workplace, u.status, u.manual_only FROM user_jobs u JOIN jobs j ON j.url = u.url
      WHERE u.user_id = ? AND ${where.join(' AND ')} ORDER BY j.first_seen DESC, j.rowid DESC LIMIT ?`)
    .all(uidOf(db), ...params, limit);
}
