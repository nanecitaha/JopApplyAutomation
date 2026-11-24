// Acceptance tests for work item 20261123-workday-account-creator (work/20261123-workday-account-creator/spec.md):
// Workday accounts are made, waited on while the person verifies them, signed back into and signed into again next
// time, with default settings, in both kinds of run:
// - the extension: the real Smart Filler code (filler/workday/run.js) in a real headless Chrome tab, driven over CDP the
//   way chrome.debugger drives it. Its job-site account lookups and saves go to the real dashboard (finder's createApp,
//   real settings and real encryption), as the gateway forwards /ext/accounts/* there;
// - a batch run: the real command (node smart-filler/src/cli.js fill ... --headless --no-ai) in its own Chrome, with a
//   throwaway config, database and browser profile, and no Gmail.
// Both run against the mock Workday site on localhost (smart-filler/mock/mock-workday.js). Nothing is submitted, no real
// site is reached, and the person's real files (private/, data/) are never touched.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startMock } from '../mock/mock-workday.js';
import { ADMIN, KEY, OTHER, OTHER_KEY, addPerson, openTestDb } from '../../finder/test/helpers.js';
import { readFillerSettings, saveFillerSettings } from '../../finder/src/extCrawl.js';
import { createRunner } from '../../finder/src/runner.js';
import { loadAccountsKey, siteAccount } from '../../finder/src/siteAccounts.js';
import { createApp } from '../../finder/src/ui.js';

// As in the extension: match.js is loaded first, and the engine's copy is told it isn't on the server.
globalThis.SFExtension = true;
createRequire(import.meta.url)('../../filler/lib/match.js');
const M = globalThis.JAFMatch;
const { fillWorkday } = await import('../../filler/workday/run.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const CLI = join(REPO, 'smart-filler', 'src', 'cli.js');
const ID = '20261123-workday-account-creator';
const SITE = '127.0.0.1'; // the mock's host: an account belongs to the host it was made on
const CODE = '246810'; // the code the mock site "emails" (its log.code)
const ADMIN_JOBS_EMAIL = 'admin-jobs@example.test'; // accounts.email in the batch run's private/config.json
const THEIR_EMAIL = 'other@example.test'; // an ordinary person's sign-in email
const GATEWAY = 'acceptance-gateway-secret';
const MINUTES = 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const signupsOf = (mock) => mock.log.signups ?? [];
// One of the mock site's pages that a test uses as a person would (opening a link, typing a code, being signed out).
async function onMock(mock, path, what) {
  const res = await fetch(mock.base + path);
  assert.equal(res.status, 200, `the mock Workday site has ${path}: ${what}`);
}

// The answer bank of a test person: the standard entries, answered, plus the two questions the mock asks that a bank
// would hold once answered (so a run with no AI still reaches Review).
function bankEntries() {
  const bank = M.seedBank().entries;
  const answers = { first_name: 'Testy', last_name: 'Tester', full_name: 'Testy Tester', email: 'testy@example.com', phone: '5555550123',
    city: 'Springfield', state: 'CA', address: '1 Test St', zip: '90000', linkedin: 'https://linkedin.com/in/testy',
    work_auth: 'Yes', sponsorship: 'No', salary: '150000', how_heard: 'Indeed', preferred_name: 'Testy' };
  for (const [id, a] of Object.entries(answers)) if (bank[id]) bank[id].answer = a;
  const add = (id, q, answer) => { bank[id] = { id, q, aliases: [M.normalize(q)], notAliases: [], answer, hints: [], verify: false, options: [], uses: 1 }; };
  add('l_consent', 'Yes, I have read and consent to the terms and conditions', 'Yes');
  add('l_no_disability', 'No, I do not have a disability and have not had one in the past', 'Yes');
  add('l_worked_acme', 'Have you ever worked for Acme or any of its affiliated companies?', 'No');
  add('l_why_acme', 'Why are you interested in working at Acme?', 'I build .NET services like the ones this team runs.');
  return bank;
}

const strongPassword = (p) => typeof p === 'string' && p.length >= 12 && /[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p);

// When each sign-in reached the mock site (the mock records only sign-ins it accepted).
function watchSignins(mock) {
  const times = [];
  const timer = setInterval(() => { while (times.length < mock.log.signins.length) times.push(Date.now()); }, 100);
  return { times, stop: () => clearInterval(timer) };
}

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
const close = (server) => new Promise((resolve) => server.close(() => resolve()));

let browser;
before(async () => { browser = await chromium.launch({ headless: true, channel: 'chrome' }); });
after(async () => { await browser?.close(); });

// ---------- the extension's side: the dashboard, the website, and Smart Filler in a tab ----------

// The real dashboard (finder), with one ordinary person who has saved nothing: their settings are the defaults.
async function startDashboard() {
  const dir = mkdtempSync(join(tmpdir(), 'acc-sf-dash-'));
  const db = await openTestDb(join(dir, 'jobs.db'));
  const theirs = addPerson(db, OTHER, { key: OTHER_KEY, name: 'Other Person', email: THEIR_EMAIL });
  const key = randomBytes(32);
  const runner = createRunner({ config: { root: '/proj' }, cliPath: '/proj/src/cli.js', historyPath: join(dir, 'runs.jsonl'), spawnImpl: () => { throw new Error('no runs in this test'); } });
  const server = createApp({ db: db.raw, config: { root: '/proj', dbPath: join(dir, 'jobs.db') }, runner, schedule: async () => '', readPage: () => '',
    accessKey: KEY, gatewaySecret: GATEWAY, accountsKey: key });
  const base = await listen(server);
  // As the gateway forwards a signed-in person's /ext/ calls.
  const as = { 'X-Job-Apply-Gateway': GATEWAY, 'X-Job-Apply-User': OTHER };
  return {
    db, theirs, key, base, as,
    rows: () => db.raw.prepare('SELECT * FROM accounts WHERE user_id = ?').all(OTHER),
    // Their account on the mock site as Smart Filler is handed it (the password opened with the app's key).
    account: () => siteAccount(theirs, key, readFillerSettings(theirs), SITE),
    close: async () => { await close(server); db.raw.close(); },
  };
}

// The website's server as Smart Filler reaches it through /ext/. Job-site accounts are answered by the real dashboard.
// The rest is a stand-in: the AI (a paid API, so faked here: it answers only the mock's two open questions), the
// tailored resume, the skip rules and the run record.
async function startWebsite(dash) {
  const seen = { paths: [], records: [], saves: [] };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', async () => {
      const u = new URL(req.url, 'http://x');
      seen.paths.push(u.pathname);
      const json = (v, status = 200) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(v)); };
      const data = body ? JSON.parse(body) : {};
      try {
        if (u.pathname === '/accounts/site' || u.pathname === '/accounts/save') {
          if (u.pathname === '/accounts/save') seen.saves.push(data);
          const r = await fetch(`${dash.base}/ext${u.pathname}${u.search}`, req.method === 'POST'
            ? { method: 'POST', headers: { ...dash.as, 'Content-Type': 'application/json' }, body }
            : { headers: dash.as });
          res.statusCode = r.status;
          res.setHeader('Content-Type', 'application/json');
          return res.end(await r.text());
        }
        if (u.pathname === '/experience') return json({ experience: null });
        if (u.pathname === '/tech-stack') return json({ ok: true, tools: ['C#', '.NET'] });
        if (u.pathname === '/ai/answer') {
          const answers = {};
          for (const q of data.questions) {
            if (/worked for acme/i.test(q.question)) answers[q.id] = { status: 'answered', answer: 'No' };
            else if (/why are you interested/i.test(q.question)) answers[q.id] = { status: 'answered', answer: 'I build .NET services like the ones this team runs.' };
            else answers[q.id] = { status: 'unknown', reason: 'Not in the resume.' };
          }
          return json({ ok: true, answers });
        }
        if (u.pathname.startsWith('/ai/')) return json({ ok: false, message: 'not in this test' });
        if (u.pathname === '/job-check') return json({ skipReason: null });
        if (u.pathname === '/smart-fill/record') { seen.records.push(data); return json({ ok: true, fields: 1, calls: 0 }); }
        json({ ok: false }, 404);
      } catch (e) {
        json({ ok: false, message: e.message }, 502);
      }
    });
  });
  const base = await listen(server);
  return { seen, base, close: () => close(server) };
}

