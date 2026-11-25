// Acceptance tests for work item 20261123-workday-real-url-tests: the checks that run offline, inside `npm test`
// (work/20261123-workday-real-url-tests/spec.md; its Amendments 2 and 3 win over the earlier sections).
//
// Nothing here opens a website, starts a browser or submits anything, and nothing reads the owner's private/ or data/:
// - Every run of the live command (`npm run test:workday-live`) gets JOB_APPLY_HOME and JOB_APPLY_CONFIG pointing at a
//   throwaway folder made here, a Job Apply server address with nothing listening on it, an empty stdin (nobody can
//   type "submit"), and a resume path that doesn't exist, so even a live command that wrongly went on could not get a
//   filler past its first check (smart-filler/src/cli.js stops on "No resume at ..." before Chrome starts).
// - This process points JOB_APPLY_HOME and JOB_APPLY_CONFIG at another throwaway folder before it loads any project
//   code, so no default path can reach the owner's settings.
// - test/live/run.js (the live command) is only loaded in a separate node process with that throwaway setup, so a
//   run.js that started its command on import could neither reach a site nor stop this file.
// The live half of the criteria (AC-2, AC-4 to AC-8 on the real postings) is in test/live/, run only by
// `npm run test:workday-live`. Every email, password, token and answer below is made up for these tests.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const THIS_FILE = fileURLToPath(import.meta.url);
const HERE = dirname(THIS_FILE);   // smart-filler/test
const SF = join(HERE, '..');       // smart-filler
const REPO = join(SF, '..');       // the project folder
const LIVE = join(HERE, 'live');
const RUN_JS = join(LIVE, 'run.js');
const PREFLIGHT_JS = join(LIVE, 'preflight.js');
const LEDGER_JS = join(LIVE, 'ledger.js');
const POSTINGS_JS = join(LIVE, 'postings.js');
const CONFIG_JS = join(REPO, 'accounts', 'src', 'config.js');

const ADMIN_ID = '00000000-0000-4000-8000-0000000000a1';
const EMAIL = 'jobsite.sentinel@example.com';
const MASKED = 'j…@example.com';
const PASSWORD = 'PW-SENTINEL-4d9b2f71e0';
const SEALED = 'v1.SEALED-SENTINEL-8c1e.tag.data';
const GMAIL_TOKEN = 'GMAIL-TOKEN-SENTINEL-55e0a7';
const ANSWER = 'ANSWER-SENTINEL I have wanted to work on classic cars since I was a child';
const CAPTCHA_SAID = (site) => `CAPTCHA at ${site} — not solved by design`;
const CANT_START = /can['’]?t start|cannot start/i;

const read = (p) => readFileSync(p, 'utf8');
const rel = (p) => relative(REPO, p).split(sep).join('/');
const importFile = (p) => import(pathToFileURL(p).href);

const made = [];
const scratch = (name) => {
  const dir = mkdtempSync(join(tmpdir(), `sf-ac-20261123-${name}-`));
  made.push(dir);
  return dir;
};
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }); });

// This process's own settings: a throwaway folder, set before any project module is loaded.
const GUARD = scratch('guard');
mkdirSync(join(GUARD, 'private'), { recursive: true });
writeFileSync(join(GUARD, 'private', 'config.json'), JSON.stringify({
  db_path: join(GUARD, 'data', 'jobs.db'), backup_resume_path: join(GUARD, 'no-resume.pdf'),
  accounts: { gmail_file: join(GUARD, 'private', 'gmail.json'), profile_dir: join(GUARD, 'data', 'accounts-profile') },
}));
process.env.JOB_APPLY_HOME = GUARD;
process.env.JOB_APPLY_CONFIG = join(GUARD, 'private', 'config.json');
for (const key of ['JOB_APPLY_USER', 'WORKDAY_LIVE_RUN', 'JOB_APPLY_PROFILE_DIR']) delete process.env[key];
// The environment for every process started here. NODE_TEST_CONTEXT is how this test runner tells a nested
// `node --test` to report to it instead of on its own (and exit 0), so it is left out.
const childEnv = (extra = {}) => {
  const env = { ...process.env, ...extra };
  delete env.NODE_TEST_CONTEXT;
  return env;
};

function listFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out;
}

function listedPostings() {
  const list = JSON.parse(read(join(LIVE, 'postings.json')));
  return Array.isArray(list) ? list : list.postings;
}

// A folder shaped like the owner's (private/config.json, data/jobs.db), but throwaway and made up. Paths are absolute.
function tempHome({ email = null, gmail = false, gmailText = '{}' } = {}) {
  const root = scratch('home');
  const home = join(root, 'home');
  const data = join(home, 'data');
  mkdirSync(join(home, 'private'), { recursive: true });
  mkdirSync(data, { recursive: true });
  const gmailFile = join(home, 'private', 'gmail.json');
  if (gmail) writeFileSync(gmailFile, gmailText);
  const dbPath = join(data, 'jobs.db');
  const accounts = { gmail_file: gmailFile, profile_dir: join(data, 'accounts-profile') };
  if (email) accounts.email = email;
  const configFile = join(home, 'private', 'config.json');
  writeFileSync(configFile, JSON.stringify({ db_path: dbPath, backup_resume_path: join(root, 'no-resume.pdf'),
    experience_path: join(root, 'no-experience.json'), accounts }, null, 2));
  return { root, home, data, gmailFile, dbPath, configFile };
}

