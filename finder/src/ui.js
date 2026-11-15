import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addJobs } from './addJobs.js';
import { loadBigTech } from './config.js';
import { crawlerNames } from './crawlers/index.js';
import { boardLabel, platformName } from './boards.js';
import { deleteSearch, listBoards, listSearches, openDb, removeBoard, saveSearch, setStatus, STATUSES, touchSearches } from './db.js';
import { importBoards } from './discover.js';
import { moveJob, placeByDate } from './queue.js';
import { applySortToQueue, deleteQueueOrder, listQueueOrders, restoreQueueOrder, saveQueueOrder } from './queueOrders.js';
import { buildArgs, createRunner } from './runner.js';
import { scheduleCommand } from './schedule.js';
import { HEADER, loadAccessKey, sameSecret, sign } from './shared/accessKey.js';
import '../../filler/lib/match.js'; // the filler's question normalizer, so approved answers match on the form

const PAGE = join(dirname(fileURLToPath(import.meta.url)), 'ui.html');
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const PAGE_LIMIT = 200;

// The launcher writes its status beside the database, and watches for a request to close there.
const STALE_AFTER_MS = 15_000;
export function appStatus(dataDir, now = Date.now()) {
  let status;
  try {
    status = JSON.parse(readFileSync(join(dataDir, 'app-status.json'), 'utf8'));
  } catch {
    return { managed: false };
  }
  if (now - status.updatedAt * 1000 > STALE_AFTER_MS) return { managed: false };
  let extensionSeenAt = null;
  try {
    extensionSeenAt = Number(readFileSync(join(dataDir, 'extension-seen'), 'utf8')) || null;
  } catch { /* not set up yet */ }
  return { managed: true, ...status, extensionSeenAt };
}

export function requestClose(dataDir, now = Date.now()) {
  if (!appStatus(dataDir, now).managed) throw fail(409, 'This dashboard was started by hand, so close it from its terminal.');
  writeFileSync(join(dataDir, 'app-close-request'), new Date(now).toISOString());
  return { closing: true };
}

const fail = (status, message) => Object.assign(new Error(message), { status });
const hostnameOf = (value) => {
  try {
    return new URL(value.includes('://') ? value : `http://${value}`).hostname;
  } catch {
    return null;
  }
};

const countBy = (db, column) => Object.fromEntries(db.prepare(`SELECT ${column} AS k, COUNT(*) AS n FROM jobs WHERE closed_at IS NULL GROUP BY ${column}`).all().map((r) => [r.k, r.n]));

