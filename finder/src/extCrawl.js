// Searches that run in a person's own Chrome, in Smart Filler (docs/phase-2-extension.md, section 4). The extension
// reads the pages and the public board lists; this decides what it may run, keeps the rules, and saves what it found
// for that person only. Reached through the gateway's /ext/crawl/* (it proves who the person is), never from a page.
import { boardId, boardOf, boardsFromUrls, postingIdOf } from './boards.js';
import { finishSearchRun, isManualOnly, listSearches, markApplyChecked, markClosed, recordCrawled, saveDescribeError, saveDescription, setApplyUrl } from './db.js';
import { findCrawler } from './crawlers/index.js';
import { isListing } from './crawlers/hiringcafe.js';
import { saveSiteAccount, siteAccount } from './siteAccounts.js';
import { classifyLocation } from './location.js';
import { placeByDate, postingDateChanged } from './queue.js';
import { canonicalUrl } from './shared/capture.js';
import { uidOf } from './shared/scoped.js';

// The rules for everyone but admins (admins have none).
export const RULES = {
  perSource: 50,        // new jobs from one search or one board
  perCrawl: 4,          // searches or boards back to back in one crawl
  crawlJobs: 200,       // new jobs in one crawl
  crawlOpenMs: 2 * 3600_000, // a crawl's later searches must start within this of its first
  gapMs: 6 * 3600_000,  // between the end of a crawl and the next one
  maxOpen: 500,         // open jobs (New, ReadyToApply) that stop crawling until some are applied to
};
const OPEN = "('New', 'ReadyToApply')";
const KINDS = new Set(['crawl', 'searches', 'findJobs', 'discover']);
const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const when = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

const isAdmin = (me) => me.role === 'admin';

// May this person start a new crawl now? { ok } or { ok: false, rule, message, until }.
export function crawlAllowed(my, me, now = new Date()) {
  if (isAdmin(me)) return { ok: true };
  const uid = uidOf(my);
  const open = my.prepare(`SELECT COUNT(*) AS n FROM user_jobs WHERE user_id = ? AND status IN ${OPEN}`).get(uid).n;
  if (open >= RULES.maxOpen) {
    return { ok: false, rule: 'open', message: `You have ${open} jobs waiting. Apply to some before searching again (searching opens below ${RULES.maxOpen}).` };
  }
  const last = lastCrawl(my);
  if (!last) return { ok: true };
  const ended = Date.parse(last.ended ?? last.started);
  if (now - ended < RULES.gapMs) {
    return { ok: false, rule: 'gap', until: new Date(ended + RULES.gapMs).toISOString(),
      message: `Your next search can start at ${when(ended + RULES.gapMs)} (6 hours after the last one). Start applying meanwhile.` };
  }
  const applied = my.prepare('SELECT COUNT(*) AS n FROM applications WHERE user_id = ? AND started_at > ?').get(uid, new Date(ended).toISOString()).n;
  if (!applied) return { ok: false, rule: 'apply', message: 'Start applying to the jobs you found before searching again.' };
  return { ok: true };
}

// The person's most recent crawl in Smart Filler: its first run's id, when it started and when its last run ended.
function lastCrawl(my) {
  return my.prepare(`SELECT crawl_id AS id, MIN(started_at) AS started, MAX(COALESCE(ended_at, started_at)) AS ended, COUNT(*) AS runs,
      SUM(new_jobs) AS added FROM search_runs WHERE user_id = ? AND via = 'extension' AND crawl_id IS NOT NULL
      GROUP BY crawl_id ORDER BY crawl_id DESC LIMIT 1`).get(uidOf(my)) ?? null;
}

function crawlOf(my, id) {
  return my.prepare(`SELECT crawl_id AS id, MIN(started_at) AS started, COUNT(*) AS runs, COALESCE(SUM(new_jobs), 0) AS added
    FROM search_runs WHERE user_id = ? AND via = 'extension' AND crawl_id = ? GROUP BY crawl_id`).get(uidOf(my), id) ?? null;
}

function runOf(my, id) {
  const run = my.prepare("SELECT * FROM search_runs WHERE user_id = ? AND id = ? AND via = 'extension'").get(uidOf(my), Number(id));
  if (!run) throw fail(404, 'No such search run.');
  return run;
}