// Job Apply's database, made with its own code: its admin, and optionally one Workday account and one answer.
async function seedDb(dbPath, { account = null, answer = null } = {}) {
  const { openDb: openShared } = await importFile(join(REPO, 'finder', 'src', 'db.js'));
  const raw = await openShared(dbPath);
  try {
    const now = new Date().toISOString();
    raw.prepare(`INSERT INTO users (id, name, email, role, status, password_hash, created_at, folder)
                 VALUES (?, 'Test Admin', 'admin@example.test', 'admin', 'approved', 'not-a-real-hash', ?, ?)`)
      .run(ADMIN_ID, now, dirname(dirname(dbPath)));
    if (answer) {
      const q = 'Why do you want to work here?';
      raw.prepare('INSERT INTO answer_bank (user_id, id, q, answer, data, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(ADMIN_ID, 'why_this_company', q, answer, JSON.stringify({ q, answer }), now);
    }
  } finally {
    raw.close();
  }
  if (!account) return;
  const { openDb, saveAccount } = await importFile(join(REPO, 'accounts', 'src', 'store.js'));
  const db = await openDb(dbPath);
  try {
    saveAccount(db, { siteKey: account.site, site: 'workday', company: account.company, email: account.email,
      password: account.password, status: 'verified', reason: 'Signed in successfully.' });
    if (account.sealed) db.prepare('UPDATE accounts SET secret = ? WHERE user_id = ? AND site_key = ?').run(account.sealed, ADMIN_ID, account.site);
  } finally {
    db.close();
  }
}

async function deadPort() {
  const server = createServer();
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}

// `npm run test:workday-live -- <args>`, the owner's own command, on a throwaway folder.
const NPM = process.env.npm_execpath && /npm-cli\.[cm]?js$/.test(process.env.npm_execpath)
  ? [process.execPath, [process.env.npm_execpath]] : ['npm', []];
function runLive(args, home) {
  const env = childEnv({ JOB_APPLY_HOME: home.home, JOB_APPLY_CONFIG: home.configFile });
  const started = Date.now();
  const r = spawnSync(NPM[0], [...NPM[1], 'run', '--silent', 'test:workday-live', '--', ...args],
    { cwd: SF, env, encoding: 'utf8', input: '', timeout: 120_000 });
  return { code: r.status, stdout: r.stdout ?? '', out: `${r.stdout ?? ''}${r.stderr ?? ''}`, seconds: (Date.now() - started) / 1000 };
}

// Anything a live run leaves behind: a run record, a filler's reports or audit, or a browser profile.
function leftovers(root) {
  const found = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const r = relative(root, p).split(sep).join('/');
      if (/(^|\/)(live|live-profiles|smart-filler|accounts-profile)$/.test(r) || /(^|\/)run\.json$|-audit\.jsonl$/.test(r)) found.push(r);
      if (statSync(p).isDirectory()) walk(p);
    }
  };
  walk(root);
  return found;
}

// run.js's pure helpers, called in a separate node process with the throwaway settings (see the top of this file).
let helperRuns = 0;
function runHelpers(calls) {
  const script = join(GUARD, `helpers-${process.pid}-${++helperRuns}.mjs`);
  writeFileSync(script, `const m = await import(${JSON.stringify(pathToFileURL(RUN_JS).href)});
const out = [];
for (const [name, args] of JSON.parse(process.env.SF_HELPER_CALLS)) {
  if (typeof m[name] !== 'function') { out.push({ missing: name }); continue; }
  try { out.push({ value: await m[name](...args) }); } catch (e) { out.push({ threw: String(e?.message ?? e) }); }
}
process.stdout.write('\\n@@SF-HELPERS@@' + JSON.stringify(out) + '\\n');
`);
  const r = spawnSync(process.execPath, [script], { cwd: SF, env: childEnv({ SF_HELPER_CALLS: JSON.stringify(calls) }),
    encoding: 'utf8', input: '', timeout: 60_000 });
  const stdout = r.stdout ?? '';
  const at = stdout.lastIndexOf('@@SF-HELPERS@@');
  if (at < 0) {
    const said = `${stdout}${r.stderr ?? ''}`.trim().slice(0, 1500);
    throw new Error(existsSync(RUN_JS)
      ? `test/live/run.js loaded, but its helpers did not answer (did loading it start the live command?). It printed:\n${said}`
      : `test/live/run.js (the live command, with its helpers outcomeOf, maskEmail and shouldSubmit) does not exist yet:\n${said}`);
  }
  return JSON.parse(stdout.slice(at + '@@SF-HELPERS@@'.length).trim().split('\n')[0]).map((answer, i) => {
    if (answer.missing) throw new Error(`test/live/run.js does not export ${answer.missing}()`);
    if ('threw' in answer) throw new Error(`${calls[i][0]}() threw: ${answer.threw}`);
    return answer.value;
  });
}

// What the filler writes to its status file (smart-filler/src/cli.js) when it stops with its window open.
const fillerStop = (status, reason, extra = {}) => ({ state: 'waiting', status, reason, report: '/made-up/report.json',
  resumeSource: 'backup', pages: [], needsYou: [], review: [], aiChoices: [], missingFacts: [], message: `Needs you: ${reason}`,
  at: '2026-11-25T09:00:00.000Z', ...extra });