export function summary(db, { now = new Date() } = {}) {
  const count = (where = '1') => db.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE closed_at IS NULL AND ${where}`).get().n;
  const described = db.prepare("SELECT COUNT(*) AS n FROM jobs j JOIN job_details d ON d.url = j.url WHERE j.closed_at IS NULL AND d.description IS NOT NULL AND d.description <> ''").get().n;
  const failed = db.prepare('SELECT COUNT(*) AS n FROM jobs j JOIN job_details d ON d.url = j.url WHERE j.closed_at IS NULL AND d.describe_error IS NOT NULL').get().n;
  const since = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  const boards = db.prepare('SELECT COUNT(*) AS n, MAX(last_polled) AS last FROM boards').get();
  const byPlatform = {};
  for (const [ats, n] of Object.entries(countBy(db, 'ats'))) byPlatform[platformName(ats)] = (byPlatform[platformName(ats)] ?? 0) + n;
  return {
    open: count(),
    queue: count("status = 'New' AND manual_only = 0"),
    manual: count('manual_only = 1'),
    newToday: db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE closed_at IS NULL AND first_seen >= ?').get(since).n,
    byStatus: countBy(db, 'status'),
    byRegion: countBy(db, 'region'),
    byPlatform,
    described,
    describeErrors: failed,
    boards: boards.n,
    lastPolled: boards.last,
    crawlers: crawlerNames(),
  };
}

// Custom (shown as "Queue") is the apply order batches follow (ReadyToApply, then New, each by queue position); everything else comes
// after it, newest found first. The other sorts only change what you see.
const QUEUE_GROUP = "CASE j.status WHEN 'ReadyToApply' THEN 0 WHEN 'New' THEN 1 ELSE 2 END";
const STATUS_ORDER = `CASE j.status ${STATUSES.map((s, i) => `WHEN '${s}' THEN ${i}`).join(' ')} ELSE ${STATUSES.length} END`;
const SORTS = {
  custom: `${QUEUE_GROUP}, CASE WHEN ${QUEUE_GROUP} < 2 THEN j.queue_position END, j.first_seen DESC, j.rowid DESC`,
  posted: 'julianday(j.posted_at) IS NULL, julianday(j.posted_at) DESC, j.first_seen DESC, j.rowid DESC',
  found: 'j.first_seen DESC, j.rowid DESC',
  status: `${STATUS_ORDER}, j.queue_position, j.first_seen DESC`,
  company: "COALESCE(j.company, j.board) COLLATE NOCASE, j.title COLLATE NOCASE, j.rowid",
};

// The sites the fillers apply on, in the dashboard's Site filter and sort order. Every other site is "uncommon".
export const COMMON_SITES = ['workday', 'greenhouse', 'ashby', 'lever'];
const SITE_IN = `(${COMMON_SITES.map((s) => `'${s}'`).join(', ')})`;
const SITE_ORDER = `CASE j.ats ${COMMON_SITES.map((s, i) => `WHEN '${s}' THEN ${i}`).join(' ')} ELSE ${COMMON_SITES.length} END`;
SORTS.site = `${SITE_ORDER}, ${SORTS.custom}`;

const like = (text) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

// The dashboard list's filters and sort as SQL: listJobs pages through it, and Apply to queue reorders the queue by it.
export function jobSelection(query) {
  const where = ['j.closed_at IS NULL'];
  const params = [];
  const filter = (clause, ...values) => {
    where.push(clause);
    params.push(...values);
  };
  const status = query.get('status');
  if (status) {
    if (!STATUSES.includes(status)) throw fail(400, `Status must be one of: ${STATUSES.join(', ')}.`);
    filter('j.status = ?', status);
  }
  const scope = query.get('scope');
  if (scope === 'queue') where.push("j.status = 'New'", 'j.manual_only = 0');
  if (scope === 'manual') where.push('j.manual_only = 1');
  for (const [name, column] of [['region', 'j.region'], ['workplace', 'j.workplace']]) {
    if (query.get(name)) filter(`${column} = ?`, query.get(name));
  }
  const site = query.get('site');
  if (site) {
    if (site === 'uncommon') where.push(`j.ats NOT IN ${SITE_IN}`);
    else if (COMMON_SITES.includes(site)) filter('j.ats = ?', site);
    else throw fail(400, `Site must be one of: ${[...COMMON_SITES, 'uncommon'].join(', ')}.`);
  }
  const described = "(d.description IS NOT NULL AND d.description <> '')";
  if (query.get('described') === 'yes') where.push(described);
  if (query.get('described') === 'no') where.push(`NOT ${described}`);
  const text = query.get('q')?.trim();
  if (text) {
    const pattern = like(text);
    filter("(j.title LIKE ? ESCAPE '\\' OR j.company LIKE ? ESCAPE '\\' OR j.location LIKE ? ESCAPE '\\')", pattern, pattern, pattern);
  }
  const sort = query.get('sort') || 'custom';
  if (!SORTS[sort]) throw fail(400, `Sort must be one of: ${Object.keys(SORTS).join(', ')}.`);
  return { from: `FROM jobs j LEFT JOIN job_details d ON d.url = j.url WHERE ${where.join(' AND ')}`, params, sort, orderBy: SORTS[sort], described };
}

// What the dashboard's list shows (its filters and sort), one page at a time.
export function listJobs(db, query) {
  const { from, params, sort, orderBy, described } = jobSelection(query);
  const limit = Math.min(Math.max(Number(query.get('limit')) || 50, 1), PAGE_LIMIT);
  const offset = Math.max(Number(query.get('offset')) || 0, 0);
  const total = db.prepare(`SELECT COUNT(*) AS n ${from}`).get(...params).n;
  const rows = db
    .prepare(
      `SELECT j.url, j.ats, j.board, j.company, j.title, j.location, j.region, j.workplace, j.status, j.manual_only AS manualOnly, j.first_seen AS firstSeen,
         j.posted_at AS postedAt, ${described} AS described, ${QUEUE_GROUP} < 2 AS queued ${from} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset)
    .map((r) => ({ ...r, platform: platformName(r.ats), manualOnly: Boolean(r.manualOnly), described: Boolean(r.described), queued: Boolean(r.queued) }));
  return { total, limit, offset, sort, jobs: rows };
}

export function jobDetail(db, url) {
  const row = db
    .prepare(
      `SELECT j.url, j.ats, j.board, j.company, j.title, j.location, j.region, j.workplace, j.apply_url AS applyUrl, j.posted_at AS postedAt, j.first_seen AS firstSeen,
         j.last_seen AS lastSeen, j.status, j.manual_only AS manualOnly, j.source, d.description, d.description_file AS descriptionFile, d.describe_error AS describeError
       FROM jobs j LEFT JOIN job_details d ON d.url = j.url WHERE j.url = ?`,
    )
    .get(url);
  if (!row) throw fail(404, 'No job with that URL.');
  return { ...row, platform: platformName(row.ats), manualOnly: Boolean(row.manualOnly) };
}

