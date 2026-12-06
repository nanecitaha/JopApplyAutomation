import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addJobs } from './addJobs.js';
import { loadBigTech } from './config.js';
import { crawlerNames } from './crawlers/index.js';
import { boardLabel, platformName } from './boards.js';
import { deleteSearch, listBoards, listSearches, openDb, removeBoard, saveSearch, setStatus, skipJobs, STATUSES, touchSearches } from './db.js';
import { importBoards } from './discover.js';
import { loadAccountsKey } from './siteAccounts.js';
import { askExtension, crawlAllowed, extensionRoutes, extensionStatus, followBoard, followedBoards, readFillerSettings, saveFillerSettings, unfollowBoard } from './extCrawl.js';
import { moveJob, placeByDate } from './queue.js';
import { applySortToQueue, deleteQueueOrder, listQueueOrders, restoreQueueOrder, saveQueueOrder } from './queueOrders.js';
import { buildArgs, createRunner } from './runner.js';
import { scheduleCommand } from './schedule.js';
import { fingerprint, HEADER, loadAccessKey, loadGatewaySecret, sameSecret, sign } from './shared/accessKey.js';
import { adminId, forUser, uidOf } from './shared/scoped.js';
import '../../filler/lib/match.js'; // the filler's question normalizer, so approved answers match on the form

const PAGE = join(dirname(fileURLToPath(import.meta.url)), 'ui.html');
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const PAGE_LIMIT = 200;
// What a person's Smart Filler runs instead of the server (docs/phase-2-extension.md, section 4).
const EXTENSION_TASKS = new Set(['crawl', 'searches', 'findJobs', 'discover']);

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