// How many more new jobs this run may add: 50 per source and what is left of the crawl's 200 (admins: the search's own
// Max jobs, else 200, and no crawl limit).
function allowance(my, me, run) {
  if (isAdmin(me)) return Math.max(0, (run.max_new ?? 200) - run.new_jobs);
  const crawl = crawlOf(my, run.crawl_id);
  return Math.max(0, Math.min(RULES.perSource - run.new_jobs, RULES.crawlJobs - (crawl?.added ?? 0)));
}

// ---------- the person's boards ----------

// The boards a person's Smart Filler reads. Someone new starts with the admin's list (all boards), once.
export function followedBoards(my, now = new Date()) {
  const uid = uidOf(my);
  const seeded = my.prepare("SELECT 1 FROM settings WHERE user_id = ? AND key = 'boards_seeded'").get(uid);
  if (!seeded) {
    my.prepare('INSERT OR IGNORE INTO user_boards (user_id, ats, region, slug, added_at) SELECT ?, ats, region, slug, ? FROM boards').run(uid, now.toISOString());
    my.prepare("INSERT OR REPLACE INTO settings (user_id, key, value) VALUES (?, 'boards_seeded', 'true')").run(uid);
  }
  // A person's own boards stay theirs: they aren't added to the shared list the server polls for admins.
  return my.prepare(`SELECT u.ats, u.region, u.slug, b.first_seen, b.last_polled, b.last_status, b.job_count FROM user_boards u
    LEFT JOIN boards b ON b.ats = u.ats AND b.region = u.region AND b.slug = u.slug WHERE u.user_id = ? ORDER BY u.ats, u.slug`).all(uid);
}

export function followBoard(my, url, now = new Date()) {
  const { boards } = boardsFromUrls([url]);
  if (!boards.length) throw fail(400, 'Not a supported board URL. Supported: Greenhouse (boards.greenhouse.io/company), Lever (jobs.lever.co/company), Ashby (jobs.ashbyhq.com/company).');
  followedBoards(my, now);
  let added = 0;
  for (const b of boards) {
    added += Number(my.prepare('INSERT OR IGNORE INTO user_boards (user_id, ats, region, slug, added_at) VALUES (?, ?, ?, ?, ?)')
      .run(uidOf(my), b.ats, b.region, b.slug, now.toISOString()).changes);
  }
  return added;
}

export function unfollowBoard(my, { ats, region = '', slug }) {
  followedBoards(my);
  return Number(my.prepare('DELETE FROM user_boards WHERE user_id = ? AND ats = ? AND region = ? AND slug = ?').run(uidOf(my), ats, region ?? '', slug).changes);
}