/* ---------- applying: settings, spending, and what was answered ---------- */
const AI_MODELS = ['claude-haiku-5-5']; // Haiku only
const SETTING_DEFAULTS = { title_include: [], title_exclude: [], spend_limit_usd: 5, ai_model: AI_MODELS[0], daily_limit: 50, per_company_daily_limit: 2, standard_answers: '', skip_citizen_required: false, skip_clearance_required: false };

export function readSettings(db) {
  const stored = Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, JSON.parse(r.value)]));
  return { ...SETTING_DEFAULTS, ...stored };
}

const termList = (value) => (Array.isArray(value) ? value : String(value ?? '').split(/[,\n]/)).map((t) => String(t).trim()).filter(Boolean).slice(0, 100);
function positive(value, name) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw fail(400, `${name} must be a number, 0 or more.`);
  return n;
}

export function saveSettings(db, body) {
  const clean = {};
  if ('titleInclude' in body) clean.title_include = termList(body.titleInclude);
  if ('titleExclude' in body) clean.title_exclude = termList(body.titleExclude);
  if ('spendLimit' in body) clean.spend_limit_usd = positive(body.spendLimit, 'Spending limit');
  if ('dailyLimit' in body) clean.daily_limit = Math.floor(positive(body.dailyLimit, 'Daily limit'));
  if ('perCompanyLimit' in body) clean.per_company_daily_limit = Math.floor(positive(body.perCompanyLimit, 'Per-company limit'));
  if ('standardAnswers' in body) clean.standard_answers = String(body.standardAnswers ?? '').trim().slice(0, 5000);
  if ('skipCitizen' in body) clean.skip_citizen_required = Boolean(body.skipCitizen);
  if ('skipClearance' in body) clean.skip_clearance_required = Boolean(body.skipClearance);
  if ('model' in body) {
    if (!AI_MODELS.includes(body.model)) throw fail(400, `Model must be one of: ${AI_MODELS.join(', ')}.`);
    clean.ai_model = body.model;
  }
  const put = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const [key, value] of Object.entries(clean)) put.run(key, JSON.stringify(value));
  return readSettings(db);
}

// The same rules as server/store.py, from the one file both read.
const RULES = Object.fromEntries(Object.entries(JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'db', 'job-rules.json'), 'utf8')))
  .filter(([key]) => !key.startsWith('_')).map(([key, pattern]) => [key, new RegExp(pattern, 'i')]));
const sentences = (text) => (text ?? '').replace(/\bU\.S\.(A\.)?/g, 'US').split(/(?<=[.!?\n])\s+/);
export const requiresCitizenship = (text) => sentences(text).some((s) => RULES.citizen.test(s) && !RULES.citizen_exception.test(s) && !RULES.maybe.test(s));
export const requiresClearance = (text) => sentences(text).some((s) => RULES.clearance.test(s) && !RULES.maybe.test(s));
const ruledOut = (settings, text) => (settings.skip_citizen_required && requiresCitizenship(text) ? 'limited to U.S. citizens' : settings.skip_clearance_required && requiresClearance(text) ? 'requires a security clearance' : null);

// With no titles to include, every title counts. Excluded words still rule a job out. Same rule as server/store.py.
const titleMatches = (settings, title) => (!settings.title_include.length || settings.title_include.some((t) => wordsIn(t, title))) && !settings.title_exclude.some((t) => wordsIn(t, title));
const wordsIn = (term, title) => new RegExp(`(?<![a-z0-9])${term.toLowerCase().replace(/[.*+?^\${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`).test(title.toLowerCase());