// With the launcher gone, Close app runs Close Job Apply for this copy, which frees the app's ports (this dashboard's too),
// so it must outlive this process. Only a dashboard the launcher started knows its copy's config, and so its ports;
// one started by hand refuses, rather than closing whichever copy runs on the usual ports.
export function spawnStop(dataDir) {
  const config = process.env.JOB_APPLY_CONFIG;
  if (!config) throw fail(409, 'This dashboard was started by hand, so close it from its terminal.');
  const launcher = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'launcher.py');
  spawn(process.platform === 'win32' ? 'python' : 'python3', [launcher, '--stop', '--no-browser', '--data-dir', dataDir, '--config', config],
    { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
}

export function requestClose(dataDir, now = Date.now(), start = spawnStop) {
  if (appStatus(dataDir, now).managed) writeFileSync(join(dataDir, 'app-close-request'), new Date(now).toISOString());
  else start(dataDir);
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

// The person's own open jobs (u: their user_jobs row, j: the shared posting).
const countBy = (db, column) => Object.fromEntries(db.prepare(`SELECT ${column} AS k, COUNT(*) AS n FROM user_jobs u JOIN jobs j ON j.url = u.url
  WHERE u.user_id = ? AND j.closed_at IS NULL GROUP BY ${column}`).all(uidOf(db)).map((r) => [r.k, r.n]));

export function summary(db, { now = new Date() } = {}) {
  const count = (where = '1') => db.prepare(`SELECT COUNT(*) AS n FROM user_jobs u JOIN jobs j ON j.url = u.url
    WHERE u.user_id = ? AND j.closed_at IS NULL AND ${where}`).get(uidOf(db)).n;
  const described = count("EXISTS (SELECT 1 FROM job_details d WHERE d.url = j.url AND d.description IS NOT NULL AND d.description <> '')");
  const failed = count('EXISTS (SELECT 1 FROM job_details d WHERE d.url = j.url AND d.describe_error IS NOT NULL)');
  const since = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  const boards = db.prepare('SELECT COUNT(*) AS n, MAX(last_polled) AS last FROM boards').get();
  const byPlatform = {};
  for (const [ats, n] of Object.entries(countBy(db, 'j.ats'))) byPlatform[platformName(ats)] = (byPlatform[platformName(ats)] ?? 0) + n;
  return {
    open: count(),
    queue: count("u.status = 'New' AND u.manual_only = 0"),
    manual: count('u.manual_only = 1'),
    newToday: db.prepare('SELECT COUNT(*) AS n FROM user_jobs u JOIN jobs j ON j.url = u.url WHERE u.user_id = ? AND j.closed_at IS NULL AND u.added_at >= ?').get(uidOf(db), since).n,
    byStatus: countBy(db, 'u.status'),
    byRegion: countBy(db, 'j.region'),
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
const QUEUE_GROUP = "CASE u.status WHEN 'ReadyToApply' THEN 0 WHEN 'New' THEN 1 ELSE 2 END";
const STATUS_ORDER = `CASE u.status ${STATUSES.map((s, i) => `WHEN '${s}' THEN ${i}`).join(' ')} ELSE ${STATUSES.length} END`;
const SORTS = {
  custom: `${QUEUE_GROUP}, CASE WHEN ${QUEUE_GROUP} < 2 THEN u.queue_position END, j.first_seen DESC, j.rowid DESC`,
  posted: 'julianday(j.posted_at) IS NULL, julianday(j.posted_at) DESC, j.first_seen DESC, j.rowid DESC',
  found: 'j.first_seen DESC, j.rowid DESC',
  status: `${STATUS_ORDER}, u.queue_position, j.first_seen DESC`,
  company: "COALESCE(j.company, j.board) COLLATE NOCASE, j.title COLLATE NOCASE, j.rowid",
};

// The sites the fillers apply on, in the dashboard's Site filter and sort order. Every other site is "uncommon".
export const COMMON_SITES = ['workday', 'greenhouse', 'ashby', 'lever'];
const SITE_IN = `(${COMMON_SITES.map((s) => `'${s}'`).join(', ')})`;
const SITE_ORDER = `CASE j.ats ${COMMON_SITES.map((s, i) => `WHEN '${s}' THEN ${i}`).join(' ')} ELSE ${COMMON_SITES.length} END`;
SORTS.site = `${SITE_ORDER}, ${SORTS.custom}`;

const like = (text) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

// The dashboard list's filters and sort as SQL, over this person's own list: listJobs pages through it, and Apply to
// queue reorders their queue by it.
export function jobSelection(query, uid) {
  if (!uid) throw fail(401, 'No signed-in person.');
  const where = ['j.closed_at IS NULL'];
  const params = [uid];
  const filter = (clause, ...values) => {
    where.push(clause);
    params.push(...values);
  };
  const status = query.get('status');
  if (status) {
    if (!STATUSES.includes(status)) throw fail(400, `Status must be one of: ${STATUSES.join(', ')}.`);
    filter('u.status = ?', status);
  }
  const scope = query.get('scope');
  if (scope === 'queue') where.push("u.status = 'New'", 'u.manual_only = 0');
  if (scope === 'manual') where.push('u.manual_only = 1');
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
  return { from: `FROM user_jobs u JOIN jobs j ON j.url = u.url LEFT JOIN job_details d ON d.url = j.url WHERE u.user_id = ? AND ${where.join(' AND ')}`,
    params, sort, orderBy: SORTS[sort], described };
}

// What the dashboard's list shows (its filters and sort), one page at a time.
export function listJobs(db, query) {
  const { from, params, sort, orderBy, described } = jobSelection(query, uidOf(db));
  const limit = Math.min(Math.max(Number(query.get('limit')) || 50, 1), PAGE_LIMIT);
  const offset = Math.max(Number(query.get('offset')) || 0, 0);
  const total = db.prepare(`SELECT COUNT(*) AS n ${from}`).get(...params).n;
  const rows = db
    .prepare(
      `SELECT j.url, j.ats, j.board, j.company, j.title, j.location, j.region, j.workplace, u.status, u.manual_only AS manualOnly, j.first_seen AS firstSeen,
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
         j.last_seen AS lastSeen, u.status, u.manual_only AS manualOnly, u.source, d.description, d.description_file AS descriptionFile, d.describe_error AS describeError
       FROM user_jobs u JOIN jobs j ON j.url = u.url LEFT JOIN job_details d ON d.url = j.url WHERE u.user_id = ? AND j.url = ?`,
    )
    .get(uidOf(db), url);
  if (!row) throw fail(404, 'No job with that URL.');
  return { ...row, platform: platformName(row.ats), manualOnly: Boolean(row.manualOnly) };
}

/* ---------- applying: settings, spending, and what was answered ---------- */
const AI_MODELS = ['claude-haiku-5-5']; // Haiku only
// A person's prepaid AI credit in dollars (docs/multi-user.md): added by the admin minus what their AI use was charged.
// Null for the admin, whose AI is not limited by it.
export function walletOf(db) {
  const me = db.prepare('SELECT role FROM users WHERE id = ?').get(uidOf(db));
  if (!me || me.role === 'admin') return null;
  const added = db.prepare('SELECT COALESCE(SUM(amount_usd), 0) AS n FROM wallet_credits WHERE user_id = ?').get(uidOf(db)).n;
  const charged = db.prepare('SELECT COALESCE(SUM(charge_usd), 0) AS n FROM billing WHERE user_id = ?').get(uidOf(db)).n;
  return { added, charged, left: added - charged };
}

const SETTING_DEFAULTS = { title_include: [], title_exclude: [], spend_limit_usd: 5, ai_model: AI_MODELS[0], daily_limit: 50, per_company_daily_limit: 2, standard_answers: '', skip_citizen_required: false, skip_clearance_required: false };

export function readSettings(db) {
  const stored = Object.fromEntries(db.prepare('SELECT key, value FROM settings WHERE user_id = ?').all(uidOf(db)).map((r) => [r.key, JSON.parse(r.value)]));
  return { ...SETTING_DEFAULTS, ...stored };
}

const termList = (value) => (Array.isArray(value) ? value : String(value ?? '').split(/[,\n]/)).map((t) => String(t).trim()).filter(Boolean).slice(0, 100);
function positive(value, name) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw fail(400, `${name} must be a number, 0 or more.`);
  return n;
}

// Everyone but the admin: the AI model is not theirs to choose, and their spending limit can't be more than what is left
// in their wallet (it is set to that, and the reply says so).
export function saveSettings(db, body) {
  const clean = {};
  const wallet = walletOf(db);
  let capped = null;
  if ('titleInclude' in body) clean.title_include = termList(body.titleInclude);
  if ('titleExclude' in body) clean.title_exclude = termList(body.titleExclude);
  if ('spendLimit' in body) {
    clean.spend_limit_usd = positive(body.spendLimit, 'Spending limit');
    const left = wallet ? Math.max(Math.floor(wallet.left * 100) / 100, 0) : null;
    if (left != null && clean.spend_limit_usd > left) {
      capped = { asked: clean.spend_limit_usd, set: left };
      clean.spend_limit_usd = left;
    }
  }
  if ('dailyLimit' in body) clean.daily_limit = Math.floor(positive(body.dailyLimit, 'Daily limit'));
  if ('perCompanyLimit' in body) clean.per_company_daily_limit = Math.floor(positive(body.perCompanyLimit, 'Per-company limit'));
  if ('standardAnswers' in body) clean.standard_answers = String(body.standardAnswers ?? '').trim().slice(0, 5000);
  if ('skipCitizen' in body) clean.skip_citizen_required = Boolean(body.skipCitizen);
  if ('skipClearance' in body) clean.skip_clearance_required = Boolean(body.skipClearance);
  if ('model' in body && !wallet) {
    if (!AI_MODELS.includes(body.model)) throw fail(400, `Model must be one of: ${AI_MODELS.join(', ')}.`);
    clean.ai_model = body.model;
  }
  const put = db.prepare('INSERT INTO settings (user_id, key, value) VALUES (?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value');
  for (const [key, value] of Object.entries(clean)) put.run(uidOf(db), key, JSON.stringify(value));
  return capped ? { ...readSettings(db), limitCapped: capped } : readSettings(db);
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
  const spent = db.prepare('SELECT COALESCE(SUM(cost_usd), 0) AS total, COUNT(*) AS calls FROM ai_usage WHERE user_id = ?').get(uidOf(db));
  const byPurpose = db.prepare('SELECT purpose, model, COUNT(*) AS calls, SUM(input_tokens) AS input, SUM(output_tokens) AS output, SUM(cost_usd) AS cost FROM ai_usage WHERE user_id = ? GROUP BY purpose, model').all(uidOf(db));
  const counts = Object.fromEntries(db.prepare('SELECT status, COUNT(*) AS n FROM applications WHERE user_id = ? GROUP BY status').all(uidOf(db)).map((r) => [r.status, r.n]));
  const submitted = (counts.applied ?? 0) + (counts.unconfirmed ?? 0);
  const queueRows = db.prepare(`SELECT j.title, d.description, (d.description IS NOT NULL AND d.description <> '') AS described FROM user_jobs u JOIN jobs j ON j.url = u.url
    LEFT JOIN job_details d ON d.url = j.url WHERE u.user_id = ? AND j.closed_at IS NULL AND u.manual_only = 0 AND j.region = 'us' AND u.status IN ('New', 'ReadyToApply')
    AND j.ats IN ('greenhouse', 'ashby', 'lever', 'workday') AND j.apply_url LIKE 'http%'`).all(uidOf(db)).filter((r) => titleMatches(settings, r.title) && !ruledOut(settings, r.description));
  // The limits the admin set for this person (null: none), beside their own spending limit, and their prepaid wallet.
  const limits = db.prepare('SELECT ai_token_limit AS tokenLimit, ai_cost_limit_usd AS costLimit, ai_tokens_used AS tokensUsed FROM users WHERE id = ?').get(uidOf(db)) ?? {};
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
    pendingReview: db.prepare("SELECT COUNT(*) AS n FROM application_answers WHERE user_id = ? AND review = 'pending'").get(uidOf(db)).n,
    limits: { ...limits },
    wallet: walletOf(db),
  };
}

const APPLICATION_COLUMNS = `a.id, a.company, a.title, a.mode, a.status, a.reason, a.resume_source AS resumeSource, a.apply_url AS applyUrl, a.started_at AS startedAt, a.submitted_at AS submittedAt, u.status AS jobStatus`;

export function listApplications(db, query) {
  const status = query.get('status');
  const where = status ? 'AND a.status = ?' : '';
  return db.prepare(`SELECT ${APPLICATION_COLUMNS} FROM applications a LEFT JOIN user_jobs u ON u.url = a.job_url AND u.user_id = a.user_id
    WHERE a.user_id = ? ${where} ORDER BY a.id DESC LIMIT 100`)
    .all(uidOf(db), ...(status ? [status] : [])).map((a) => ({ ...a, canReapply: canReapply(a) }));
}

export function applicationDetail(db, id) {
  const application = db.prepare(`SELECT ${APPLICATION_COLUMNS} FROM applications a LEFT JOIN user_jobs u ON u.url = a.job_url AND u.user_id = a.user_id
    WHERE a.user_id = ? AND a.id = ?`).get(uidOf(db), Number(id));
  if (!application) throw fail(404, 'No such application.');
  const answers = db.prepare(`SELECT id, question, kind, options, answer, source, required, note, review, corrected_answer AS correctedAnswer FROM application_answers
    WHERE user_id = ? AND application_id = ? ORDER BY id`).all(uidOf(db), Number(id))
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
  const app = db.prepare('SELECT job_url, started_at FROM applications WHERE user_id = ? AND id = ?').get(uidOf(db), Number(id));
  if (!app?.job_url) return null;
  const started = Date.parse(app.started_at);
  const rows = db.prepare('SELECT folder_path, source, created_at FROM resumes WHERE user_id = ? AND job_url = ?').all(uidOf(db), app.job_url)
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
  return db.prepare(`SELECT a.id, a.question, a.answer, a.kind, p.company, p.title FROM application_answers a
    JOIN applications p ON p.id = a.application_id AND p.user_id = a.user_id
    WHERE a.user_id = ? AND a.review = 'pending' ORDER BY a.id DESC LIMIT 100`).all(uidOf(db));
}

const answerRow = (db, id) => {
  const row = db.prepare('SELECT id, question, answer, kind, options, application_id AS applicationId FROM application_answers WHERE user_id = ? AND id = ?').get(uidOf(db), Number(id));
  if (!row) throw fail(404, 'No such answer.');
  return row;
};

// The name entries come from the person's account (users.name): only the admin changes them. Same list as server/store.py.
export const LOCKED_BANK = new Set(['first_name', 'last_name', 'full_name', 'preferred_name', 'legal_name']);

// Writes an answer to the person's bank as theirs, on the entry with this wording if there is one, so the filler uses
// it from now on. A locked entry (their name) is refused.
function saveToBank(db, row, answer, now) {
  const alias = globalThis.JAFMatch.normalize(row.question);
  const stamp = now.getTime();
  const existing = db.prepare('SELECT data FROM answer_bank WHERE user_id = ?').all(uidOf(db)).map((r) => JSON.parse(r.data)).find((e) => (e.aliases ?? []).includes(alias));
  if (existing && LOCKED_BANK.has(existing.id)) throw fail(403, 'Your name is locked. Ask the admin to change it.');
  // Approving or correcting the AI's saved answer makes it the person's own: no longer "auto".
  const entry = existing
    ? { ...existing, answer, updatedAt: stamp, auto: false }
    : { id: `reviewed_${row.id}`, q: row.question, aliases: [alias], notAliases: [], answer, hints: [], verify: false, options: JSON.parse(row.options || '[]'), uses: 0, createdAt: stamp, updatedAt: stamp };
  db.prepare(`INSERT INTO answer_bank (user_id, id, q, answer, data, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, id) DO UPDATE SET q = excluded.q, answer = excluded.answer, data = excluded.data, updated_at = excluded.updated_at`)
    .run(uidOf(db), entry.id, entry.q, entry.answer, JSON.stringify(entry), now.toISOString());
  return entry;
}

// Your review of an AI answer. Approving or correcting it puts it in the answer bank, written as yours.
export function reviewAnswer(db, { id, action, answer }, now = new Date()) {
  const row = answerRow(db, id);
  if (action === 'reject') {
    db.prepare("UPDATE application_answers SET review = 'rejected' WHERE user_id = ? AND id = ?").run(uidOf(db), row.id);
    // The AI's answer saved to the bank by itself (an "auto" entry, docs/no-stop-filler.md step 3) goes with it, so the
    // next form asks again. An entry the person made or approved stays.
    const alias = globalThis.JAFMatch.normalize(row.question);
    const auto = db.prepare('SELECT id, data FROM answer_bank WHERE user_id = ?').all(uidOf(db)).map((r) => JSON.parse(r.data))
      .find((e) => e.auto && (e.aliases ?? []).includes(alias));
    if (auto) db.prepare('DELETE FROM answer_bank WHERE user_id = ? AND id = ?').run(uidOf(db), auto.id);
    return { ok: true, removed: auto ? auto.id : null };
  }
  if (!['approve', 'correct'].includes(action)) throw fail(400, 'Action must be approve, correct or reject.');
  const finalAnswer = action === 'correct' ? String(answer ?? '').trim() : row.answer;
  if (!finalAnswer) throw fail(400, 'Enter the corrected answer.');
  const entry = saveToBank(db, row, finalAnswer, now);
  db.prepare('UPDATE application_answers SET review = ?, corrected_answer = ? WHERE user_id = ? AND id = ?').run(action === 'correct' ? 'corrected' : 'approved', action === 'correct' ? finalAnswer : null, uidOf(db), row.id);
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
  db.prepare("UPDATE application_answers SET corrected_answer = ?, review = CASE WHEN review IS NULL THEN NULL ELSE 'corrected' END WHERE user_id = ? AND id = ?").run(finalAnswer, uidOf(db), row.id);
  return { ok: true, entryId: entry.id };
}

// Applied and Unconfirmed may already be with the employer, so those can never be sent again from here.
const NEVER_REAPPLY = new Set(['applied', 'unconfirmed', 'submitting', 'in_progress']);
const JOB_BUSY = new Set(['Applied', 'Unconfirmed', 'Applying', 'ReadyToApply']);
// Never for anything that reached Submit, even if a later step (like an email code) needs you.
const canReapply = (a) => !a.submittedAt && !NEVER_REAPPLY.has(a.status) && !JOB_BUSY.has(a.jobStatus);

// Puts a job back in the queue as ReadyToApply, so it comes before every New job (placed among the ready ones by posting date).
export function reapply(db, { id }) {
  const app = db.prepare(`SELECT a.status, a.job_url AS url, u.status AS jobStatus, j.title, d.description,
    (SELECT COUNT(*) FROM applications s WHERE s.user_id = a.user_id AND s.job_url = a.job_url AND s.submitted_at IS NOT NULL) AS sent
    FROM applications a JOIN jobs j ON j.url = a.job_url LEFT JOIN user_jobs u ON u.url = a.job_url AND u.user_id = a.user_id
    LEFT JOIN job_details d ON d.url = j.url WHERE a.user_id = ? AND a.id = ?`).get(uidOf(db), Number(id));
  if (!app) throw fail(404, 'No such application.');
  if (app.sent || NEVER_REAPPLY.has(app.status) || app.jobStatus === 'Applied' || app.jobStatus === 'Unconfirmed') throw fail(409, 'This job may already be with the employer, so it can\'t be sent again.');
  if (app.jobStatus === 'Applying') throw fail(409, 'This job is in a running batch.');
  const limit = ruledOut(readSettings(db), app.description);
  if (limit) throw fail(409, `This job ${limit}, so your settings skip it.`);
  const stamp = new Date().toISOString();
  db.prepare(`INSERT INTO user_jobs (user_id, url, status, added_at, updated_at) VALUES (?, ?, 'ReadyToApply', ?, ?)
    ON CONFLICT(user_id, url) DO UPDATE SET status = 'ReadyToApply', updated_at = excluded.updated_at`).run(uidOf(db), app.url, stamp, stamp);
  db.prepare('UPDATE jobs SET closed_at = NULL WHERE url = ?').run(app.url);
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

function boardsView(db, boards = null) {
  const counts = Object.fromEntries(db.prepare('SELECT ats, board, COUNT(*) AS n FROM jobs WHERE closed_at IS NULL GROUP BY ats, board').all().map((r) => [`${r.ats}/${r.board}`, r.n]));
  return (boards ?? listBoards(db)).map((b) => ({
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

async function readJson(req, limit = 20_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw fail(413, 'Request too large.');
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

// Who may use the dashboard: a person's key; the sign-in gateway, which proves itself with its own secret and names the
// person it checked (password and code); or, on this machine, the admin's sign-in cookie from the one-time link the
// launcher opens.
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
// Every request is one person's, and everything it reads or changes is theirs (forUser). Postings, boards and the
// app's own controls are shared; changing boards, the schedule or closing the app is for the admin only.
export function createApp({ db, config, runner, schedule, readPage = () => readFileSync(PAGE, 'utf8'), now = () => new Date(), fetchImpl = fetch,
  resumeDirs = [join(dirname(config.dbPath ?? '.'), 'resumes'), join(dirname(config.root ?? '.'), 'private')], accessKey, gatewaySecret = null,
  // Job-site accounts' key (private/site-accounts.key in the project folder), read the first time it's needed.
  accountsKey = null }) {
  if (!accessKey) throw new Error('The dashboard needs an access key.');
  let siteKeyCache = accountsKey;
  const siteAccountsKey = () => (siteKeyCache ??= loadAccountsKey(dirname(config.root ?? '.')));
  const usedLinks = new Map(); // signature -> time, so each one-time link works once
  const cookieName = (req) => `ja_dash_${req.socket.localPort}`; // cookies ignore the port, and several copies can share a browser
  const person = (where, ...values) => db.prepare(`SELECT id, name, role, folder FROM users WHERE (${where}) AND status = 'approved'`).get(...values) ?? null;
  // Who is asking, or null. A request saying it is someone (a key, or the gateway's header) is only ever that person
  // or no one: it never falls back to the cookie.
  const signedInAs = (req) => {
    const key = req.headers[HEADER.toLowerCase()];
    if (key) return person('key_hash = ? OR ext_key_hash = ?', fingerprint(key), fingerprint(key));
    const gateway = req.headers['x-job-apply-gateway'];
    if (gateway) {
      const secret = typeof gatewaySecret === 'function' ? gatewaySecret() : gatewaySecret;
      return secret && sameSecret(secret, gateway) ? person('id = ?', String(req.headers['x-job-apply-user'] ?? '')) : null;
    }
    const [uid = '', t = '', sig] = (cookieValue(req, cookieName(req)) ?? '').split('.');
    const age = now().getTime() - Number(t);
    const fresh = uid && /^\d+$/.test(t) && sameSecret(sign(accessKey, `session:${uid}:${t}`), sig) && age >= -60_000 && age < SESSION_MS;
    return fresh ? person('id = ?', uid) : null;
  };
  // The launcher's one-time link signs the admin in on this machine (the admin's copy key signs it).
  const openLink = (req, res, url) => {
    const t = url.searchParams.get('t') ?? '';
    const sig = url.searchParams.get('sig') ?? '';
    const at = now().getTime();
    for (const [s, when] of usedLinks) if (at - when > OPEN_LINK_MS * 2) usedLinks.delete(s);
    const fresh = /^\d+$/.test(t) && Math.abs(at - Number(t)) <= OPEN_LINK_MS;
    const admin = adminId(db);
    if (!fresh || !admin || usedLinks.has(sig) || !sameSecret(sign(accessKey, `open:${t}`), sig)) return send(res, 401, SIGNED_OUT_PAGE, 'text/html; charset=utf-8');
    usedLinks.set(sig, at);
    const session = `${admin}.${at}.${sign(accessKey, `session:${admin}:${at}`)}`;
    // A page that moves on to the dashboard itself, not a redirect, so the browser sends the SameSite=Strict cookie.
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS,
      'Set-Cookie': `${cookieName(req)}=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}` });
    return res.end('<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/"><title>Job Apply</title>Opening the dashboard…');
  };
  const adminOnly = (me) => {
    if (me.role !== 'admin') throw fail(403, 'Only the admin can change this.');
  };
  // The admin's resumes are where config.json says; everyone else's are in their own folder.
  const resumeDirsFor = (me) => (me.folder && me.folder !== '.' ? [join(dirname(config.dbPath ?? '.'), 'users', me.id, 'resumes')] : resumeDirs);
  const routes = {
    // via: 'gateway' when the page was reached through the sign-in gateway, whose own pages (like /gateway/admin) are then a link away.
    'GET /api/me': ({ me, via }) => ({ id: me.id, name: me.name, role: me.role, via }),
    'GET /api/summary': ({ my, me }) => ({ ...summary(my, { now: now() }), runs: runner.recent(8, me.id) }),
    'GET /api/jobs': ({ my, query }) => listJobs(my, query),
    'GET /api/job': ({ my, query }) => jobDetail(my, query.get('url') ?? ''),
    'POST /api/status': ({ my, body }) => {
      try {
        return { status: setStatus(my, String(body.url ?? ''), body.status) };
      } catch (e) {
        throw fail(400, e.message);
      }
    },
    'GET /api/run': ({ me }) => runner.snapshot(me.id),
    'POST /api/run': ({ my, me, body }) => {
      // Searches for everyone but admins run in their own Smart Filler; an admin chooses (where: 'chrome' | 'server').
      if (EXTENSION_TASKS.has(body.task) && (me.role !== 'admin' || body.where === 'chrome')) return askExtension(my, me, body.task, body, now());
      if (me.role !== 'admin') throw fail(403, 'This runs on the server for admins only.');
      if (body.task === 'searches') {
        const wanted = Array.isArray(body.ids) ? new Set(body.ids.map(Number)) : null;
        const searches = listSearches(my).filter((s) => !wanted || wanted.has(s.id));
        const result = runner.start('searches', { searches }, { user: me.id });
        touchSearches(my, searches.map((s) => s.id), now());
        return result;
      }
      if (body.task === 'findJobs') {
        const searches = listSearches(my);
        const result = runner.start('findJobs', { searches, boards: listBoards(db).length }, { user: me.id });
        touchSearches(my, searches.map((s) => s.id), now());
        return result;
      }
      // A crawl of one saved search must be one of this person's.
      if (body.task === 'crawl' && body.searchId && !listSearches(my).some((s) => s.id === Number(body.searchId))) throw fail(404, 'No such saved search.');
      const result = runner.start(body.task, body, { user: me.id });
      if (body.task === 'crawl' && body.searchId) touchSearches(my, [Number(body.searchId)], now());
      return result;
    },
    'GET /api/searches': ({ my }) => listSearches(my),
    'POST /api/searches': ({ my, body }) => {
      try {
        saveSearch(my, cleanSearch(body, config), now());
      } catch (e) {
        throw fail(e.status ?? 400, e.message);
      }
      return listSearches(my);
    },
    'POST /api/searches/delete': ({ my, body }) => {
      if (!deleteSearch(my, Number(body.id))) throw fail(404, 'No such saved search.');
      return listSearches(my);
    },
    // Admins see and change the shared list the server polls; everyone else, the boards their Smart Filler reads.
    'GET /api/boards': ({ my, me }) => boardsView(db, me.role === 'admin' ? null : followedBoards(my, now())),
    'POST /api/boards': ({ my, me, body }) => {
      const url = String(body.url ?? '').trim();
      if (!/^https?:\/\//i.test(url)) throw fail(400, 'Paste a company job-board URL, for example https://jobs.lever.co/acme');
      if (me.role !== 'admin') return { added: followBoard(my, url, now()), boards: boardsView(db, followedBoards(my, now())) };
      const { found, added } = importBoards(db, [url]);
      if (!found) throw fail(400, 'Not a supported board URL. Supported: Greenhouse (boards.greenhouse.io/company), Lever (jobs.lever.co/company), Ashby (jobs.ashbyhq.com/company).');
      return { added, boards: boardsView(db) };
    },
    'POST /api/boards/delete': ({ my, me, body }) => {
      if (me.role !== 'admin') {
        if (!unfollowBoard(my, { ats: body.ats, region: body.region ?? '', slug: body.slug })) throw fail(404, 'No such board.');
        return boardsView(db, followedBoards(my, now()));
      }
      if (!removeBoard(db, { ats: body.ats, region: body.region ?? '', slug: body.slug })) throw fail(404, 'No such board.');
      return boardsView(db);
    },
    // What Smart Filler in this person's Chrome was asked and did, and whether a new search may start.
    'GET /api/ext/status': ({ my, me }) => ({ ...extensionStatus(my), allowed: crawlAllowed(my, me, now()), admin: me.role === 'admin' }),
    // Smart Filler's settings live here; the extension reads them (GET /ext/crawl/settings).
    'GET /api/filler-settings': ({ my }) => readFillerSettings(my),
    'POST /api/filler-settings': ({ my, body }) => saveFillerSettings(my, body),
    ...extensionRoutes({ bigTech: () => loadBigTech(config), now, accountsKey: siteAccountsKey }),
    'POST /api/run/stop': ({ me }) => runner.stop(me.id),
    // The app's processes, setup checks and Close app are the admin's alone.
    'GET /api/app': ({ me }) => {
      adminOnly(me);
      return { ...appStatus(dirname(config.dbPath ?? '.')), canClose: Boolean(process.env.JOB_APPLY_CONFIG) };
    },
    'POST /api/app/close': ({ me }) => {
      adminOnly(me);
      return requestClose(dirname(config.dbPath ?? '.'));
    },
    'GET /api/apply': ({ my }) => applyView(my),
    'POST /api/settings': ({ my, body }) => saveSettings(my, body),
    'GET /api/applications': ({ my, query }) => listApplications(my, query),
    'GET /api/application': ({ my, query }) => applicationDetail(my, query.get('id')),
    'GET /api/review': ({ my }) => pendingAnswers(my),
    'POST /api/review': ({ my, body }) => reviewAnswer(my, body, now()),
    'POST /api/answer': ({ my, body }) => editAnswer(my, body, now()),
    'POST /api/reapply': ({ my, body }) => reapply(my, body),
    'POST /api/queue/move': ({ my, body }) => moveJob(my, body),
    // Take jobs off the list to apply to (they become Skipped): the ones ticked in the list, or the whole queue.
    'POST /api/jobs/skip': ({ my, body }) => {
      if (!Array.isArray(body.urls) || !body.urls.length) throw fail(400, 'Tick the jobs to remove first.');
      if (body.urls.length > 1000) throw fail(400, 'At most 1000 jobs at a time.');
      return { skipped: skipJobs(my, body.urls, now()) };
    },
    'POST /api/queue/clear': ({ my }) => ({ skipped: skipJobs(my, null, now()) }),
    // Saved queue orders: save the apply order, put it back, or reorder the queue by the list's filters and sort.
    'GET /api/queue/orders': ({ my }) => listQueueOrders(my),
    'POST /api/queue/orders/save': ({ my, body }) => saveQueueOrder(my, body, now()),
    'POST /api/queue/orders/restore': ({ my, body }) => restoreQueueOrder(my, body.id, now()),
    'POST /api/queue/orders/delete': ({ my, body }) => deleteQueueOrder(my, body.id),
    'POST /api/queue/apply-sort': ({ my, me, body }) => {
      const query = new URLSearchParams(Object.entries(body.filters ?? {}).filter(([, v]) => v).map(([k, v]) => [k, String(v)]));
      query.set('sort', String(body.sort ?? 'custom'));
      const selection = jobSelection(query, me.id);
      if (selection.sort === 'custom' && ![...query.keys()].some((k) => k !== 'sort')) throw fail(400, 'Choose a sort or a filter first: the list is already in Queue order.');
      return applySortToQueue(my, { ...selection, label: String(body.label ?? selection.sort).slice(0, 200) }, now());
    },
    // Jobs added by hand: one or more links, separated by commas.
    'POST /api/jobs/add': ({ my, body }) => addJobs(my, body.urls, { bigTech: loadBigTech(config), fetchImpl, now }),
    'GET /api/schedule': () => scheduleInfo(schedule),
    'POST /api/schedule': async ({ me, body }) => {
      adminOnly(me);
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
      const me = signedInAs(req);
      if (!me) {
        if (req.method === 'GET' && url.pathname === '/') return send(res, 401, SIGNED_OUT_PAGE, 'text/html; charset=utf-8');
        throw fail(401, 'Not signed in. Open the dashboard with Job Apply.');
      }
      const my = forUser(db, me.id);
      if (req.method === 'GET' && url.pathname === '/') return send(res, 200, readPage(), 'text/html; charset=utf-8');
      // Opens in Chrome's PDF viewer ("inline"), not as a download.
      if (req.method === 'GET' && url.pathname === '/api/application/resume') {
        const file = resumeFile(my, url.searchParams.get('id'), resumeDirsFor(me));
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
        // What Smart Filler found (jobs, posting text) is far bigger than a button's request.
        body = await readJson(req, url.pathname.startsWith('/ext/crawl/') ? 8_000_000 : 20_000);
      }
      const result = await route({ query: url.searchParams, body, me, my, via: req.headers['x-job-apply-gateway'] ? 'gateway' : 'dashboard' });
      // Who did what (user_activity): every change a person makes on the dashboard, by its path, with only the ids or
      // URL it was about, never what was typed.
      if (req.method === 'POST') {
        try {
          const target = ['url', 'id', 'searchId', 'task'].map((k) => body[k]).find((v) => v != null && v !== '');
          my.prepare('INSERT INTO user_activity (user_id, at, action, target, ip, via) VALUES (?, ?, ?, ?, ?, ?)')
            .run(me.id, now().toISOString(), `dashboard${url.pathname}`.slice(0, 120), target == null ? null : String(target).slice(0, 500),
              String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',').pop().trim().slice(0, 64), req.headers['x-job-apply-gateway'] ? 'gateway' : 'dashboard');
        } catch {
          // the log never stops a request
        }
      }
      send(res, 200, result);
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
  const admin = db.prepare("SELECT id FROM users WHERE role = 'admin' AND status = 'approved' AND key_hash IS NULL ORDER BY created_at LIMIT 1").get();
  if (admin) db.prepare('UPDATE users SET key_hash = ?, key_created_at = ? WHERE id = ?').run(fingerprint(accessKey), new Date().toISOString(), admin.id);
  // The gateway proves who it signed in with this secret (private/gateway-secret, next to the access key).
  // Read when needed (at most every 30 seconds), so a gateway started after the dashboard is known without a restart.
  let secretAt = 0;
  let secret = null;
  const gatewaySecret = () => {
    if (Date.now() - secretAt > 30_000) {
      secret = loadGatewaySecret();
      secretAt = Date.now();
    }
    return secret;
  };
  const app = createApp({ db, config, runner, schedule: (args) => scheduleCommand(args, { config }), accessKey, gatewaySecret });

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