const READY = fillerStop('ready', 'Filled every page; stopped at Review without submitting.',
  { message: 'Filled to Review. Check it and click Submit in the filler window, or close the window to leave it.' });

// ---- AC-1: something missing -> the live command opens no site, fails, and names what is missing ---------------------

test('test_ac1_live_command_with_nothing_set_up_names_each_missing_thing_and_opens_no_site', async () => {
  const home = tempHome({ email: null, gmail: false });
  await seedDb(home.dbPath);
  const port = await deadPort();
  const r = runLive(['--server', `http://127.0.0.1:${port}`], home);
  assert.notEqual(r.code, 0, `with nothing set up, npm run test:workday-live must fail, but it exited ${r.code}`);
  assert.match(r.out, CANT_START, `it must say the live Workday tests can't start. It printed:\n${r.out.slice(0, 1500)}`);
  const said = r.out.slice(r.out.search(CANT_START));
  assert.match(said, /accounts\.email/, 'it must name the missing job-site email (accounts.email)');
  assert.match(said, /config\.json/, 'it must say where the job-site email goes (private/config.json)');
  assert.match(said, /gmail/i, 'it must name the missing Gmail token');
  assert.match(said, /gmail\.json/, 'it must say where the Gmail token goes (the gmail.json file)');
  assert.ok(said.includes(`127.0.0.1:${port}`), `it must name the Job Apply server address that is not answering (127.0.0.1:${port})`);
  assert.match(r.out, /No site was opened/i, 'it must say that no site was opened');
  assert.deepEqual(leftovers(home.root), [], 'a run that cannot start must leave no run record, filler report or browser profile');
});

// preflight() is what decides; each missing thing is named on its own. The server address has nothing listening on it.
async function preflightFor({ email, gmail }) {
  const { preflight } = await importFile(PREFLIGHT_JS);
  const { loadConfig } = await importFile(CONFIG_JS);
  const home = tempHome({ email, gmail });
  const port = await deadPort();
  const items = await preflight({ config: loadConfig(home.configFile), server: `http://127.0.0.1:${port}` });
  assert.ok(Array.isArray(items), 'preflight() must give back the list of what is missing');
  return { items, port };
}

test('test_ac1_preflight_names_a_missing_job_site_email', async () => {
  const { items } = await preflightFor({ email: null, gmail: true });
  assert.ok(items.some((line) => /accounts\.email/.test(line) && /config\.json/.test(line)),
    `a config without accounts.email must be named, with private/config.json. preflight said: ${JSON.stringify(items)}`);
  assert.ok(!items.some((line) => /gmail/i.test(line)), `the Gmail token is there, so it must not be named. preflight said: ${JSON.stringify(items)}`);
});

test('test_ac1_preflight_names_a_missing_gmail_token', async () => {
  const { items } = await preflightFor({ email: EMAIL, gmail: false });
  assert.ok(items.some((line) => /gmail/i.test(line) && line.includes('gmail.json')),
    `a missing Gmail token must be named, with its file. preflight said: ${JSON.stringify(items)}`);
  assert.ok(!items.some((line) => /accounts\.email/.test(line)), `the job-site email is set, so it must not be named. preflight said: ${JSON.stringify(items)}`);
});

test('test_ac1_preflight_names_a_server_that_is_not_running', async () => {
  const { items, port } = await preflightFor({ email: EMAIL, gmail: true });
  assert.equal(items.length, 1, `only the server is missing, so exactly one thing must be named. preflight said: ${JSON.stringify(items)}`);
  assert.ok(items[0].includes(`127.0.0.1:${port}`), `the server line must name the address that is not answering. preflight said: ${JSON.stringify(items)}`);
});

// Everything set up except the server: shared by the next AC-1 test and an AC-10 test.
let serverDown = null;
function serverDownRun() {
  serverDown ??= (async () => {
    const home = tempHome({ email: EMAIL, gmail: true,
      gmailText: JSON.stringify({ client_id: 'made-up', client_secret: 'made-up', refresh_token: GMAIL_TOKEN }) });
    const posting = listedPostings().at(-1);
    await seedDb(home.dbPath, { answer: ANSWER,
      account: { site: new URL(posting.url).hostname, company: posting.company, email: EMAIL, password: PASSWORD, sealed: SEALED } });
    const port = await deadPort();
    return { home, port, ...runLive(['--server', `http://127.0.0.1:${port}`], home) };
  })();
  return serverDown;
}

test('test_ac1_live_command_fails_when_only_the_server_is_not_running', async () => {
  const r = await serverDownRun();
  assert.notEqual(r.code, 0, `with the Job Apply server not running, npm run test:workday-live must fail, but it exited ${r.code}`);
  assert.match(r.out, CANT_START, `it must say the live Workday tests can't start. It printed:\n${r.out.slice(0, 1500)}`);
  const said = r.out.slice(r.out.search(CANT_START));
  assert.ok(said.includes(`127.0.0.1:${r.port}`), 'it must name the Job Apply server address that is not answering');
  assert.doesNotMatch(said, /accounts\.email/, 'the job-site email is set, so it must not be named as missing');
  assert.doesNotMatch(said, /gmail/i, 'the Gmail token is there, so it must not be named as missing');
  assert.match(r.out, /No site was opened/i, 'it must say that no site was opened');
  assert.deepEqual(leftovers(r.home.root), [], 'a run that cannot start must leave no run record, filler report or browser profile');
});