export function applyView(db) {
  const settings = readSettings(db);
  const spent = db.prepare('SELECT COALESCE(SUM(cost_usd), 0) AS total, COUNT(*) AS calls FROM ai_usage').get();
  const byPurpose = db.prepare('SELECT purpose, model, COUNT(*) AS calls, SUM(input_tokens) AS input, SUM(output_tokens) AS output, SUM(cost_usd) AS cost FROM ai_usage GROUP BY purpose, model').all();
  const counts = Object.fromEntries(db.prepare('SELECT status, COUNT(*) AS n FROM applications GROUP BY status').all().map((r) => [r.status, r.n]));
  const submitted = (counts.applied ?? 0) + (counts.unconfirmed ?? 0);
  const queueRows = db.prepare(`SELECT j.title, d.description, (d.description IS NOT NULL AND d.description <> '') AS described FROM jobs j LEFT JOIN job_details d ON d.url = j.url
    WHERE j.closed_at IS NULL AND j.manual_only = 0 AND j.region = 'us' AND j.status IN ('New', 'ReadyToApply') AND j.ats IN ('greenhouse', 'ashby', 'lever', 'workday') AND j.apply_url LIKE 'http%'`).all().filter((r) => titleMatches(settings, r.title) && !ruledOut(settings, r.description));
  return {
    settings,
    models: AI_MODELS,
    spent: spent.total,
    calls: spent.calls,
    byPurpose,
    costPerApplication: submitted ? spent.total / submitted : null,
    applications: counts,
    queueReady: queueRows.filter((r) => r.described).length,
    queueNeedsDescription: queueRows.filter((r) => !r.described).length,
    pendingReview: db.prepare("SELECT COUNT(*) AS n FROM application_answers WHERE review = 'pending'").get().n,
  };
}

const APPLICATION_COLUMNS = `a.id, a.company, a.title, a.mode, a.status, a.reason, a.resume_source AS resumeSource, a.apply_url AS applyUrl, a.started_at AS startedAt, a.submitted_at AS submittedAt, j.status AS jobStatus`;

export function listApplications(db, query) {
  const status = query.get('status');
  const where = status ? 'WHERE a.status = ?' : '';
  return db.prepare(`SELECT ${APPLICATION_COLUMNS} FROM applications a LEFT JOIN jobs j ON j.url = a.job_url ${where} ORDER BY a.id DESC LIMIT 100`)
    .all(...(status ? [status] : [])).map((a) => ({ ...a, canReapply: canReapply(a) }));
}

export function applicationDetail(db, id) {
  const application = db.prepare(`SELECT ${APPLICATION_COLUMNS} FROM applications a LEFT JOIN jobs j ON j.url = a.job_url WHERE a.id = ?`).get(Number(id));
  if (!application) throw fail(404, 'No such application.');
  const answers = db.prepare('SELECT id, question, kind, options, answer, source, required, note, review, corrected_answer AS correctedAnswer FROM application_answers WHERE application_id = ? ORDER BY id').all(Number(id))
    .map((a) => ({ ...a, options: JSON.parse(a.options || '[]'), sensitive: globalThis.JAFMatch.SENSITIVE.test(a.question) }));
  const resume = findResume(db, application.id);
  return { ...application, canReapply: canReapply(application), answers, resume: resume && { source: resume.source } };
}

// ---------- the resume that went with an application ----------
// A tailored resume is a folder holding one PDF; a backup row points straight at the backup PDF.
function pdfAt(path) {
  if (!path || !existsSync(path)) return null;
  if (statSync(path).isFile()) return path.toLowerCase().endsWith('.pdf') ? path : null;
  const pdf = readdirSync(path).find((name) => name.toLowerCase().endsWith('.pdf'));
  return pdf ? join(path, pdf) : null;
}

// The resume made closest in time to this application. A job applied to twice has a resume per attempt.
export function findResume(db, id) {
  const app = db.prepare('SELECT job_url, started_at FROM applications WHERE id = ?').get(Number(id));
  if (!app?.job_url) return null;
  const started = Date.parse(app.started_at);
  const rows = db.prepare('SELECT folder_path, source, created_at FROM resumes WHERE job_url = ?').all(app.job_url)
    .sort((a, b) => Math.abs(Date.parse(a.created_at) - started) - Math.abs(Date.parse(b.created_at) - started));
  for (const row of rows) {
    const file = pdfAt(row.folder_path);
    if (file) return { file, source: row.source };
  }
  return null;
}

// Only PDFs inside the resume folders are ever served, whatever a database row says.
function resumeFile(db, id, allowedDirs) {
  const resume = findResume(db, id);
  if (!resume) throw fail(404, 'No resume was saved for this application.');
  const real = realpathSync(resume.file);
  const inside = allowedDirs.filter(existsSync).map((dir) => realpathSync(dir)).some((dir) => real.startsWith(dir + sep));
  if (!inside) throw fail(403, 'That resume is outside the resume folders.');
  return real;
}

export function pendingAnswers(db) {
  return db.prepare(`SELECT a.id, a.question, a.answer, a.kind, p.company, p.title FROM application_answers a JOIN applications p ON p.id = a.application_id
    WHERE a.review = 'pending' ORDER BY a.id DESC LIMIT 100`).all();
}