const headers = async (h = {}) => ({ ...h, 'X-Job-Apply-Key': 'test-key', 'X-Job-Apply-Device': 'acceptance' });
const pdf = { name: 'resume.pdf', type: 'application/pdf', b64: Buffer.from('%PDF-1.4 test').toString('base64'), source: 'tailored' };

// Chrome's debugger API, played by a CDP session to the page.
async function transportFor(page) {
  const session = await page.context().newCDPSession(page);
  const handlers = [];
  const closers = [];
  for (const event of ['Page.frameNavigated', 'Page.navigatedWithinDocument', 'Page.domContentEventFired', 'Page.loadEventFired']) {
    session.on(event, (params) => { for (const fn of handlers) fn(event, params); });
  }
  page.on('close', () => { for (const fn of closers) fn(); });
  return { send: (m, p) => session.send(m, p), onEvent: (fn) => handlers.push(fn), onClose: (fn) => closers.push(fn) };
}

// What the run printed to the console, kept while it runs (the console is still printed).
function captureConsole(lines) {
  const kept = {};
  for (const name of ['log', 'info', 'warn', 'error', 'debug']) {
    kept[name] = console[name];
    console[name] = (...args) => { lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')); kept[name](...args); };
  }
  return () => Object.assign(console, kept);
}

// One Fill in the person's tab. ask: the panel's questions ({ kind, text, signal? }); its answer is what the person gave.
// Returns the result, what the panel showed (said, asked), the console, and the run records sent to the website.
async function extensionRun(mock, site, path, { ask = async () => null, signInWait } = {}) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const said = [];
  const asked = [];
  const consoleLines = [];
  const recordsBefore = site.seen.records.length;
  const restore = captureConsole(consoleLines);
  try {
    const r = await fillWorkday({ transport: await transportFor(page), url: mock.base + path, base: site.base, headers, bank: bankEntries(),
      getResume: async () => pdf, say: (t) => said.push(String(t)),
      ask: (q) => { asked.push({ kind: q.kind, text: String(q.text ?? ''), at: Date.now() }); return ask(q); },
      ...(signInWait ? { signInWait } : {}) });
    return { r, said, asked, console: consoleLines, records: site.seen.records.slice(recordsBefore) };
  } finally {
    restore();
    await ctx.close();
  }
}

// The person leaves the panel's question alone: it is answered only when the run takes it away (its signal).
const untouched = (q) => new Promise((resolve) => q.signal?.addEventListener('abort', () => resolve(null), { once: true }));

// AC-11, the extension: the password is in none of what the person or the record sees.
function assertNoPasswordInExtension(run, password) {
  assert.ok(password && password.length >= 8, 'the test knows the password the site got');
  const seen = {
    'console output': run.console.join('\n'),
    "panel's messages": [...run.said, ...run.asked.map((a) => a.text)].join('\n'),
    'run result': JSON.stringify(run.r),
    'run report and audit events sent to the website': JSON.stringify(run.records),
  };
  for (const [where, text] of Object.entries(seen)) assert.ok(!text.includes(password), `the password appears in the ${where}`);
}

async function extensionSetup() {
  const mock = await startMock();
  const dash = await startDashboard();
  const site = await startWebsite(dash);
  return { mock, dash, site, close: async () => { mock.server.close(); await site.close(); await dash.close(); } };
}

// ---------- the batch run's side: a config, a database and the command ----------