// One board's jobs, read by a person's Smart Filler: the shared postings are written (new ones added, known ones
// refreshed), and up to `limit` that aren't in this person's list yet are added to it. Nobody else's list changes.
// A big board comes in parts; with the last part (closeBefore: when the run started), postings the board no longer
// lists are closed. Returns { total, added, closed, newPostings }.
export function recordBoardFor(my, board, jobs, { limit, bigTech, now = new Date(), closeBefore = null }) {
  const uid = uidOf(my);
  const stamp = now.toISOString();
  const known = my.prepare('SELECT company, posted_at FROM jobs WHERE url = ?');
  const mine = my.prepare('SELECT 1 FROM user_jobs WHERE user_id = ? AND url = ?');
  const insert = my.prepare(`INSERT INTO jobs (url, ats, board, posting_id, company, title, location, region, workplace, apply_url, posted_at, first_seen, last_seen)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const update = my.prepare(`UPDATE jobs SET apply_url = ?, company = COALESCE(?, company), title = ?, location = ?, region = ?, workplace = ?,
    posted_at = COALESCE(?, posted_at), last_seen = ?, closed_at = NULL WHERE url = ?`);
  const addMine = my.prepare(`INSERT OR IGNORE INTO user_jobs (user_id, url, status, manual_only, source, added_at, updated_at)
    VALUES (?, ?, 'New', ?, 'board', ?, ?)`);
  const text = my.prepare('SELECT description FROM job_details WHERE url = ?');
  const result = { total: jobs.length, added: 0, closed: 0, newPostings: 0 };
  my.exec('BEGIN');
  try {
    for (const job of jobs) {
      const url = canonicalUrl(job.url);
      const existing = known.get(url);
      const region = classifyLocation(job.location, { country: job.country });
      const manualOnly = isManualOnly(job.company ?? existing?.company, job.slug ?? board.slug, bigTech) ? 1 : 0;
      if (existing) {
        update.run(job.applyUrl ?? url, job.company ?? null, job.title || '(untitled)', job.location ?? null, region, job.workplace ?? 'unknown', job.postedAt ?? null, stamp, url);
        if (job.postedAt) postingDateChanged(my, url, existing.posted_at, job.postedAt);
      } else {
        insert.run(url, board.ats, boardId(board), job.externalId ?? postingIdOf(url), job.company ?? null, job.title || '(untitled)', job.location ?? null,
          region, job.workplace ?? 'unknown', job.applyUrl ?? url, job.postedAt ?? null, stamp, stamp);
        my.prepare('INSERT OR IGNORE INTO job_details (url) VALUES (?)').run(url);
        result.newPostings++;
      }
      if (job.text && text.get(url)?.description !== job.text) {
        my.prepare(`INSERT INTO job_details (url, description, described_at, describe_error, updated_at) VALUES (?, ?, ?, NULL, ?)
          ON CONFLICT(url) DO UPDATE SET description = excluded.description, described_at = excluded.described_at, describe_error = NULL,
            updated_at = COALESCE(excluded.updated_at, job_details.updated_at)`).run(url, job.text, stamp, job.updatedAt ?? null);
      }
      if (result.added < limit && !mine.get(uid, url) && Number(addMine.run(uid, url, manualOnly, stamp, stamp).changes)) {
        placeByDate(my, url);
        result.added++;
      }
    }
    if (closeBefore) {
      result.closed = Number(my.prepare('UPDATE jobs SET closed_at = ? WHERE ats = ? AND board = ? AND closed_at IS NULL AND last_seen < ?')
        .run(stamp, board.ats, boardId(board), closeBefore).changes);
      const open = my.prepare('SELECT COUNT(*) AS n FROM jobs WHERE ats = ? AND board = ? AND closed_at IS NULL').get(board.ats, boardId(board)).n;
      my.prepare('UPDATE boards SET last_polled = ?, last_status = ?, job_count = ? WHERE ats = ? AND region = ? AND slug = ?')
        .run(stamp, 'ok', open, board.ats, board.region ?? '', board.slug);
    }
    my.exec('COMMIT');
  } catch (e) {
    my.exec('ROLLBACK');
    throw e;
  }
  return result;
}

// ---------- what the website asks the extension to run ----------

// "Search now" or "Find jobs" pressed on the website, for this person's Smart Filler. Refused at once when a rule says no.
export function askExtension(my, me, task, body = {}, now = new Date()) {
  if (!KINDS.has(task)) throw fail(400, `Smart Filler can't run "${task}".`);
  const allowed = crawlAllowed(my, me, now);
  if (!allowed.ok) throw fail(409, allowed.message, { rule: allowed.rule, until: allowed.until });
  let detail = {};
  if (task === 'crawl') {
    const search = body.searchId ? listSearches(my).find((s) => s.id === Number(body.searchId)) : null;
    if (body.searchId && !search) throw fail(404, 'No such saved search.');
    const url = search?.url ?? String(body.url ?? '');
    try {
      if (!findCrawler(url)) throw new Error();
    } catch {
      throw fail(400, 'Smart Filler can search LinkedIn, HiringCafe and the Greenhouse candidate portal. Paste one of their search URLs.');
    }
    detail = { url, searchId: search?.id ?? null, maxJobs: Number(body.maxJobs) || search?.maxJobs || null };
  } else if (task === 'searches' && Array.isArray(body.ids)) {
    detail = { ids: body.ids.map(Number) };
  }
  // One waiting request is enough: a new one replaces what wasn't taken yet.
  my.prepare('DELETE FROM extension_requests WHERE user_id = ? AND taken_at IS NULL').run(uidOf(my));
  const id = Number(my.prepare('INSERT INTO extension_requests (user_id, kind, detail, asked_at) VALUES (?, ?, ?, ?)')
    .run(uidOf(my), task, JSON.stringify(detail), now.toISOString()).lastInsertRowid);
  // Nothing runs it until Smart Filler is in their Chrome and signed in: say so instead of "sent".
  if (!signedInChromes(my)) {
    return { queued: true, id, setup: true,
      message: 'Saved, but Smart Filler isn\'t in your Chrome yet, so nothing can run it. Get it from the Smart Filler page (top menu), add it to Chrome and sign in once: then this search starts by itself.' };
  }
  return { queued: true, id, message: 'Sent to Smart Filler in your Chrome. Keep Chrome open: the jobs show up here as it finds them.' };
}

const signedInChromes = (my) => my.prepare('SELECT COUNT(*) AS n FROM user_devices WHERE user_id = ? AND signed_in_at IS NOT NULL AND removed_at IS NULL').get(uidOf(my)).n;

// For the website: what Smart Filler was asked and what its recent runs did.
export function extensionStatus(my) {
  const uid = uidOf(my);
  const waiting = my.prepare('SELECT id, kind, asked_at AS askedAt FROM extension_requests WHERE user_id = ? AND taken_at IS NULL ORDER BY id DESC LIMIT 1').get(uid) ?? null;
  const runs = my.prepare(`SELECT id, sites, query, started_at AS startedAt, ended_at AS endedAt, jobs_found AS found, new_jobs AS added, status, error
    FROM search_runs WHERE user_id = ? AND via = 'extension' ORDER BY id DESC LIMIT 6`).all(uid);
  const devices = my.prepare('SELECT COUNT(*) AS n FROM user_devices WHERE user_id = ? AND signed_in_at IS NOT NULL AND removed_at IS NULL').get(uid).n;
  return { waiting, runs, devices };
}

// ---------- Smart Filler's settings, kept on the website (docs/phase-2-extension.md, step 6) ----------

// The same names and defaults as the panel's own (filler/panel/panel.js DEFAULTS). The fixed resume file stays in the
// person's Chrome: it is a file on their computer.
// siteAccounts / accountEmail: job-site accounts made and signed in to by Smart Filler (docs/site-accounts.md), on
// unless the person turned them off.
export const FILLER_DEFAULTS = { resumeMode: 'tailor', tailorTimeout: 180, threshold: 0.6, autoRun: false, displayResumePath: false, useAi: true, autoDelay: 15,
  siteAccounts: true, accountEmail: '' };

// Job-site accounts were off by default until 2026-11-23, and every Save wrote every box, so a saved "off" from before
// then wasn't a choice. Such settings are switched on once (the owner's decision, work/20261123-workday-account-creator);
// this marker in the stored settings says it was done, so an "off" saved since sticks.
const SWITCHED_ON = 'siteAccountsOn';
const storeFiller = (my, settings) => my.prepare("INSERT INTO settings (user_id, key, value) VALUES (?, 'smart_filler', ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value")
  .run(uidOf(my), JSON.stringify({ ...settings, [SWITCHED_ON]: 1 }));

export function readFillerSettings(my) {
  const row = my.prepare("SELECT value FROM settings WHERE user_id = ? AND key = 'smart_filler'").get(uidOf(my));
  let stored = {};
  try { stored = row ? JSON.parse(row.value) : {}; } catch { stored = {}; }
  if (row && !stored[SWITCHED_ON]) {
    stored = { ...stored, siteAccounts: true };
    storeFiller(my, stored);
  }
  const { [SWITCHED_ON]: _, ...settings } = { ...FILLER_DEFAULTS, ...stored };
  return settings;
}

export function saveFillerSettings(my, body) {
  const s = readFillerSettings(my);
  const number = (v, min, max, name) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw fail(400, `${name} must be from ${min} to ${max}.`);
    return n;
  };
  if ('resumeMode' in body) {
    if (!['tailor', 'fixed', 'off'].includes(body.resumeMode)) throw fail(400, 'Resume source must be tailor, fixed or off.');
    s.resumeMode = body.resumeMode;
  }
  if ('tailorTimeout' in body) s.tailorTimeout = Math.round(number(body.tailorTimeout, 10, 600, 'Tailor timeout'));
  if ('threshold' in body) s.threshold = number(body.threshold, 0.4, 0.95, 'Match threshold');
  if ('autoDelay' in body) s.autoDelay = Math.round(number(body.autoDelay, 1, 600, 'Pause between Auto jobs'));
  for (const k of ['autoRun', 'displayResumePath', 'useAi', 'siteAccounts']) if (k in body) s[k] = Boolean(body[k]);
  if ('accountEmail' in body) {
    const email = String(body.accountEmail ?? '').trim();
    if (email && !/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(email)) throw fail(400, 'The email for job-site accounts doesn\'t look like an email address.');
    s.accountEmail = email;
  }
  storeFiller(my, s);
  return s;
}