const answerRow = (db, id) => {
  const row = db.prepare('SELECT id, question, answer, kind, options, application_id AS applicationId FROM application_answers WHERE id = ?').get(Number(id));
  if (!row) throw fail(404, 'No such answer.');
  return row;
};

// Writes an answer to the bank as yours, on the entry with this wording if there is one, so the filler uses it from now on.
function saveToBank(db, row, answer, now) {
  const alias = globalThis.JAFMatch.normalize(row.question);
  const stamp = now.getTime();
  const existing = db.prepare('SELECT data FROM answer_bank').all().map((r) => JSON.parse(r.data)).find((e) => (e.aliases ?? []).includes(alias));
  const entry = existing
    ? { ...existing, answer, updatedAt: stamp }
    : { id: `reviewed_${row.id}`, q: row.question, aliases: [alias], notAliases: [], answer, hints: [], verify: false, options: JSON.parse(row.options || '[]'), uses: 0, createdAt: stamp, updatedAt: stamp };
  db.prepare(`INSERT INTO answer_bank (id, q, answer, data, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET q = excluded.q, answer = excluded.answer, data = excluded.data, updated_at = excluded.updated_at`)
    .run(entry.id, entry.q, entry.answer, JSON.stringify(entry), now.toISOString());
  return entry;
}

// Your review of an AI answer. Approving or correcting it puts it in the answer bank, written as yours.
export function reviewAnswer(db, { id, action, answer }, now = new Date()) {
  const row = answerRow(db, id);
  if (action === 'reject') {
    db.prepare("UPDATE application_answers SET review = 'rejected' WHERE id = ?").run(row.id);
    return { ok: true };
  }
  if (!['approve', 'correct'].includes(action)) throw fail(400, 'Action must be approve, correct or reject.');
  const finalAnswer = action === 'correct' ? String(answer ?? '').trim() : row.answer;
  if (!finalAnswer) throw fail(400, 'Enter the corrected answer.');
  const entry = saveToBank(db, row, finalAnswer, now);
  db.prepare('UPDATE application_answers SET review = ?, corrected_answer = ? WHERE id = ?').run(action === 'correct' ? 'corrected' : 'approved', action === 'correct' ? finalAnswer : null, row.id);
  return { ok: true, entryId: entry.id };
}

// Your answer to any question on an application, from its details. It applies from the next time this question appears.
export function editAnswer(db, { id, answer }, now = new Date()) {
  const row = answerRow(db, id);
  if (globalThis.JAFMatch.SENSITIVE.test(row.question)) throw fail(400, 'SSN, driver\'s license and similar answers are never stored. Enter them on the form yourself.');
  const finalAnswer = String(answer ?? '').trim();
  if (!finalAnswer) throw fail(400, 'Enter an answer.');
  if (finalAnswer.length > 5000) throw fail(400, 'That answer is too long.');
  const entry = saveToBank(db, row, finalAnswer, now);
  db.prepare("UPDATE application_answers SET corrected_answer = ?, review = CASE WHEN review IS NULL THEN NULL ELSE 'corrected' END WHERE id = ?").run(finalAnswer, row.id);
  return { ok: true, entryId: entry.id };
}

// Applied and Unconfirmed may already be with the employer, so those can never be sent again from here.
const NEVER_REAPPLY = new Set(['applied', 'unconfirmed', 'submitting', 'in_progress']);
const JOB_BUSY = new Set(['Applied', 'Unconfirmed', 'Applying', 'ReadyToApply']);
// Never for anything that reached Submit, even if a later step (like an email code) needs you.
const canReapply = (a) => !a.submittedAt && !NEVER_REAPPLY.has(a.status) && !JOB_BUSY.has(a.jobStatus);

// Puts a job back in the queue as ReadyToApply, so it comes before every New job (placed among the ready ones by posting date).
export function reapply(db, { id }) {
  const app = db.prepare(`SELECT a.status, a.job_url AS url, j.status AS jobStatus, j.title, d.description,
    (SELECT COUNT(*) FROM applications s WHERE s.job_url = a.job_url AND s.submitted_at IS NOT NULL) AS sent
    FROM applications a JOIN jobs j ON j.url = a.job_url LEFT JOIN job_details d ON d.url = j.url WHERE a.id = ?`).get(Number(id));
  if (!app) throw fail(404, 'No such application.');
  if (app.sent || NEVER_REAPPLY.has(app.status) || app.jobStatus === 'Applied' || app.jobStatus === 'Unconfirmed') throw fail(409, 'This job may already be with the employer, so it can\'t be sent again.');
  if (app.jobStatus === 'Applying') throw fail(409, 'This job is in a running batch.');
  const limit = ruledOut(readSettings(db), app.description);
  if (limit) throw fail(409, `This job ${limit}, so your settings skip it.`);
  db.prepare("UPDATE jobs SET status = 'ReadyToApply', closed_at = NULL WHERE url = ?").run(app.url);
  placeByDate(db, app.url);
  return { ok: true, warning: titleMatches(readSettings(db), app.title) ? null : 'Its title doesn\'t match your job titles, so batches won\'t pick it up until you change them.' };
}