// ---- AC-2 (offline half): `npm test` contacts no real site, because it runs no live test -----------------------------

// The files `node --test` would run for a package.json test script, worked out without running any of them. No file
// patterns means Node's defaults, which take in every .js file under a test/ folder (test/live/run.js included); a
// folder means everything in it.
const NODE_DEFAULT_PATTERNS = ['**/*.test.{cjs,mjs,js}', '**/*-test.{cjs,mjs,js}', '**/*_test.{cjs,mjs,js}',
  '**/test-*.{cjs,mjs,js}', '**/test.{cjs,mjs,js}', '**/test/**/*.{cjs,mjs,js}'];
const TAKES_VALUE = new Set(['--test-reporter', '--test-reporter-destination', '--test-name-pattern', '--test-skip-pattern',
  '--test-concurrency', '--test-timeout', '--test-shard', '--test-isolation', '--test-global-setup', '--test-coverage-include',
  '--test-coverage-exclude', '--import', '--require', '-r', '--loader', '--experimental-loader', '--env-file']);
function shellWords(text) {
  const words = [];
  let word = '';
  let quote = null;
  let started = false;
  for (const ch of text) {
    if (quote) { if (ch === quote) quote = null; else word += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; started = true; continue; }
    if (/\s/.test(ch)) { if (word || started) words.push(word); word = ''; started = false; continue; }
    word += ch;
  }
  if (word || started) words.push(word);
  return words;
}
function filesNodeTestWouldRun(script) {
  const files = new Set();
  for (const command of script.split(/&&|\|\||;|\|/)) {
    const words = shellWords(command.trim());
    const at = words.findIndex((w) => /(^|\/)node$/.test(w));
    if (at < 0) continue;
    const args = words.slice(at + 1);
    if (!args.some((a) => a === '--test' || a.startsWith('--test='))) continue;
    const patterns = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i].startsWith('-')) { if (!args[i].includes('=') && TAKES_VALUE.has(args[i])) i++; continue; }
      patterns.push(args[i]);
    }
    for (const pattern of patterns.length ? patterns : NODE_DEFAULT_PATTERNS) {
      for (const hit of globSync(pattern, { cwd: SF, exclude: (name) => String(name?.name ?? name).endsWith('node_modules') })) {
        const abs = join(SF, hit);
        for (const f of statSync(abs).isDirectory() ? listFiles(abs) : [abs]) files.add(relative(SF, f).split(sep).join('/'));
      }
    }
  }
  return [...files].sort();
}

test('test_ac2_npm_test_runs_no_live_test', () => {
  const script = JSON.parse(read(join(SF, 'package.json'))).scripts?.test;
  assert.ok(script, 'smart-filler/package.json must have a test script');
  assert.doesNotMatch(script, /live/, `npm test must not run the live Workday tests, but its script is: ${script}`);
  const files = filesNodeTestWouldRun(script);
  const live = files.filter((f) => f.startsWith('test/live/'));
  assert.deepEqual(live, [], `npm test would run these files from test/live/, which open real sites: ${live.join(', ')}`);
  assert.ok(files.includes('test/acceptance-20261123-workday-real-url-tests.test.js'),
    `npm test must still run these offline checks, but its script runs: ${files.slice(0, 25).join(', ') || 'nothing'}`);
});