// ---------- the extension's own paths (through the gateway's /ext/crawl/*) ----------

const MAX_ITEMS = 500;
const list = (value, name) => {
  if (!Array.isArray(value)) throw fail(400, `${name} must be a list.`);
  if (value.length > MAX_ITEMS) throw fail(413, `At most ${MAX_ITEMS} ${name} at a time.`);
  return value;
};
const mineOnly = (my, url) => my.prepare('SELECT 1 FROM user_jobs WHERE user_id = ? AND url = ?').get(uidOf(my), url);

export function extensionRoutes({ bigTech, now = () => new Date(), accountsKey = null }) {
  const bt = () => (typeof bigTech === 'function' ? bigTech() : bigTech);
  const key = () => {
    const k = typeof accountsKey === 'function' ? accountsKey() : accountsKey;
    if (!k) throw fail(503, 'Job-site accounts aren\'t set up on this server.');
    return k;
  };
  return {
    // Job-site accounts (docs/site-accounts.md): this person's account on one site, for their own Smart Filler only.
    'GET /ext/accounts/site': ({ my, query }) => siteAccount(my, key(), readFillerSettings(my), query.get('site')),
    'POST /ext/accounts/save': ({ my, body }) => saveSiteAccount(my, key(), readFillerSettings(my), body, now()),
    // What this person's Smart Filler should know before it runs: their searches and boards, and whether it may.
    'GET /ext/crawl/plan': ({ my, me }) => ({
      admin: isAdmin(me),
      rules: isAdmin(me) ? null : RULES,
      allowed: crawlAllowed(my, me, now()),
      searches: listSearches(my).filter((s) => { try { return Boolean(findCrawler(s.url)); } catch { return false; } }),
      boards: followedBoards(my, now()).map((b) => ({ ats: b.ats, region: b.region, slug: b.slug })),
    }),
    'GET /ext/crawl/settings': ({ my }) => readFillerSettings(my),
    'GET /ext/crawl/requests': ({ my }) => my.prepare('SELECT id, kind, detail, asked_at AS askedAt FROM extension_requests WHERE user_id = ? AND taken_at IS NULL ORDER BY id')
      .all(uidOf(my)).map((r) => ({ ...r, detail: JSON.parse(r.detail || '{}') })),
    'POST /ext/crawl/requests/taken': ({ my, body }) => {
      const taken = Number(my.prepare('UPDATE extension_requests SET taken_at = ?, device = ? WHERE user_id = ? AND id = ? AND taken_at IS NULL')
        .run(now().toISOString(), String(body.device ?? '').slice(0, 64) || null, uidOf(my), Number(body.id)).changes);
      if (!taken) throw fail(409, 'Another Chrome took it already.');
      return { ok: true };
    },
    // One search or board, inside a crawl. The first of a crawl checks the rules; later ones join it (crawl: its id).
    'POST /ext/crawl/run/start': ({ my, me, body }) => {
      const kind = body.kind === 'board' ? 'board' : 'search';
      let crawlId = body.crawl ? Number(body.crawl) : null;
      if (crawlId) {
        const crawl = crawlOf(my, crawlId);
        if (!crawl) throw fail(404, 'No such crawl.');
        if (!isAdmin(me)) {
          if (crawl.runs >= RULES.perCrawl) throw fail(409, `A crawl is at most ${RULES.perCrawl} searches or boards. Start applying, then search again later.`, { rule: 'perCrawl' });
          if (crawl.added >= RULES.crawlJobs) throw fail(409, `This crawl found ${RULES.crawlJobs} new jobs, the most for one crawl.`, { rule: 'crawlJobs' });
          if (now() - Date.parse(crawl.started) > RULES.crawlOpenMs) throw fail(409, 'That crawl is over. Start a new one later.', { rule: 'perCrawl' });
        }
      } else {
        const allowed = crawlAllowed(my, me, now());
        if (!allowed.ok) throw fail(409, allowed.message, { rule: allowed.rule, until: allowed.until });
      }
      let sites, query, searchId = null, maxNew = 200;
      if (kind === 'board') {
        const b = body.board ?? {};
        const board = followedBoards(my, now()).find((x) => x.ats === b.ats && x.region === (b.region ?? '') && x.slug === b.slug);
        if (!board) throw fail(404, 'That board is not one of yours.');
        sites = `${board.ats} board`;
        query = `${board.ats}/${boardId(board)}`;
      } else {
        const search = body.searchId ? listSearches(my).find((s) => s.id === Number(body.searchId)) : null;
        if (body.searchId && !search) throw fail(404, 'No such saved search.');
        query = search?.url ?? String(body.url ?? '');
        let crawler = null;
        try { crawler = findCrawler(query); } catch { /* below */ }
        if (!crawler) throw fail(400, 'Smart Filler can search LinkedIn, HiringCafe and the Greenhouse candidate portal.');
        sites = crawler.name;
        searchId = search?.id ?? null;
        maxNew = Number(body.maxJobs) || search?.maxJobs || 200;
      }
      const stamp = now().toISOString();
      const id = Number(my.prepare(`INSERT INTO search_runs (user_id, search_id, sites, query, started_at, via, device, crawl_id)
        VALUES (?, ?, ?, ?, ?, 'extension', ?, ?)`).run(uidOf(my), searchId, sites, query, stamp, String(body.device ?? '').slice(0, 64) || null, crawlId).lastInsertRowid);
      if (!crawlId) {
        crawlId = id;
        my.prepare('UPDATE search_runs SET crawl_id = ? WHERE user_id = ? AND id = ?').run(id, uidOf(my), id);
      }
      if (searchId) my.prepare('UPDATE saved_searches SET last_run_at = ? WHERE user_id = ? AND id = ?').run(stamp, uidOf(my), searchId);
      const run = { ...runOf(my, id), max_new: maxNew };
      runMax.set(id, maxNew);
      return { runId: id, crawl: crawlId, maxNew: allowance(my, me, run) };
    },
    // Jobs a search page showed (as the page's own code read them). Saved like a crawl on the VPS, up to what's left.
    'POST /ext/crawl/jobs': ({ my, me, body }) => {
      const run = { ...runOf(my, body.runId), max_new: runMax.get(Number(body.runId)) ?? 200 };
      const crawler = findCrawler(run.query);
      const at = now();
      const items = list(body.jobs, 'jobs').filter((j) => j && typeof j.url === 'string' && /^https:\/\//.test(j.url))
        .map((j) => ({ company: null, location: null, ...(crawler.normalize ? crawler.normalize(j, at) : j), source: crawler.source, searchUrl: run.query }));
      const left = allowance(my, me, run);
      const fresh = [];
      const known = [];
      for (const item of items) (mineOnly(my, canonicalUrl(item.url)) ? known : fresh).push(item);
      const kept = [...known, ...fresh.slice(0, left)];
      const result = recordCrawled(my, kept, { bigTech: bt(), now: at });
      my.prepare('UPDATE search_runs SET jobs_found = jobs_found + ?, new_jobs = new_jobs + ?, new_postings = new_postings + ? WHERE user_id = ? AND id = ?')
        .run(items.length, result.added, result.newPostings, uidOf(my), run.id);
      const taken = fresh.slice(0, left);
      const added = taken.map((j) => canonicalUrl(j.url));
      return { ...result, refused: Math.max(0, fresh.length - left), left: allowance(my, me, { ...run, new_jobs: run.new_jobs + result.added }),
        needApplyLink: crawler.applyLink ? added : [],
        // HiringCafe: the new jobs' own HiringCafe pages, whose descriptions Smart Filler reads from the search page.
        needPosting: crawler.describe ? taken.filter((j) => isListing(j.listing)).map((j) => ({ url: canonicalUrl(j.url), read: j.listing })) : [] };
    },
    // One board's jobs, read with its public API by Smart Filler.
    'POST /ext/crawl/boards': ({ my, me, body }) => {
      const run = { ...runOf(my, body.runId), max_new: 200 };
      const [ats, id] = String(run.query).split('/');
      const board = followedBoards(my, now()).find((b) => b.ats === ats && boardId(b) === id);
      if (!board) throw fail(404, 'That board is not one of yours.');
      const jobs = list(body.jobs, 'jobs').filter((j) => j && typeof j.url === 'string' && /^https:\/\//.test(j.url) && boardOf(canonicalUrl(j.url))?.ats === board.ats);
      const result = recordBoardFor(my, board, jobs, { limit: allowance(my, me, run), bigTech: bt(), now: now(),
        closeBefore: body.last ? run.started_at : null });
      my.prepare('UPDATE search_runs SET jobs_found = jobs_found + ?, new_jobs = new_jobs + ?, new_postings = new_postings + ? WHERE user_id = ? AND id = ?')
        .run(jobs.length, result.added, result.newPostings, uidOf(my), run.id);
      return result;
    },
    // Where each job's Apply button goes (LinkedIn), for jobs in this person's list.
    'POST /ext/crawl/apply-links': ({ my, body }) => {
      const counts = { set: 0, duplicate: 0, none: 0, skipped: 0 };
      for (const item of list(body.items, 'items')) {
        const url = canonicalUrl(String(item?.url ?? ''));
        if (!mineOnly(my, url)) { counts.skipped++; continue; }
        if (typeof item.applyUrl === 'string' && /^https?:\/\//.test(item.applyUrl)) {
          const r = setApplyUrl(my, url, item.applyUrl);
          if (r === 'set') counts.set++; else if (r === 'duplicate') counts.duplicate++;
        } else counts.none++;
        markApplyChecked(my, url, now());
      }
      return counts;
    },
    // Each posting's text, read by Smart Filler; or that it's gone (closed), or couldn't be read.
    'POST /ext/crawl/postings': ({ my, body }) => {
      const counts = { described: 0, closed: 0, failed: 0, skipped: 0 };
      for (const item of list(body.items, 'items')) {
        const url = canonicalUrl(String(item?.url ?? ''));
        if (!mineOnly(my, url)) { counts.skipped++; continue; }
        if (item.closed) { markClosed(my, url, now()); counts.closed++; }
        else if (item.posting && typeof item.posting.text === 'string' && item.posting.text.trim()) {
          saveDescription(my, url, { ...item.posting, text: item.posting.text.slice(0, 200_000) }, now());
          counts.described++;
        } else { saveDescribeError(my, url, String(item.error ?? 'Smart Filler could not read it.').slice(0, 300), now()); counts.failed++; }
      }
      return counts;
    },
    // Work a run left: this person's LinkedIn jobs without a read Apply link, and their open jobs without a description.
    'GET /ext/crawl/work': ({ my }) => {
      const uid = uidOf(my);
      const applyLinks = my.prepare(`SELECT j.url FROM jobs j JOIN user_jobs u ON u.url = j.url AND u.user_id = ? WHERE j.ats = 'linkedin'
        AND j.apply_checked_at IS NULL AND j.closed_at IS NULL AND u.status IN ('New', 'ReadyToApply', 'NeedsHuman') ORDER BY j.rowid LIMIT 50`).all(uid).map((r) => r.url);
      // A job found on LinkedIn is read where it is applied to (its apply_url, a Greenhouse or Lever posting).
      const postings = my.prepare(`SELECT j.url, COALESCE(j.apply_url, j.url) AS read FROM jobs j JOIN user_jobs u ON u.url = j.url AND u.user_id = ?
        LEFT JOIN job_details d ON d.url = j.url
        WHERE j.closed_at IS NULL AND j.ats IN ('greenhouse', 'lever', 'ashby') AND u.status = 'New' AND (d.description IS NULL OR d.description = '')
          AND (d.describe_error IS NULL OR d.described_at < ?) ORDER BY j.rowid LIMIT 50`).all(uid, new Date(now() - 86_400_000).toISOString())
        .map((r) => ({ url: r.url, read: r.read }));
      return { applyLinks, postings };
    },
    'POST /ext/crawl/run/finish': ({ my, body }) => {
      const run = runOf(my, body.runId);
      const status = ['ok', 'failed', 'stopped'].includes(body.status) ? body.status : 'ok';
      finishSearchRun(my, run.id, { found: run.jobs_found, newJobs: run.new_jobs, newPostings: run.new_postings, status,
        error: body.error ? String(body.error).slice(0, 500) : null }, now());
      runMax.delete(run.id);
      return { ok: true };
    },
  };
}

// An admin's search keeps its own Max jobs for the whole run (kept here while the run is open).
const runMax = new Map();