// Checks a saved search with the same rules the Crawl button uses (real URL, a crawler for its site, sane max-jobs).
export function cleanSearch(body, config) {
  const args = buildArgs('crawl', { url: body.url, maxJobs: body.maxJobs }, config);
  const [, url, , maxJobs] = args;
  const fallback = new URL(url).searchParams.get('query') || new URL(url).hostname;
  return { id: body.id ? Number(body.id) : undefined, url, maxJobs: Number(maxJobs), label: String(body.label ?? '').trim().slice(0, 80) || fallback };
}

function boardsView(db) {
  const counts = Object.fromEntries(db.prepare('SELECT ats, board, COUNT(*) AS n FROM jobs WHERE closed_at IS NULL GROUP BY ats, board').all().map((r) => [`${r.ats}/${r.board}`, r.n]));
  return listBoards(db).map((b) => ({
    ats: b.ats,
    region: b.region,
    slug: b.slug,
    label: boardLabel(b),
    platform: platformName(b.ats),
    lastPolled: b.last_polled,
    status: b.last_status,
    openJobs: counts[`${b.ats}/${b.region ? `${b.region}:${b.slug}` : b.slug}`] ?? 0,
  }));
}

async function scheduleInfo(schedule) {
  try {
    const text = await schedule(['status']);
    const match = /Daily discovery: (ON|OFF) \(time (\d{2}:\d{2})\)/.exec(text);
    return { on: match?.[1] === 'ON', time: match?.[2] ?? null, text };
  } catch (e) {
    return { on: false, time: null, error: e.message };
  }
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 20_000) throw fail(413, 'Request too large.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw fail(400, 'Request body is not valid JSON.');
  }
}

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
};

// Who may use the dashboard: a browser holding this copy's sign-in cookie (from the one-time link the launcher opens),
// or the sign-in gateway, which sends the access key itself after checking the person's password.
const OPEN_LINK_MS = 120_000;
const SESSION_MS = 30 * 24 * 3600_000;
const SIGNED_OUT_PAGE = `<!doctype html><meta charset="utf-8"><title>Job Apply</title>
<body style="font:16px system-ui;max-width:34em;margin:4em auto;padding:0 16px">
<h1>Open Job Apply to use the dashboard</h1>
<p>Double-click <b>Job Apply</b> (Job Apply.cmd on Windows, Job Apply.command on macOS). It opens this page signed in.</p>
<p>If you reach the dashboard from another device, use your sign-in address instead.</p></body>`;

function cookieValue(req, name) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, ...SECURITY_HEADERS });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