test('test_ac2_live_test_files_fail_at_once_without_a_live_run', () => {
  const files = readdirSync(LIVE).filter((f) => /\.test\.[cm]?js$/.test(f));
  assert.ok(files.length > 0, 'smart-filler/test/live/ must hold the live tests');
  for (const f of files) {
    const code = read(join(LIVE, f)).split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
    assert.doesNotMatch(code, /from\s+['"]playwright|import\(\s*['"]playwright|require\(\s*['"]playwright/,
      `test/live/${f} must not start a browser itself (it loads Playwright)`);
    assert.doesNotMatch(code, /src\/cli\.js|src\/engine\.js/, `test/live/${f} must not run the filler itself`);
  }
  const started = Date.now();
  const r = spawnSync(process.execPath, ['--test', '--test-force-exit', '--test-reporter=tap', ...files.map((f) => `test/live/${f}`)],
    { cwd: SF, env: childEnv(), encoding: 'utf8', input: '', timeout: 120_000 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  assert.notEqual(r.status, 0, 'without WORKDAY_LIVE_RUN the live tests must fail');
  assert.match(out, /^# pass 0$/m, 'no live test may pass without a live run');
  assert.match(out, /^# skipped 0$/m, 'without a live run the live tests must fail, not skip');
  assert.match(out, /npm run test:workday-live/, 'the failure must say to run npm run test:workday-live');
  assert.ok((Date.now() - started) / 1000 < 60, 'without a live run the live tests must fail at once');
});

// ---- AC-3: the fixed list of postings, and a URL not on it is refused before it is opened ---------------------------

test('test_ac3_postings_list_has_2_or_3_workday_postings', () => {
  const list = listedPostings();
  assert.ok(Array.isArray(list), 'smart-filler/test/live/postings.json must hold a list of postings');
  assert.ok(list.length >= 2 && list.length <= 3, `postings.json must list 2 or 3 postings, it lists ${list.length}`);
  for (const p of list) {
    assert.ok(p.company && p.url && p.datePicked, `each posting needs company, url and datePicked: ${JSON.stringify(p)}`);
    const host = new URL(p.url).hostname.toLowerCase();
    assert.ok(host === 'myworkdayjobs.com' || host.endsWith('.myworkdayjobs.com'), `${p.url} is not on a myworkdayjobs.com host`);
  }
});

test('test_ac3_an_unlisted_url_is_refused_before_it_is_opened', async () => {
  const { loadPostings, assertAllowed } = await importFile(POSTINGS_JS);
  const list = loadPostings(join(LIVE, 'postings.json'));
  for (const p of list) assert.doesNotThrow(() => assertAllowed(p.url, list), `${p.url} is on the list and must be allowed`);
  const first = new URL(list[0].url);
  const refused = [
    'https://example-employer.wd1.myworkdayjobs.com/en-US/External/job/Remote/Some-Job_R0001', // another Workday posting
    `${first.origin}${first.pathname.replace(/[^/]+$/, 'Another-Job_R9999')}`,                 // the same site, another job
    `https://${first.hostname}.evil.example${first.pathname}`,                                  // a look-alike host
    'https://boards.greenhouse.io/someco/jobs/1',                                               // not Workday
    'not a url',
  ];
  for (const url of refused) {
    assert.throws(() => assertAllowed(url, list), (e) => e.name === 'NotListed', `${url} must be refused (NotListed) before any page opens`);
  }
});

// ---- AC-7 (offline half): submit only with --submit, never twice (the ledger), at most 3 per run ---------------------
// The live half (typing "submit" at the prompt) is the owner's: agents never pass --submit.

test('test_ac7_submit_decision_needs_the_flag_skips_the_ledger_and_stops_at_3', () => {
  const site = new URL(listedPostings()[0].url).hostname;
  const ask = (submitMode, alreadySubmitted, submittedThisRun) => ['shouldSubmit', [{ submitMode, alreadySubmitted, submittedThisRun }]];
  const [noFlag, noFlagLater, inLedger, ...fresh] = runHelpers([ask(false, false, 0), ask(false, false, 2), ask(true, true, 0),
    ask(true, false, 0), ask(true, false, 1), ask(true, false, 2), ask(true, false, 3), ask(true, false, 4)]);
  assert.equal(noFlag, false, 'without --submit nothing is submitted');
  assert.equal(noFlagLater, false, 'without --submit nothing is submitted');
  assert.equal(inLedger, false, 'a posting already in the ledger is not submitted again');
  assert.deepEqual(fresh, [true, true, true, false, false], 'with --submit, a run submits new postings until 3 are sent, then no more');
  const [left] = runHelpers([['outcomeOf', [READY, { site, submitMode: true, submitThis: false }]]]);
  assert.equal(left.status, 'ready', 'a posting not chosen for submitting (in the ledger, or 3 already sent) is reported as left on Review');
});

test('test_ac7_a_posting_in_the_ledger_counts_as_submitted_on_later_runs', async () => {
  const ledger = await importFile(LEDGER_JS);
  const { loadConfig } = await importFile(CONFIG_JS);
  for (const name of ['ledgerPath', 'openLedger', 'hasSubmitted', 'recordSubmission', 'listSubmissions']) {
    assert.equal(typeof ledger[name], 'function', `test/live/ledger.js must export ${name}()`);
  }
  const home = tempHome({ email: EMAIL, gmail: true });
  const config = loadConfig(home.configFile);
  const path = ledger.ledgerPath(config);
  assert.equal(path, join(dirname(config.dbPath), 'workday-live-ledger.db'), 'the ledger sits next to Job Apply\'s database');
  assert.ok(!path.split(sep).includes('private'), 'the ledger is never in private/');
  const posting = listedPostings()[0];
  let db = ledger.openLedger(path);
  try {
    assert.equal(ledger.hasSubmitted(db, posting.url), false, 'a new ledger has no submissions');
    ledger.recordSubmission(db, { url: posting.url, company: posting.company, email: EMAIL,
      confirmation: 'Thank you for applying (made-up test row)', submittedAt: '2026-11-20T10:00:00.000Z' });
  } finally {
    db.close();
  }
  db = ledger.openLedger(path); // a later run
  try {
    assert.equal(ledger.hasSubmitted(db, posting.url), true, 'a later run sees the posting as already submitted');
    ledger.recordSubmission(db, { url: posting.url, company: posting.company, email: EMAIL, confirmation: 'again', submittedAt: '2026-11-21T10:00:00.000Z' });
    const rows = ledger.listSubmissions(db);
    assert.equal(rows.length, 1, 'a posting is in the ledger once');
    assert.equal(rows[0].url, posting.url);
    assert.equal(rows[0].company, posting.company);
    assert.equal(rows[0].submitted_at, '2026-11-20T10:00:00.000Z', 'the first submission\'s date is kept');
    assert.match(String(rows[0].confirmation), /Thank you for applying/);
    const [decision] = runHelpers([['shouldSubmit', [{ submitMode: true, alreadySubmitted: ledger.hasSubmitted(db, posting.url), submittedThisRun: 0 }]]]);
    assert.equal(decision, false, 'with --submit, a posting in the ledger is not submitted again');
  } finally {
    db.close();
  }
});

// ---- AC-8 (offline half): a CAPTCHA stop is reported as "CAPTCHA at <site> — not solved by design" -------------------
// The inputs are what the filler itself writes when it meets a CAPTCHA (smart-filler/src/engine.js and src/cli.js).

test('test_ac8_a_captcha_stop_is_reported_as_not_solved_by_design', () => {
  const site = new URL(listedPostings()[0].url).hostname;
  const stops = [
    fillerStop('needs_human', 'A CAPTCHA is on the page.'),
    fillerStop('needs_human', 'The sign-in page requires human verification.'),
    fillerStop('needs_human', 'Account: CAPTCHA on the sign-up page.'),
  ];
  const outcomes = runHelpers(stops.map((stop) => ['outcomeOf', [stop, { site, submitMode: false, submitThis: false }]]));
  outcomes.forEach((o, i) => {
    assert.equal(o.status, 'captcha', `"${stops[i].reason}" must be recorded as a CAPTCHA`);
    assert.equal(o.message, CAPTCHA_SAID(site), `"${stops[i].reason}" must say exactly: ${CAPTCHA_SAID(site)}`);
  });
});

test('test_ac8_other_stops_are_not_reported_as_a_captcha', () => {
  const site = new URL(listedPostings()[0].url).hostname;
  const stops = [
    READY,
    fillerStop('needs_human', 'Review validation failed; application was not submitted.'),
    fillerStop('failed', 'No application form and no Apply button on the page.'),
    { state: 'done', status: 'account_issue', reason: 'This Workday account is on hold.', message: 'This Workday account is on hold.', at: '2026-11-25T09:00:00.000Z' },
  ];
  const outcomes = runHelpers(stops.map((stop) => ['outcomeOf', [stop, { site, submitMode: false, submitThis: false }]]));
  outcomes.forEach((o, i) => {
    assert.equal(o.status, stops[i].status, `a "${stops[i].status}" stop must keep its status`);
    assert.notEqual(o.message, CAPTCHA_SAID(site), `a "${stops[i].status}" stop is not a CAPTCHA`);
  });
});

// ---- AC-9: --list never prints a password --------------------------------------------------------------------------

let listed = null;
function listRun() {
  listed ??= (async () => {
    const home = tempHome({ email: EMAIL, gmail: true });
    const posting = listedPostings().at(-1);
    const site = new URL(posting.url).hostname;
    await seedDb(home.dbPath, { account: { site, company: posting.company, email: EMAIL, password: PASSWORD, sealed: SEALED } });
    return { home, posting, site, ...runLive(['--list'], home) };
  })();
  return listed;
}

test('test_ac9_list_never_prints_a_password', async () => {
  const r = await listRun();
  assert.equal(r.code, 0, `npm run test:workday-live -- --list must run and exit 0, it exited ${r.code}:\n${r.out.slice(0, 1500)}`);
  assert.ok(r.stdout.includes(r.posting.company) && r.stdout.includes(r.site),
    `--list must show the saved Workday account (company and site). It printed:\n${r.out.slice(0, 1500)}`);
  assert.ok(!r.out.includes(PASSWORD), '--list printed the saved password');
  assert.ok(!r.out.includes(SEALED), '--list printed the sealed password');
});

test('test_ac9_list_shows_each_submission_in_the_ledger_and_no_password', async () => {
  const home = tempHome({ email: EMAIL, gmail: true });
  const posting = listedPostings()[0];
  await seedDb(home.dbPath, { account: { site: new URL(posting.url).hostname, company: posting.company, email: EMAIL, password: PASSWORD } });
  const ledger = await importFile(LEDGER_JS);
  const { loadConfig } = await importFile(CONFIG_JS);
  const db = ledger.openLedger(ledger.ledgerPath(loadConfig(home.configFile)));
  try {
    ledger.recordSubmission(db, { url: posting.url, company: posting.company, email: EMAIL,
      confirmation: 'Thank you for applying (made-up test row)', submittedAt: '2026-11-20T10:00:00.000Z' });
  } finally {
    db.close();
  }
  const r = runLive(['--list'], home);
  assert.equal(r.code, 0, `--list must run and exit 0, it exited ${r.code}:\n${r.out.slice(0, 1500)}`);
  assert.ok(r.stdout.includes(posting.url), `--list must show the submitted posting. It printed:\n${r.out.slice(0, 1500)}`);
  assert.match(r.stdout, /2026-11-20/, '--list must show the date it was submitted');
  assert.match(r.stdout, /\byes\b/i, '--list must say it was submitted');
  assert.ok(!r.out.includes(PASSWORD), '--list printed the saved password');
  assert.ok(!r.out.includes(EMAIL), '--list printed the full job-site email');
});

// ---- AC-10: nothing from private/ is read directly, printed or put in the run record ----------------------------------

test('test_ac10_live_files_read_private_files_only_through_job_applys_loaders', () => {
  for (const f of [RUN_JS, PREFLIGHT_JS]) assert.ok(existsSync(f), `${rel(f)} (part of the live command) must exist to be checked`);
  const READ_CALL = /\b(readFileSync|readFile|createReadStream|openSync|readdirSync|loadCredentials|DatabaseSync)\s*\(/;
  const IMPORT_PRIVATE = /\b(import|require)\b[^\n]*['"`][^'"`]*\/private\//;
  const hits = [];
  for (const f of listFiles(LIVE).filter((p) => /\.[cm]?js$/.test(p))) {
    read(f).split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return; // a comment
      if ((READ_CALL.test(line) && /private/.test(line)) || IMPORT_PRIVATE.test(line)) hits.push(`${rel(f)}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, [], 'these lines read a private/ file directly instead of through Job Apply\'s loaders (loadConfig and the rest)');
});

test('test_ac10_a_run_that_cannot_start_prints_nothing_from_private', async () => {
  const r = await serverDownRun();
  assert.match(r.out, CANT_START, `the run must stop because the server is not running. It printed:\n${r.out.slice(0, 1500)}`);
  assert.ok(!r.out.includes(EMAIL), 'it printed the job-site email from private/config.json');
  assert.ok(!r.out.includes(GMAIL_TOKEN), 'it printed the Gmail token');
  assert.ok(!r.out.includes(PASSWORD), 'it printed a saved job-site password');
  assert.ok(!r.out.includes(SEALED), 'it printed a sealed job-site password');
  assert.ok(!r.out.includes(ANSWER), 'it printed an answer from the answer bank');
});

test('test_ac10_list_shows_the_job_site_email_masked', async () => {
  const r = await listRun();
  assert.equal(r.code, 0, `--list must run and exit 0, it exited ${r.code}:\n${r.out.slice(0, 1500)}`);
  assert.ok(!r.out.includes(EMAIL), '--list printed the full job-site email');
  assert.ok(r.stdout.includes(MASKED), `--list must show the email masked as ${MASKED}`);
});

test('test_ac10_mask_email_keeps_only_the_first_letter_and_the_domain', () => {
  const [a, b] = runHelpers([['maskEmail', ['tester.one@gmail.com']], ['maskEmail', [EMAIL]]]);
  assert.equal(a, 't…@gmail.com');
  assert.equal(b, MASKED);
});

test('test_ac10_a_verification_email_wait_is_recorded_without_the_email', () => {
  const site = new URL(listedPostings()[0].url).hostname;
  // What the filler writes when Gmail found no verification email in time and it waits for a person (src/cli.js,
  // waitForLink and waitForCode): both name the job-site email.
  const link = { state: 'waiting', message: `Open the verification link ${site} emailed to ${EMAIL}. Smart Filler signs in by itself once it's verified.`, at: '2026-11-25T09:00:00.000Z' };
  const code = { state: 'waiting', message: `Type the code ${site} emailed to ${EMAIL} into the Workday page in the Job Apply Chrome window, then press its button. Smart Filler goes on by itself.`, at: '2026-11-25T09:00:00.000Z' };
  const [fromLink, fromCode] = runHelpers([link, code].map((stop) => ['outcomeOf', [stop, { site, submitMode: false, submitThis: false }]]));
  for (const o of [fromLink, fromCode]) {
    assert.ok(!JSON.stringify(o).includes(EMAIL), 'the outcome kept for the run record shows the job-site email');
    assert.ok(!['ready', 'submitted'].includes(o.status), `a site still waiting for its verification email is not ${o.status}`);
  }
  assert.ok(String(fromLink.message).startsWith(`No verification email from ${site} to your job-site email`),
    `the outcome must say: No verification email from ${site} to your job-site email ... (it said: ${fromLink.message})`);
});

// ---- AC-11: the mock Workday site and the saved Workday pages are gone, and no fake Workday test is left -------------

const SAVED_PAGES = ['alkami-ethnicity', 'collegeboard-salary', 'looser-gender', 'slate-disability', 'wex-skills-field-of-study'];

// Test files outside smart-filler/test/live/, in every part. This file is left out: it names the removed files only to
// check that they are gone.
function testFilesOutsideLive() {
  const files = [];
  for (const root of [join(SF, 'test'), join(REPO, 'accounts', 'test'), join(REPO, 'finder', 'test'), join(REPO, 'filler', 'test-harness')]) {
    if (!existsSync(root)) continue;
    for (const f of listFiles(root)) {
      if (f.startsWith(LIVE + sep) || f === THIS_FILE) continue;
      if (/\.([cm]?js|py|html?|json)$/.test(f)) files.push(f);
    }
  }
  for (const name of readdirSync(join(REPO, 'server'))) if (/^test_.*\.py$/.test(name)) files.push(join(REPO, 'server', name));
  for (const f of [join(REPO, 'gateway', 'test_gateway.py'), join(REPO, 'test_launcher.py')]) if (existsSync(f)) files.push(f);
  return files;
}

test('test_ac11_mock_site_and_saved_workday_pages_are_gone', () => {
  assert.ok(!existsSync(join(SF, 'mock')), 'smart-filler/mock/ (the mock Workday site) must be deleted');
  const fixtures = join(HERE, 'fixtures');
  const left = existsSync(fixtures) ? readdirSync(fixtures).filter((f) => SAVED_PAGES.some((page) => f.startsWith(page))) : [];
  assert.deepEqual(left, [], 'the five saved Workday pages in smart-filler/test/fixtures/ must be deleted');
  const e2e = join(SF, 'e2e', 'server.mjs');
  if (existsSync(e2e)) assert.doesNotMatch(read(e2e), /mock-workday|myworkday|data-automation-id/i, 'npm run e2e must no longer run the mock Workday site');
  const scripts = JSON.parse(read(join(SF, 'package.json'))).scripts ?? {};
  if (scripts.e2e) {
    const target = /node\s+(\S+)/.exec(scripts.e2e)?.[1];
    assert.ok(target && existsSync(join(SF, target)), `npm run e2e points at ${target}, which is gone`);
  }
});

test('test_ac11_no_test_outside_live_uses_the_mock_site_or_a_saved_workday_page', () => {
  const uses = new RegExp(`mock-workday|smart-filler/mock/|['"\`](\\.\\./)+mock/|['"\`]\\./mock/|e2e/server\\.mjs|${SAVED_PAGES.join('|')}`);
  const hits = [];
  for (const f of testFilesOutsideLive()) {
    const m = uses.exec(read(f));
    if (m) hits.push(`${rel(f)} (${m[0]})`);
  }
  assert.deepEqual(hits, [], 'these tests outside smart-filler/test/live/ still use the mock Workday site or a saved Workday page');
});

test('test_ac11_no_test_outside_live_builds_a_made_up_workday_page', () => {
  // data-automation-id is Workday's own page markup: a test outside test/live/ that writes it makes up a Workday page.
  const hits = testFilesOutsideLive().filter((f) => /data-automation-id/.test(read(f))).map(rel);
  assert.deepEqual(hits, [], 'these tests outside smart-filler/test/live/ still make up Workday pages (Amendment 3 deletes those cases)');
});

// ---- AC-12: CLAUDE.md and README.md state the rule in R11 (merged in the docs PR; checked here, not rewritten) ---------

function assertStatesTheLiveWorkdayRule(file) {
  const text = read(join(REPO, file)).replace(/\*\*/g, '');
  const missing = [
    [/real (job-site )?account/i, 'live Workday tests use the owner\'s real account'],
    [/real postings|test\/live\/postings\.json/i, 'they fill real postings'],
    [/stops? (at|on) Review/i, 'they stop at Review'],
    [/submits only when (the owner|you) runs? it with `--submit` and types? `submit`/i, 'they submit only with --submit and a typed submit'],
    [/agents never (pass `--submit`|do\b)/i, 'agents never pass --submit'],
    [/npm run test:workday-live/, 'they run only through npm run test:workday-live'],
    [/`npm test` (runs no live test|opens no real site)/i, 'npm test runs no live test'],
    [/no mock Workday tests/i, 'there are no mock Workday tests'],
  ].filter(([pattern]) => !pattern.test(text)).map(([, said]) => said);
  assert.deepEqual(missing, [], `${file} must state the live Workday test rule (spec R11); it does not say: ${missing.join('; ')}`);
}

test('test_ac12_claude_md_states_the_live_workday_rule', () => assertStatesTheLiveWorkdayRule('CLAUDE.md'));

test('test_ac12_readme_states_the_live_workday_rule', () => assertStatesTheLiveWorkdayRule('README.md'));

// ---- AC-13: the Auto Submit rules and the AI safety checks are unchanged ---------------------------------------------

test('test_ac13_auto_submit_rules_and_ai_safety_checks_are_unchanged', () => {
  const git = (...args) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8' }).trim();
  let base = null;
  for (const ref of ['origin/main', 'main']) {
    try { base = git('merge-base', 'HEAD', ref); break; } catch { /* try the next name */ }
  }
  assert.ok(base, 'could not find where this branch left main (no origin/main or main)');
  const diff = git('diff', base, '--', 'server/server.py', 'server/ai.py');
  const files = diff.split('\n').filter((line) => line.startsWith('diff --git')).join('; ');
  assert.equal(diff, '', `the Auto Submit rules (server/server.py) and the AI safety checks (server/ai.py) must not change: ${files}`);
});

// ---- AC-14: the rule files say to run npm run test:workday-live for any Workday change --------------------------------

test('test_ac14_rules_say_to_run_the_live_command_for_any_workday_change', () => {
  const claude = read(join(REPO, 'CLAUDE.md')).split('\n');
  const start = claude.findIndex((line) => /^## Commands\b/.test(line));
  const end = claude.findIndex((line, i) => i > start && /^## /.test(line));
  const commands = start < 0 ? '' : claude.slice(start, end < 0 ? undefined : end).join('\n');
  const missing = [];
  if (!/npm run test:workday-live/.test(commands) || !/Workday/.test(commands)) missing.push('CLAUDE.md (Commands)');
  for (const f of ['.claude/agents/verifier.md', '.claude/agents/test-writer.md', '.claude/skills/build-item/SKILL.md']) {
    const text = existsSync(join(REPO, f)) ? read(join(REPO, f)) : '';
    if (!/npm run test:workday-live/.test(text) || !/Workday/.test(text)) missing.push(f);
  }
  assert.deepEqual(missing, [], `these must say to run npm run test:workday-live for any Workday change: ${missing.join(', ')}`);
});