// The Python app server, played by a stand-in: no cover letter, no tailored resume (the backup is used), no skip rule.
// The run uses no AI (--no-ai).
async function startAppStandIn() {
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      const path = new URL(req.url, 'http://x').pathname;
      if (path === '/tech-stack') return res.end(JSON.stringify({ ok: false, message: 'no tech stack in this test' }));
      if (path === '/job-check') return res.end(JSON.stringify({ skipReason: null }));
      res.statusCode = 404;
      res.end(JSON.stringify({ ok: false, message: 'not in this test' }));
    });
  });
  const base = await listen(server);
  return { base, close: () => close(server) };
}

// A throwaway install for one test: <T>/private/config.json (so the key for others' passwords is
// <T>/private/site-accounts.key), its database with the admin and one ordinary person, the person's answer bank, a
// backup resume, a Chrome profile, and no Gmail. person: whose run it is (ADMIN or OTHER).
async function batchSetup({ person = ADMIN, accounts = {} } = {}) {
  const T = mkdtempSync(join(tmpdir(), 'acc-batch-'));
  mkdirSync(join(T, 'private'));
  const dbPath = join(T, 'jobs.db');
  const db = await openTestDb(dbPath);
  const theirs = addPerson(db, OTHER, { key: OTHER_KEY, name: 'Other Person', email: THEIR_EMAIL });
  const insert = db.raw.prepare('INSERT INTO answer_bank (user_id, id, q, answer, data, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
  for (const e of Object.values(bankEntries())) insert.run(person, e.id, e.q, String(e.answer ?? ''), JSON.stringify(e), '2026-11-23T00:00:00Z');
  writeFileSync(join(T, 'resume.pdf'), '%PDF-1.4 test');
  const email = person === ADMIN ? ADMIN_JOBS_EMAIL : THEIR_EMAIL;
  const configPath = join(T, 'private', 'config.json');
  writeFileSync(configPath, JSON.stringify({ db_path: dbPath, backup_resume_path: join(T, 'resume.pdf'), experience_path: join(T, 'no-experience.json'),
    accounts: { email, profile_dir: join(T, 'profile'), gmail_file: join(T, 'no-gmail.json'), ...accounts } }));
  const app = await startAppStandIn();
  const runs = [];
  return {
    T, db, theirs, my: person === ADMIN ? db : theirs, person, email, configPath, app, runs,
    row: () => db.raw.prepare('SELECT * FROM accounts WHERE user_id = ? AND site_key = ?').get(person, SITE) ?? null,
    // The saved password as the app reads it back: the admin's in plain text, anyone else's opened with the key.
    savedPassword() {
      if (person === ADMIN) return this.row()?.password ?? null;
      const keyFile = join(T, 'private', 'site-accounts.key');
      if (!existsSync(keyFile)) return null;
      return siteAccount(theirs, loadAccountsKey(T), readFillerSettings(theirs), SITE).password;
    },
    close: async () => { await Promise.all(runs.map((r) => r.stop())); await app.close(); db.raw.close(); },
  };
}

const live = new Set();
process.on('exit', () => { for (const child of live) { try { child.kill('SIGTERM'); } catch { /* gone */ } } });

// One batch run: node smart-filler/src/cli.js fill <mock job> --headless --no-ai --status-file <f> --server <stand-in>.
// Every version of the status file is kept, with when it was first seen.
function startBatch(h, mock, path, { waitMs = null, maxMs = 6 * MINUTES } = {}) {
  const statusFile = join(h.T, `status-${h.runs.length + 1}.json`);
  const args = [CLI, 'fill', mock.base + path, '--headless', '--no-ai', '--status-file', statusFile, '--server', h.app.base];
  if (waitMs != null) args.push('--sign-in-wait-ms', String(waitMs));
  const env = { ...process.env, JOB_APPLY_CONFIG: h.configPath, JOB_APPLY_KEY: 'acceptance-test-key' };
  delete env.JOB_APPLY_USER;
  if (h.person !== ADMIN) env.JOB_APPLY_USER = h.person;
  const child = spawn(process.execPath, args, { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
  live.add(child);
  const run = { out: '', statuses: [], code: undefined, startedAt: Date.now(), endedAt: null };
  child.stdout.on('data', (d) => { run.out += d; });
  child.stderr.on('data', (d) => { run.out += d; });
  let last = '';
  const read = () => {
    try {
      const text = readFileSync(statusFile, 'utf8');
      if (text !== last) { const s = JSON.parse(text); last = text; run.statuses.push({ ...s, seenAt: Date.now() }); }
    } catch { /* not written yet, or half written */ }
  };
  const poll = setInterval(read, 100);
  const killer = setTimeout(() => child.kill('SIGTERM'), maxMs);
  run.done = new Promise((resolve) => child.on('close', (code) => {
    clearInterval(poll);
    clearTimeout(killer);
    read();
    live.delete(child);
    Object.assign(run, { code, endedAt: Date.now() });
    resolve(run);
  }));
  run.final = () => run.statuses.at(-1) ?? null;
  run.tail = () => `statuses: ${JSON.stringify(run.statuses.map((s) => [s.state, s.status, s.message]))}\noutput:\n${run.out.slice(-3000)}`;
  run.waitFor = async (pred, ms, what) => {
    const end = Date.now() + ms;
    while (Date.now() < end && run.code === undefined && !run.statuses.some(pred)) await sleep(100);
    const hit = run.statuses.find(pred);
    if (!hit) assert.fail(`${what}: not seen in the status file.\n${run.tail()}`);
    return hit;
  };
  run.finish = async (ms = 5 * MINUTES) => {
    const timer = sleep(ms).then(() => 'timeout');
    if (await Promise.race([run.done, timer]) === 'timeout') assert.fail(`the batch run did not end within ${ms / 1000} s.\n${run.tail()}`);
    const final = run.final();
    assert.equal(final?.state, 'done', `the status file says the run is done.\n${run.tail()}`);
    return final;
  };
  run.stop = async () => {
    if (run.code !== undefined) return;
    child.kill('SIGTERM');
    if (await Promise.race([run.done, sleep(8000).then(() => 'slow')]) === 'slow') child.kill('SIGKILL');
  };
  h.runs.push(run);
  return run;
}

// The run's report and audit timeline, from the "Report: <file>" and "Audit timeline: <file>" lines.
function batchFiles(run) {
  const file = (re) => { const f = re.exec(run.out)?.[1]?.trim(); return f && existsSync(f) ? readFileSync(f, 'utf8') : null; };
  return { report: file(/^Report: (.+)$/m), audit: file(/^Audit timeline: (.+)$/m) };
}

// AC-11, a batch run: the password is in none of the console output, the status file, the report or the audit events.
function assertNoPasswordInBatch(run, password) {
  assert.ok(password && password.length >= 8, 'the test knows the password the site got');
  const { report, audit } = batchFiles(run);
  assert.ok(report !== null, `the run wrote its report.\n${run.tail()}`);
  assert.ok(audit !== null, `the run wrote its audit timeline.\n${run.tail()}`);
  const seen = { 'console output': run.out, 'status file': JSON.stringify(run.statuses), 'run report': report, 'audit events': audit };
  for (const [where, text] of Object.entries(seen)) assert.ok(!text.includes(password), `the password appears in the ${where}`);
}

const notOnHold = (run, row) => {
  assert.notEqual(row?.status, 'account_issue', 'the site is not put on hold');
  assert.doesNotMatch(run.out, /account_issue|verification recovery already attempted/i, 'the run did not put the site on hold');
  assert.doesNotMatch(batchFiles(run).audit || '', /"account\.hold"/, 'no hold in the audit events');
};

// ---------- AC-12 and AC-14: quick checks ----------

test('test_ac12_copies_match: the extension\'s copies of the account creator are the same as accounts/src, as finished by this change', async () => {
  const { ACCOUNTS, ACCOUNTS_FROM, ACCOUNTS_TO } = await import('../../filler/workday/sync-engine.mjs');
  assert.deepEqual([...ACCOUNTS].sort(), ['passwords.js', 'signup.js'], 'both files are copied');
  for (const file of ACCOUNTS) {
    assert.equal(readFileSync(join(ACCOUNTS_TO, file), 'utf8'), readFileSync(join(ACCOUNTS_FROM, file), 'utf8'),
      `filler/workday/accounts/${file} differs from accounts/src/${file}: run node filler/workday/sync-engine.mjs`);
  }
  // The finished account creator (plan, Interface): both copies say when a code box is asked for, and why Gmail found
  // nothing, in the same words.
  const source = await import('../../accounts/src/signup.js');
  const copy = await import('../../filler/workday/accounts/signup.js');
  for (const [name, m] of [['accounts/src/signup.js', source], ['filler/workday/accounts/signup.js', copy]]) {
    assert.equal(typeof m.codeAsked, 'function', `${name} has codeAsked(page)`);
    assert.equal(m.NO_EMAIL, 'No verification email arrived in time.', `${name} has NO_EMAIL`);
  }
});

test('test_ac14_one_real_workday_site: the live run on one real Workday job is saved, with the email removed: account made, signed back in, stopped at Review', () => {
  const dir = join(REPO, 'work', ID, 'evidence');
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => /\.(txt|log)$/i.test(f)) : [];
  assert.ok(files.length > 0, `the live run's console output is saved in work/${ID}/evidence/ (a .txt or .log file)`);
  const text = files.map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
  assert.match(text, /\.(myworkdayjobs|myworkdaysite)\.com\b/i, 'the run was on a real Workday site');
  const made = text.search(/creating one|making one|Account: (created|verified|verification_pending)\b/i);
  assert.ok(made >= 0, 'the output shows the account being made');
  const back = text.slice(made).search(/sign(ed|ing)? (back )?in\b[^\n]*(again|filling|by itself)|Signed in/i);
  assert.ok(back >= 0, 'after the account was made, the output shows the run signing back in');
  assert.match(text.slice(made), /^ready: /m, 'the run stopped at Review');
  assert.doesNotMatch(text, /^submitted: |Application Submitted/m, 'nothing was submitted');
  assert.doesNotMatch(text, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, 'no email address is left in the saved output');
});

// ---------- AC-3: off means off ----------

test('test_ac3_off_means_off_in_both_kinds_of_run: with the box unticked neither the extension nor a batch run makes an account; both say to sign in yourself', { timeout: 6 * MINUTES }, async () => {
  // The extension: the person unticked the box and pressed Save on the dashboard.
  const ext = await extensionSetup();
  try {
    const saved = await fetch(`${ext.dash.base}/api/filler-settings`, { method: 'POST', headers: { ...ext.dash.as, 'Content-Type': 'application/json' }, body: JSON.stringify({ siteAccounts: false }) });
    assert.equal(saved.status, 200);
    const run = await extensionRun(ext.mock, ext.site, '/job-wdaccount', { signInWait: 3000 });
    assert.equal(run.r.status, 'needs_human', run.r.reason);
    assert.ok(run.said.some((t) => /Sign in or create your account/.test(t)), `the panel said to sign in yourself: ${run.said.join(' | ')}`);
    assert.equal(signupsOf(ext.mock).length, 0, 'the extension made no account');
    assert.equal(ext.mock.log.signins.length, 0);
    assert.deepEqual(ext.dash.rows(), [], 'no account was saved');
  } finally {
    await ext.close();
  }

  // A batch run for the admin, who unticked the box. accept_terms is on in the config, so only the switch stops it.
  const h = await batchSetup({ person: ADMIN, accounts: { accept_terms: true } });
  const mock = await startMock();
  try {
    saveFillerSettings(h.db, { siteAccounts: false });
    const run = startBatch(h, mock, '/job-wdaccount', { waitMs: 5000 });
    const waiting = await run.waitFor((s) => s.state === 'waiting', 2 * MINUTES, 'the message to sign in yourself');
    assert.match(waiting.message, /^Sign in or create your account on this site in the Job Apply Chrome window\b/);
    assert.match(waiting.message, /tick "Let Smart Filler create and sign in to job-site accounts for me"/, 'it says where to switch account making on');
    const final = await run.finish(2 * MINUTES);
    assert.equal(final.status, 'needs_human', run.tail());
    assert.match(final.reason, /^Sign in to this site in the Job Apply Chrome window, then fill this job again\./);
    assert.equal(signupsOf(mock).length, 0, 'the batch run made no account');
    assert.equal(mock.log.signins.length, 0);
    assert.equal(h.row(), null, 'no account was saved');
  } finally {
    mock.server.close();
    await h.close();
  }
});

// ---------- AC-4: the account is made, with default settings ----------

test('test_ac4_account_made_with_default_settings_extension: Smart Filler fills the email, a new password and the terms box, sends the form, and saves the password encrypted', { timeout: 6 * MINUTES }, async () => {
  const ext = await extensionSetup();
  try {
    const run = await extensionRun(ext.mock, ext.site, '/job-wdaccount', { signInWait: 20_000 });
    const signups = signupsOf(ext.mock);
    // The mock's Create Account button sends the form only with the email, both passwords the same, and the terms box ticked.
    assert.equal(signups.length, 1, `one account was made with nothing saved on the dashboard (${run.r.status}: ${run.r.reason})`);
    assert.equal(signups[0].e, THEIR_EMAIL, 'with their sign-in email');
    assert.ok(strongPassword(signups[0].p), 'a new strong password');
    const rows = ext.dash.rows();
    assert.equal(rows.length, 1, 'the account was saved');
    assert.equal(rows[0].email, THEIR_EMAIL);
    assert.equal(rows[0].password, null, 'not in plain text');
    assert.ok(String(rows[0].secret).startsWith('v1.') && !rows[0].secret.includes(signups[0].p), 'kept encrypted');
    assert.equal(ext.dash.account().password, signups[0].p, 'the saved password is the one the site got');
    assert.notEqual(rows[0].status, 'account_issue');
    assert.equal(ext.mock.log.submitted, 0, 'nothing was submitted');
    assertNoPasswordInExtension(run, signups[0].p);
  } finally {
    await ext.close();
  }
});

test('test_ac4_account_made_with_default_settings_batch: with no accept_terms and no Gmail, a batch run for an ordinary person makes the account and saves the password encrypted', { timeout: 6 * MINUTES }, async () => {
  const h = await batchSetup({ person: OTHER }); // default settings: nothing saved on the dashboard, no accept_terms
  const mock = await startMock();
  try {
    const run = startBatch(h, mock, '/job-wdaccount');
    await run.finish();
    const signups = signupsOf(mock);
    assert.equal(signups.length, 1, `one account was made.\n${run.tail()}`);
    assert.equal(signups[0].e, THEIR_EMAIL);
    assert.ok(strongPassword(signups[0].p), 'a new strong password');
    const row = h.row();
    assert.ok(row, 'the account was saved');
    assert.equal(row.email, THEIR_EMAIL);
    assert.equal(row.password, null, 'not in plain text for someone who is not the admin');
    assert.ok(String(row.secret).startsWith('v1.') && !row.secret.includes(signups[0].p), 'kept encrypted');
    assert.ok(existsSync(join(h.T, 'private', 'site-accounts.key')), 'the key is beside the config, in its private folder');
    assert.equal(h.savedPassword(), signups[0].p, 'the saved password is the one the site got');
    assert.notEqual(row.status, 'account_issue');
    assert.equal(mock.log.submitted, 0, 'nothing was submitted');
    assertNoPasswordInBatch(run, signups[0].p);
  } finally {
    mock.server.close();
    await h.close();
  }
});

// ---------- AC-5: link verification, then sign in ----------

test('test_ac5_link_verification_then_sign_in_extension: the panel says to open the link; 30 s later the link is opened; within 30 s it signs in by itself and reaches Review', { timeout: 8 * MINUTES }, async () => {
  const ext = await extensionSetup();
  const signins = watchSignins(ext.mock);
  let verifiedAt = null;
  let timer = null;
  try {
    const run = await extensionRun(ext.mock, ext.site, '/job-wdaccount-email', {
      signInWait: 3 * MINUTES, // the wait, shortened from 10 minutes: still long enough for this person
      ask: (q) => {
        if (q.kind !== 'done') return Promise.resolve(null);
        // The person opens the link in the site's email about 30 seconds later, and presses nothing in the panel.
        timer = timer || setTimeout(() => { verifiedAt = Date.now(); fetch(ext.mock.base + '/verify-test-account').catch(() => {}); }, 30_000);
        return untouched(q);
      },
    });
    const prompt = run.asked.find((a) => a.kind === 'done');
    assert.ok(prompt, `the panel asked the person to verify (${run.r.status}: ${run.r.reason})`);
    assert.match(prompt.text, /^Open the verification link 127\.0\.0\.1 emailed to other@example\.test\b/);
    assert.ok(verifiedAt, 'the test opened the verification link');
    const signups = signupsOf(ext.mock);
    assert.equal(signups.length, 1, 'one account was made');
    assert.ok(ext.mock.log.signins.length >= 1, 'it signed in');
    assert.deepEqual(ext.mock.log.signins[0], { e: THEIR_EMAIL, p: signups[0].p }, 'with the saved password');
    assert.ok(signins.times[0] >= verifiedAt && signins.times[0] - verifiedAt <= 30_000,
      `it signed in by itself within 30 s of the link being opened (${((signins.times[0] - verifiedAt) / 1000).toFixed(1)} s)`);
    assert.equal(run.r.status, 'ready', run.r.reason);
    assert.equal(run.r.pages.at(-1).step, 'Review');
    assert.equal(ext.mock.log.submitted, 0, 'nothing was submitted');
    const [row] = ext.dash.rows();
    assert.equal(row.status, 'verified', 'the account is saved as verified, not put on hold');
    assert.equal(ext.dash.account().password, signups[0].p);
    assertNoPasswordInExtension(run, signups[0].p);
  } finally {
    clearTimeout(timer);
    signins.stop();
    await ext.close();
  }
});

test('test_ac5_link_verification_then_sign_in_batch: the run says to open the link; 30 s later the link is opened; within 30 s it signs in by itself and reaches Review', { timeout: 8 * MINUTES }, async () => {
  const h = await batchSetup({ person: ADMIN });
  const mock = await startMock();
  const signins = watchSignins(mock);
  try {
    const run = startBatch(h, mock, '/job-wdaccount-email', { waitMs: 3 * MINUTES }); // the wait, shortened from 10 minutes; no Gmail
    const waiting = await run.waitFor((s) => s.state === 'waiting', 3 * MINUTES, 'the message to open the verification link');
    assert.match(waiting.message, /^Open the verification link 127\.0\.0\.1 emailed to admin-jobs@example\.test\b/);
    await sleep(30_000);
    assert.equal(run.code, undefined, `the run is still waiting 30 s later.\n${run.tail()}`);
    await fetch(mock.base + '/verify-test-account');
    const verifiedAt = Date.now();
    const final = await run.finish();
    const signups = signupsOf(mock);
    assert.equal(signups.length, 1, 'one account was made');
    assert.ok(mock.log.signins.length >= 1, `it signed in.\n${run.tail()}`);
    assert.deepEqual(mock.log.signins[0], { e: ADMIN_JOBS_EMAIL, p: signups[0].p }, 'with the saved password');
    assert.ok(signins.times[0] >= verifiedAt && signins.times[0] - verifiedAt <= 30_000,
      `it signed in by itself within 30 s of the link being opened (${((signins.times[0] - verifiedAt) / 1000).toFixed(1)} s)`);
    assert.equal(final.status, 'ready', run.tail());
    assert.equal(final.pages.at(-1), 'Review');
    assert.equal(mock.log.submitted, 0, 'nothing was submitted');
    const row = h.row();
    assert.equal(row.status, 'verified', 'saved as verified');
    assert.equal(row.password, signups[0].p, 'with its password');
    notOnHold(run, row);
    assertNoPasswordInBatch(run, signups[0].p);
  } finally {
    signins.stop();
    mock.server.close();
    await h.close();
  }
});

// ---------- AC-6: code verification ----------

test('test_ac6_code_verification_extension: the panel asks for the code; once it is typed the run reaches Review', { timeout: 6 * MINUTES }, async () => {
  const ext = await extensionSetup();
  try {
    await onMock(ext.mock, '/job-wdaccount-code', 'a Workday job whose new account is verified with an emailed code');
    const run = await extensionRun(ext.mock, ext.site, '/job-wdaccount-code', {
      signInWait: 60_000,
      ask: async (q) => {
        if (q.kind !== 'code') return null;
        await sleep(1500); // the person reads the email and types the code into the panel
        return { code: CODE };
      },
    });
    const prompt = run.asked.find((a) => a.kind === 'code');
    assert.ok(prompt, `the panel asked for the code (${run.r.status}: ${run.r.reason})`);
    assert.match(prompt.text, /^127\.0\.0\.1 emailed a code to other@example\.test\b/);
    assert.equal(ext.mock.log.verified, true, 'the code was entered on the site');
    const signups = signupsOf(ext.mock);
    assert.equal(signups.length, 1, 'one account was made');
    assert.equal(run.r.status, 'ready', run.r.reason);
    assert.equal(run.r.pages.at(-1).step, 'Review');
    assert.equal(ext.mock.log.submitted, 0, 'nothing was submitted');
    assert.notEqual(ext.dash.rows()[0]?.status, 'account_issue');
    assert.equal(ext.dash.account().password, signups[0].p, 'the password is saved');
    assertNoPasswordInExtension(run, signups[0].p);
  } finally {
    await ext.close();
  }
});

test('test_ac6_code_verification_batch: the message says to type the code into the Workday page in the Job Apply window; once it is typed there the run reaches Review', { timeout: 6 * MINUTES }, async () => {
  const h = await batchSetup({ person: ADMIN });
  const mock = await startMock();
  try {
    await onMock(mock, '/job-wdaccount-code', 'a Workday job whose new account is verified with an emailed code');
    const run = startBatch(h, mock, '/job-wdaccount-code', { waitMs: 2 * MINUTES });
    const waiting = await run.waitFor((s) => s.state === 'waiting', 3 * MINUTES, 'the message to type the code');
    assert.match(waiting.message, /^Type the code 127\.0\.0\.1 emailed to admin-jobs@example\.test into the Workday page in the Job Apply Chrome window, then press its button\./);
    // The person types the code into the page in the Job Apply window and presses Verify (the mock does it in that page).
    await sleep(3000);
    await onMock(mock, `/person-types-code?code=${CODE}`, 'the person types the code into the open Workday page and presses Verify');
    const final = await run.finish();
    assert.equal(mock.log.verified, true, `the code was entered on the site.\n${run.tail()}`);
    const signups = signupsOf(mock);
    assert.equal(signups.length, 1, 'one account was made');
    assert.equal(final.status, 'ready', run.tail());
    assert.equal(final.pages.at(-1), 'Review');
    assert.equal(mock.log.submitted, 0, 'nothing was submitted');
    const row = h.row();
    assert.equal(row.password, signups[0].p, 'the password is saved');
    notOnHold(run, row);
    assertNoPasswordInBatch(run, signups[0].p);
  } finally {
    mock.server.close();
    await h.close();
  }
});

// ---------- AC-7: nobody verifies ----------

test('test_ac7_nobody_verifies_extension: after the wait it stops as Needs you naming the site and email; the account stays saved; a run after verifying reaches Review', { timeout: 6 * MINUTES }, async () => {
  const ext = await extensionSetup();
  try {
    const first = await extensionRun(ext.mock, ext.site, '/job-wdaccount-email', { signInWait: 3000, ask: (q) => (q.kind === 'done' ? untouched(q) : Promise.resolve(null)) });
    assert.equal(first.r.status, 'needs_human', first.r.reason);
    assert.ok(first.r.reason.includes(SITE) && first.r.reason.includes(THEIR_EMAIL), `the message names the site and the email to check: ${first.r.reason}`);
    const signups = signupsOf(ext.mock);
    assert.equal(signups.length, 1, 'one account was made');
    assert.equal(ext.dash.account().password, signups[0].p, 'the account is still saved with its password');
    assert.notEqual(ext.dash.rows()[0].status, 'account_issue', 'not put on hold');
    assertNoPasswordInExtension(first, signups[0].p);

    // The person opens the link later; the next Fill signs in and goes on.
    await fetch(ext.mock.base + '/verify-test-account');
    const second = await extensionRun(ext.mock, ext.site, '/job-wdaccount-email', { signInWait: 60_000 });
    assert.equal(second.r.status, 'ready', second.r.reason);
    assert.equal(second.r.pages.at(-1).step, 'Review');
    assert.deepEqual(ext.mock.log.signins.at(-1), { e: THEIR_EMAIL, p: signups[0].p }, 'signed in with the saved password');
    assert.equal(signupsOf(ext.mock).length, 1, 'no second account');
    assert.equal(ext.mock.log.submitted, 0, 'nothing was submitted');
    assertNoPasswordInExtension(second, signups[0].p);
  } finally {
    await ext.close();
  }
});

test('test_ac7_nobody_verifies_batch: after the wait it stops as Needs you naming the site and email and ends; the account stays saved; the next run after verifying reaches Review', { timeout: 8 * MINUTES }, async () => {
  const h = await batchSetup({ person: ADMIN });
  const mock = await startMock();
  try {
    const first = startBatch(h, mock, '/job-wdaccount-email', { waitMs: 5000 }); // the wait, shortened
    const waiting = await first.waitFor((s) => s.state === 'waiting', 3 * MINUTES, 'the message to open the verification link');
    const done = await first.finish(2 * MINUTES);
    assert.equal(done.status, 'needs_human', first.tail());
    assert.match(done.reason, /Nobody verified the account in time/);
    assert.ok(done.reason.includes(SITE) && done.reason.includes(ADMIN_JOBS_EMAIL), `the message names the site and the email to check: ${done.reason}`);
    // The run ends by itself soon after the wait, so a batch goes on to its next job.
    assert.equal(first.code, 0, first.tail());
    assert.ok(first.endedAt - waiting.seenAt < 60_000, `the run ended ${((first.endedAt - waiting.seenAt) / 1000).toFixed(0)} s after it started waiting 5 s`);
    const signups = signupsOf(mock);
    assert.equal(signups.length, 1, 'one account was made');
    const row = h.row();
    assert.equal(row.status, 'verification_pending', 'the account is saved, waiting to be verified');
    assert.equal(row.password, signups[0].p, 'with its password');
    notOnHold(first, row);
    assertNoPasswordInBatch(first, signups[0].p);

    // The person opens the link later; the next run signs in and reaches Review.
    await fetch(mock.base + '/verify-test-account');
    const second = startBatch(h, mock, '/job-wdaccount-email');
    const final = await second.finish();
    assert.equal(final.status, 'ready', second.tail());
    assert.equal(final.pages.at(-1), 'Review');
    assert.deepEqual(mock.log.signins.at(-1), { e: ADMIN_JOBS_EMAIL, p: signups[0].p }, 'signed in with the saved password');
    assert.equal(signupsOf(mock).length, 1, 'no second account');
    assert.equal(mock.log.submitted, 0, 'nothing was submitted');
    assert.equal(h.row().status, 'verified');
    notOnHold(second, h.row());
    assertNoPasswordInBatch(second, signups[0].p);
  } finally {
    mock.server.close();
    await h.close();
  }
});

// ---------- AC-8: next visit signs in ----------

test('test_ac8_next_visit_signs_in_extension: a second Fill on the same site signs in with the saved password and reaches Review; the site still has 1 sign-up', { timeout: 6 * MINUTES }, async () => {
  const ext = await extensionSetup();
  try {
    const first = await extensionRun(ext.mock, ext.site, '/job-wdaccount', { signInWait: 20_000 });
    const signups = signupsOf(ext.mock);
    assert.equal(signups.length, 1, `the first Fill made the account (${first.r.status}: ${first.r.reason})`);
    const second = await extensionRun(ext.mock, ext.site, '/job-wdaccount', { signInWait: 20_000 });
    assert.equal(signupsOf(ext.mock).length, 1, 'no second account');
    assert.deepEqual(ext.mock.log.signins.at(-1), { e: THEIR_EMAIL, p: signups[0].p }, 'signed in with the saved password');
    assert.ok(!second.said.some((t) => /making one|creating one/i.test(t)), 'it did not try to make an account');
    assert.equal(second.r.status, 'ready', second.r.reason);
    assert.equal(second.r.pages.at(-1).step, 'Review');
    assert.equal(ext.mock.log.submitted, 0, 'nothing was submitted');
    assertNoPasswordInExtension(first, signups[0].p);
    assertNoPasswordInExtension(second, signups[0].p);
  } finally {
    await ext.close();
  }
});

test('test_ac8_next_visit_signs_in_batch: a second batch run on the same site signs in with the saved (encrypted) password and reaches Review; the site still has 1 sign-up', { timeout: 8 * MINUTES }, async () => {
  const h = await batchSetup({ person: OTHER });
  const mock = await startMock();
  try {
    const first = startBatch(h, mock, '/job-wdaccount');
    await first.finish();
    const signups = signupsOf(mock);
    assert.equal(signups.length, 1, `the first run made the account.\n${first.tail()}`);
    const second = startBatch(h, mock, '/job-wdaccount');
    const final = await second.finish();
    assert.equal(signupsOf(mock).length, 1, 'no second account');
    assert.deepEqual(mock.log.signins.at(-1), { e: THEIR_EMAIL, p: signups[0].p }, 'signed in with the saved password');
    assert.doesNotMatch(second.out, /creating one/i, 'it did not try to make an account');
    assert.equal(final.status, 'ready', second.tail());
    assert.equal(final.pages.at(-1), 'Review');
    assert.equal(mock.log.submitted, 0, 'nothing was submitted');
    notOnHold(second, h.row());
    assertNoPasswordInBatch(first, signups[0].p);
    assertNoPasswordInBatch(second, signups[0].p);
  } finally {
    mock.server.close();
    await h.close();
  }
});

// ---------- AC-9: the sign-in page comes back ----------

test('test_ac9_sign_in_page_comes_back_extension: after verifying, when the sign-in page shows again later in the same run, it signs in again and carries on', { timeout: 6 * MINUTES }, async () => {
  const ext = await extensionSetup();
  try {
    await onMock(ext.mock, '/expire-session-once', 'the site signs the run out once, at My Experience');
    const run = await extensionRun(ext.mock, ext.site, '/job-wdaccount-email', {
      signInWait: 90_000,
      ask: (q) => {
        if (q.kind !== 'done') return Promise.resolve(null);
        fetch(ext.mock.base + '/verify-test-account').catch(() => {}); // the person opens the link right away
        return untouched(q);
      },
    });
    const signups = signupsOf(ext.mock);
    assert.equal(signups.length, 1, `one account was made (${run.r.status}: ${run.r.reason})`);
    assert.equal(ext.mock.log.expired, 1, `the sign-in page came back once in the run (${run.r.status}: ${run.r.reason})`);
    assert.equal(ext.mock.log.signins.length, 2, 'it signed in after verifying, and again when the sign-in page came back');
    for (const s of ext.mock.log.signins) assert.deepEqual(s, { e: THEIR_EMAIL, p: signups[0].p });
    assert.equal(run.r.status, 'ready', run.r.reason);
    assert.equal(run.r.pages.at(-1).step, 'Review');
    assert.equal(ext.mock.log.submitted, 0, 'nothing was submitted');
    assert.notEqual(ext.dash.rows()[0].status, 'account_issue', 'not put on hold');
    assertNoPasswordInExtension(run, signups[0].p);
  } finally {
    await ext.close();
  }
});

test('test_ac9_sign_in_page_comes_back_batch: after verifying, when the sign-in page shows again later in the same run, it signs in again and carries on, without a hold', { timeout: 8 * MINUTES }, async () => {
  const h = await batchSetup({ person: ADMIN });
  const mock = await startMock();
  try {
    await onMock(mock, '/expire-session-once', 'the site signs the run out once, at My Experience');
    const run = startBatch(h, mock, '/job-wdaccount-email', { waitMs: 90_000 });
    await run.waitFor((s) => s.state === 'waiting', 3 * MINUTES, 'the message to open the verification link');
    await fetch(mock.base + '/verify-test-account'); // the person opens the link right away
    const final = await run.finish();
    const signups = signupsOf(mock);
    assert.equal(signups.length, 1, `one account was made.\n${run.tail()}`);
    assert.equal(mock.log.expired, 1, `the sign-in page came back once in the run.\n${run.tail()}`);
    assert.equal(mock.log.signins.length, 2, 'it signed in after verifying, and again when the sign-in page came back');
    for (const s of mock.log.signins) assert.deepEqual(s, { e: ADMIN_JOBS_EMAIL, p: signups[0].p });
    assert.equal(final.status, 'ready', run.tail());
    assert.equal(final.pages.at(-1), 'Review');
    assert.equal(mock.log.submitted, 0, 'nothing was submitted');
    assert.equal(h.row().status, 'verified');
    notOnHold(run, h.row());
    assertNoPasswordInBatch(run, signups[0].p);
  } finally {
    mock.server.close();
    await h.close();
  }
});

// ---------- AC-11: passwords never shown ----------
// Every test above also checks its own runs. These go through the most places a password could show: an account made,
// a wait that runs out, then a run that signs in, is signed out on a later page, signs in again and reaches Review.

test('test_ac11_passwords_never_shown_extension: across making, waiting, timing out, signing in and signing in again, the password is in no console output, panel message, run report or audit event', { timeout: 6 * MINUTES }, async () => {
  const ext = await extensionSetup();
  try {
    const first = await extensionRun(ext.mock, ext.site, '/job-wdaccount-email', { signInWait: 3000, ask: (q) => (q.kind === 'done' ? untouched(q) : Promise.resolve(null)) });
    const password = signupsOf(ext.mock)[0]?.p;
    assert.ok(password, `the account was made (${first.r.status}: ${first.r.reason})`);
    assert.equal(first.r.status, 'needs_human');
    await fetch(ext.mock.base + '/verify-test-account');
    await onMock(ext.mock, '/expire-session-once', 'the site signs the run out once, at My Experience');
    const second = await extensionRun(ext.mock, ext.site, '/job-wdaccount-email', { signInWait: 60_000 });
    assert.equal(second.r.status, 'ready', second.r.reason);
    assert.equal(ext.mock.log.signins.length, 2);
    for (const run of [first, second]) {
      assert.ok(run.records.length >= 1, 'the run record was sent');
      assertNoPasswordInExtension(run, password);
    }
  } finally {
    await ext.close();
  }
});

test('test_ac11_passwords_never_shown_batch: across making, waiting, timing out, signing in and signing in again, the password is in no console output, status file, run report or audit event', { timeout: 8 * MINUTES }, async () => {
  const h = await batchSetup({ person: ADMIN });
  const mock = await startMock();
  try {
    const first = startBatch(h, mock, '/job-wdaccount-email', { waitMs: 5000 });
    const done = await first.finish(3 * MINUTES);
    const password = signupsOf(mock)[0]?.p;
    assert.ok(password, `the account was made.\n${first.tail()}`);
    assert.equal(done.status, 'needs_human');
    assert.ok(first.statuses.some((s) => s.state === 'waiting'), 'it waited for the person');
    await fetch(mock.base + '/verify-test-account');
    await onMock(mock, '/expire-session-once', 'the site signs the run out once, at My Experience');
    const second = startBatch(h, mock, '/job-wdaccount-email');
    const final = await second.finish();
    assert.equal(final.status, 'ready', second.tail());
    assert.equal(mock.log.signins.length, 2);
    for (const run of [first, second]) assertNoPasswordInBatch(run, password);
  } finally {
    mock.server.close();
    await h.close();
  }
});