// The dashboard is a local tool with buttons that run commands and change statuses, so it only answers requests addressed to
// localhost (blocks DNS rebinding), and POSTs must be same-origin JSON (a web page on another site cannot send those).
export function createApp({ db, config, runner, schedule, readPage = () => readFileSync(PAGE, 'utf8'), now = () => new Date(), fetchImpl = fetch,
  resumeDirs = [join(dirname(config.dbPath ?? '.'), 'resumes'), join(dirname(config.root ?? '.'), 'private')], accessKey }) {
  if (!accessKey) throw new Error('The dashboard needs an access key.');
  const usedLinks = new Map(); // signature -> time, so each one-time link works once
  const cookieName = (req) => `ja_dash_${req.socket.localPort}`; // cookies ignore the port, and several copies can share a browser
  const signedIn = (req) => {
    if (sameSecret(accessKey, req.headers[HEADER.toLowerCase()])) return true;
    const [t = '', sig] = (cookieValue(req, cookieName(req)) ?? '').split('.');
    const age = now().getTime() - Number(t);
    return /^\d+$/.test(t) && sameSecret(sign(accessKey, `session:${t}`), sig) && age >= -60_000 && age < SESSION_MS;
  };
  const openLink = (req, res, url) => {
    const t = url.searchParams.get('t') ?? '';
    const sig = url.searchParams.get('sig') ?? '';
    const at = now().getTime();
    for (const [s, when] of usedLinks) if (at - when > OPEN_LINK_MS * 2) usedLinks.delete(s);
    const fresh = /^\d+$/.test(t) && Math.abs(at - Number(t)) <= OPEN_LINK_MS;
    if (!fresh || usedLinks.has(sig) || !sameSecret(sign(accessKey, `open:${t}`), sig)) return send(res, 401, SIGNED_OUT_PAGE, 'text/html; charset=utf-8');
    usedLinks.set(sig, at);
    const session = `${at}.${sign(accessKey, `session:${at}`)}`;
    // A page that moves on to the dashboard itself, not a redirect, so the browser sends the SameSite=Strict cookie.
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS,
      'Set-Cookie': `${cookieName(req)}=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}` });
    return res.end('<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/"><title>Job Apply</title>Opening the dashboard…');
  };
  const routes = {
    'GET /api/summary': () => ({ ...summary(db, { now: now() }), runs: runner.recent() }),
    'GET /api/jobs': ({ query }) => listJobs(db, query),
    'GET /api/job': ({ query }) => jobDetail(db, query.get('url') ?? ''),
    'POST /api/status': ({ body }) => {
      try {
        return { status: setStatus(db, String(body.url ?? ''), body.status) };
      } catch (e) {
        throw fail(400, e.message);
      }
    },
    'GET /api/run': () => runner.snapshot(),
    'POST /api/run': ({ body }) => {
      if (body.task === 'searches') {
        const wanted = Array.isArray(body.ids) ? new Set(body.ids.map(Number)) : null;
        const searches = listSearches(db).filter((s) => !wanted || wanted.has(s.id));
        const result = runner.start('searches', { searches });
        touchSearches(db, searches.map((s) => s.id), now());
        return result;
      }
      if (body.task === 'findJobs') {
        const searches = listSearches(db);
        const result = runner.start('findJobs', { searches, boards: listBoards(db).length });
        touchSearches(db, searches.map((s) => s.id), now());
        return result;
      }
      const result = runner.start(body.task, body);
      if (body.task === 'crawl' && body.searchId) touchSearches(db, [Number(body.searchId)], now());
      return result;
    },
    'GET /api/searches': () => listSearches(db),
    'POST /api/searches': ({ body }) => {
      try {
        saveSearch(db, cleanSearch(body, config), now());
      } catch (e) {
        throw fail(e.status ?? 400, e.message);
      }
      return listSearches(db);
    },
    'POST /api/searches/delete': ({ body }) => {
      if (!deleteSearch(db, Number(body.id))) throw fail(404, 'No such saved search.');
      return listSearches(db);
    },
    'GET /api/boards': () => boardsView(db),
    'POST /api/boards': ({ body }) => {
      const url = String(body.url ?? '').trim();
      if (!/^https?:\/\//i.test(url)) throw fail(400, 'Paste a company job-board URL, for example https://jobs.lever.co/acme');
      const { found, added } = importBoards(db, [url]);
      if (!found) throw fail(400, 'Not a supported board URL. Supported: Greenhouse (boards.greenhouse.io/company), Lever (jobs.lever.co/company), Ashby (jobs.ashbyhq.com/company).');
      return { added, boards: boardsView(db) };
    },
    'POST /api/boards/delete': ({ body }) => {
      if (!removeBoard(db, { ats: body.ats, region: body.region ?? '', slug: body.slug })) throw fail(404, 'No such board.');
      return boardsView(db);
    },
    'POST /api/run/stop': () => runner.stop(),
    'GET /api/app': () => appStatus(dirname(config.dbPath ?? '.')),
    'POST /api/app/close': () => requestClose(dirname(config.dbPath ?? '.')),
    'GET /api/apply': () => applyView(db),
    'POST /api/settings': ({ body }) => saveSettings(db, body),
    'GET /api/applications': ({ query }) => listApplications(db, query),
    'GET /api/application': ({ query }) => applicationDetail(db, query.get('id')),
    'GET /api/review': () => pendingAnswers(db),
    'POST /api/review': ({ body }) => reviewAnswer(db, body, now()),
    'POST /api/answer': ({ body }) => editAnswer(db, body, now()),
    'POST /api/reapply': ({ body }) => reapply(db, body),
    'POST /api/queue/move': ({ body }) => moveJob(db, body),
    // Saved queue orders: save the apply order, put it back, or reorder the queue by the list's filters and sort.
    'GET /api/queue/orders': () => listQueueOrders(db),
    'POST /api/queue/orders/save': ({ body }) => saveQueueOrder(db, body, now()),
    'POST /api/queue/orders/restore': ({ body }) => restoreQueueOrder(db, body.id, now()),
    'POST /api/queue/orders/delete': ({ body }) => deleteQueueOrder(db, body.id),
    'POST /api/queue/apply-sort': ({ body }) => {
      const query = new URLSearchParams(Object.entries(body.filters ?? {}).filter(([, v]) => v).map(([k, v]) => [k, String(v)]));
      query.set('sort', String(body.sort ?? 'custom'));
      const selection = jobSelection(query);
      if (selection.sort === 'custom' && ![...query.keys()].some((k) => k !== 'sort')) throw fail(400, 'Choose a sort or a filter first: the list is already in Queue order.');
      return applySortToQueue(db, { ...selection, label: String(body.label ?? selection.sort).slice(0, 200) }, now());
    },
    // Jobs added by hand: one or more links, separated by commas.
    'POST /api/jobs/add': ({ body }) => addJobs(db, body.urls, { bigTech: loadBigTech(config), fetchImpl, now }),
    'GET /api/schedule': () => scheduleInfo(schedule),
    'POST /api/schedule': async ({ body }) => {
      if (!['on', 'off', 'set'].includes(body.action)) throw fail(400, 'Action must be on, off or set.');
      try {
        await schedule([body.action, ...(body.time ? [String(body.time)] : [])]);
      } catch (e) {
        throw fail(400, e.message);
      }
      return scheduleInfo(schedule);
    },
  };

  return createServer(async (req, res) => {
    try {
      if (!LOCAL_HOSTS.has(hostnameOf(req.headers.host ?? ''))) throw fail(403, 'Forbidden host.');
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/open') return openLink(req, res, url);
      if (!signedIn(req)) {
        if (req.method === 'GET' && url.pathname === '/') return send(res, 401, SIGNED_OUT_PAGE, 'text/html; charset=utf-8');
        throw fail(401, 'Not signed in. Open the dashboard with Job Apply.');
      }
      if (req.method === 'GET' && url.pathname === '/') return send(res, 200, readPage(), 'text/html; charset=utf-8');
      // Opens in Chrome's PDF viewer ("inline"), not as a download.
      if (req.method === 'GET' && url.pathname === '/api/application/resume') {
        const file = resumeFile(db, url.searchParams.get('id'), resumeDirs);
        const name = basename(file).replace(/[^\w.-]/g, '_');
        res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${name}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        return res.end(readFileSync(file));
      }
      const route = routes[`${req.method} ${url.pathname}`];
      if (!route) throw fail(404, 'Not found.');
      let body = {};
      if (req.method === 'POST') {
        if (req.headers.origin && !LOCAL_HOSTS.has(hostnameOf(req.headers.origin))) throw fail(403, 'Forbidden origin.');
        if (!req.headers['content-type']?.startsWith('application/json')) throw fail(415, 'Send JSON.');
        body = await readJson(req);
      }
      send(res, 200, await route({ query: url.searchParams, body }));
    } catch (e) {
      send(res, e.status ?? 500, { error: e.message });
    }
  });
}

function openInBrowser(url) {
  if (process.platform === 'darwin') execFile('open', [url], () => {});
}

export async function uiCommand({ config, values }) {
  const port = values.port == null ? 4173 : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port must be a number from 0 to 65535.');
  const db = await openDb(config.dbPath);
  db.exec('PRAGMA busy_timeout = 5000'); // the commands the buttons start write to the same file
  const extraArgs = [...(values.db ? ['--db', config.dbPath] : []), ...(values.config ? ['--config', values.config] : [])];
  const runner = createRunner({ config, cliPath: join(config.root, 'src', 'cli.js'), extraArgs, historyPath: join(dirname(config.dbPath), 'ui-runs.jsonl') });
  const accessKey = loadAccessKey({ create: true });
  const app = createApp({ db, config, runner, schedule: (args) => scheduleCommand(args, { config }), accessKey });

  await new Promise((resolve, reject) => {
    app.once('error', (e) => reject(e.code === 'EADDRINUSE' ? new Error(`Port ${port} is already in use. The dashboard may already be running; otherwise pick another with --port.`) : e));
    app.listen(port, '127.0.0.1', resolve);
  });
  const url = `http://127.0.0.1:${app.address().port}/`;
  console.log(`Dashboard running at ${url}\nPress Ctrl+C to stop it. (Runs started from the page are stopped with it.)`);
  if (!values['no-open']) {
    const t = String(Date.now());
    openInBrowser(`${url}open?t=${t}&sig=${sign(accessKey, `open:${t}`)}`);
  }
  const shutdown = () => {
    try {
      runner.stop();
    } catch {
      // nothing was running
    }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
