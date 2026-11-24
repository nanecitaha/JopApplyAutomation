// Acceptance tests for 20261123-local-gateway, the browser side (AC-9). Spec: work/20261123-local-gateway/spec.md.
// Real Chrome against the real gateway (gateway/gateway.py) and the real dashboard (finder/src/cli.js ui), both on
// localhost, with a temp database and test people. This is what proves Chrome keeps the sign-in cookies on
// http://localhost. Nothing real is reached, nothing in private/ or data/ is used, nothing is submitted.
//
// AC-10 and AC-11 load Smart Filler as a real unpacked extension in Playwright's own Chromium (a persistent context
// with --load-extension; Google Chrome refuses that, Chromium accepts it) and run it on the localhost Workday mock
// (smart-filler/mock/), through the real gateway and dashboard. The mock site's name is mapped to 127.0.0.1.
// The dashboard makes its job-site-accounts key in the project's private/ folder (this worktree's), as it always does.
//
// Run: .claude/scripts/run-one-test.sh smart-filler/test/acceptance-20261123-local-gateway.test.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, openSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startMock } from '../mock/mock-workday.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = mkdtempSync(join(tmpdir(), 'local-gateway-'));
const db = join(dir, 'jobs.db');
const PASSWORD = 'Local-test-pass-1!';
const procs = [];
let browser, gwPort, origin;

const freePort = () => new Promise((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const outputOf = (file) => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };

async function until(check, what, seconds = 40) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) { const v = await check(); if (v) return v; await sleep(150); }
  throw new Error(`${what} did not happen within ${seconds} seconds`);
}

function start(name, command, args, env) {
  const log = join(dir, `${name}.log`);
  const out = openSync(log, 'w');
  const p = spawn(command, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', out, out] });
  procs.push(p);
  return { p, log };
}

before(async () => {
  const serverPort = await freePort();
  gwPort = await freePort();
  origin = `http://localhost:${gwPort}`;
  const config = join(dir, 'config.json');
  writeFileSync(config, JSON.stringify({ db_path: db, ports: { server: serverPort } }));
  const finderConfig = join(dir, 'finder-config.json');
  writeFileSync(finderConfig, JSON.stringify({ masterResume: join(dir, 'Template.docx'), keywordPrompt: join(ROOT, 'prompts', 'jd-keyword-extraction-prompt.md'),
    bigTechFile: join(ROOT, 'finder', 'bigTech.json'), outputDir: join(dir, 'applications'), dbPath: db,
    crawl: { profileDir: join(dir, 'chrome-profile'), maxJobs: 1, maxScrolls: 1, minDelayMs: 1, maxDelayMs: 1 } }));
  // Two test people with a password, made with the gateway's own code.
  const py = spawnSync(process.env.PYTHON || 'python3', ['-c', `
import sys; sys.path.insert(0, 'gateway')
import gateway as gw
p = gw.People(sys.argv[1])
import json
for i, (email, role) in enumerate((('admin@example.test', 'admin'), ('locked@example.test', 'user'))):
    p.write("INSERT INTO users (id, name, email, role, status, password_hash, created_at, folder) VALUES (?, ?, ?, ?, 'approved', ?, 'x', '.')",
            ('00000000-0000-4000-8000-00000000000%d' % (i + 1), 'Test ' + role, email, role, gw.hash_password(sys.argv[2])))
# The admin has job-site accounts switched on (the dashboard's Smart Filler section does the same).
p.write("INSERT INTO settings (user_id, key, value) VALUES ('00000000-0000-4000-8000-000000000001', 'smart_filler', ?)",
        (json.dumps({'siteAccounts': True, 'accountEmail': 'filler@example.test'}),))
`, db, PASSWORD], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(py.status, 0, `could not make the test people: ${py.stderr}`);
  const dash = start('dashboard', 'node', ['finder/src/cli.js', 'ui', '--port', '0', '--no-open', '--config', finderConfig, '--db', db], { JOB_APPLY_CONFIG: config });
  const dashPort = await until(() => /Dashboard running at http:\/\/127\.0\.0\.1:(\d+)\//.exec(outputOf(dash.log))?.[1], 'the dashboard starting');
  const gate = start('gateway', process.env.PYTHON || 'python3', ['gateway/gateway.py', '--db', db, 'serve', '--listen', `127.0.0.1:${gwPort}`,
    '--public-origin', origin, '--redirect-host', '127.0.0.1', '--dashboard-port', dashPort], { JOB_APPLY_CONFIG: config });
  await until(() => outputOf(gate.log).includes('Job Apply gateway on') || (gate.p.exitCode !== null && 'exited'), 'the gateway starting');
  assert.equal(gate.p.exitCode, null, `the gateway stopped instead of starting: ${outputOf(gate.log)}`);
  browser = await chromium.launch({ headless: true, channel: 'chrome' });
});

after(async () => {
  await browser?.close();
  mock?.server.close();
  for (const p of procs) p.kill('SIGKILL');
  rmSync(dir, { recursive: true, force: true });
});

async function signIn(page, email, password) {
  await page.goto(`${origin}/gateway/login`);
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="password"]', password);
  await Promise.all([page.waitForLoadState('load'), page.click('form[action="/gateway/login"] button')]);
}

test('AC-9 signing in on http://localhost works in Chrome and the download is linked to the local address', async () => {
  const page = await browser.newPage();
  await signIn(page, 'admin@example.test', PASSWORD);
  await page.goto(`${origin}/gateway/extension`);
  const button = page.getByText('Download Smart Filler').first();
  assert.ok(await button.isVisible(), `the extension page does not show the download after signing in. It shows: ${(await page.textContent('body')).slice(0, 300)}`);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('a[href="/gateway/extension/download"]')]);
  const zip = join(dir, 'smart-filler.zip');
  await download.saveAs(zip);
  const unzip = spawnSync('unzip', ['-p', zip, 'smart-filler/connection.json'], { encoding: 'utf8' });
  assert.equal(unzip.status, 0, `no smart-filler/connection.json in the download: ${unzip.stderr}`);
  const connection = JSON.parse(unzip.stdout);
  assert.equal(connection.site, origin);
  assert.equal(connection.server, `${origin}/ext`);
  assert.ok(connection.key && String(connection.key).length > 10, 'the download has no key');
  await page.close();
});

test('AC-9 a wrong password is refused, and 5 wrong tries lock the account', async () => {
  const page = await browser.newPage();
  for (let i = 0; i < 5; i++) await signIn(page, 'locked@example.test', 'Wrong-password-9!');
  assert.match(new URL(page.url()).pathname, /\/gateway\/login/, 'a wrong password got in');
  await signIn(page, 'locked@example.test', PASSWORD);
  assert.match(new URL(page.url()).pathname, /\/gateway\/login/, 'the account was not locked after 5 wrong tries');
  await page.close();
});

// ---------- AC-10 and AC-11: a real extension on the mock Workday site ----------
const HOST = 'acme.wd5.myworkdayjobs.com';
const BY_HAND = /Sign in or create your account on this site in this tab/;
const FOLLOW_UP = `Smart Filler can sign in for you once it's the copy from your Job Apply's download page: http://localhost:8470/gateway/extension. Load that one in Chrome and remove this one.`;
let mock;

// Records every line the panel shows in its status box (the const `status` in panel.js can't be wrapped).
const watchStatus = (panel) => panel.evaluate(() => {
  window.__said = [];
  new MutationObserver(() => window.__said.push(document.getElementById('status').textContent)).observe(document.getElementById('status'), { childList: true, characterData: true, subtree: true });
});

async function openExtension(folder) {
  mock ??= await startMock();
  const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'sf-profile-')), {
    headless: false,
    args: ['--headless=new', `--disable-extensions-except=${folder}`, `--load-extension=${folder}`,
      `--host-resolver-rules=MAP ${HOST} 127.0.0.1`, '--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable'] });
  const worker = await until(() => ctx.serviceWorkers()[0], 'the extension loading', 30);
  const id = new URL(worker.url()).host;
  const job = await ctx.newPage();
  const panel = await ctx.newPage();
  await panel.goto(`chrome-extension://${id}/panel/panel.html`);
  await panel.waitForFunction(() => typeof applyWorkdayHere === 'function' && typeof settings === 'object');
  await job.bringToFront(); // the panel's "active tab" is then the job's tab
  // Record what the panel says while it works.
  await watchStatus(panel);
  return { ctx, job, panel, jobUrl: `http://${HOST}:${new URL(mock.base).port}/job-account` };
}

const startFill = (panel, jobUrl) => panel.evaluate((u) => { window.__run = adapterFor(u).apply({ applyUrl: u, company: 'Acme' }).then((r) => { window.__result = r; }, (e) => { window.__result = { error: e.message }; }); }, jobUrl);
const said = (panel) => panel.evaluate(() => window.__said.join('\n'));

function accountRow() {
  const r = spawnSync(process.env.PYTHON || 'python3', ['-c', 'import sqlite3,sys,json; c=sqlite3.connect(sys.argv[1]); print(json.dumps(c.execute("SELECT site_key, email, secret IS NOT NULL FROM accounts").fetchall()))', db], { encoding: 'utf8' });
  return JSON.parse(r.stdout || '[]');
}

test('AC-10 the downloaded copy, signed in once, uses a saved account on the mock site and does not ask for a hand sign-in', async () => {
  const page = await browser.newPage();
  await signIn(page, 'admin@example.test', PASSWORD);
  await page.goto(`${origin}/gateway/extension`);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('a[href="/gateway/extension/download"]')]);
  const zip = join(dir, 'linked.zip');
  await download.saveAs(zip);
  const unpacked = join(dir, 'linked');
  assert.equal(spawnSync('unzip', ['-q', zip, '-d', unpacked]).status, 0);
  await page.close();
  const { ctx, job, panel, jobUrl } = await openExtension(join(unpacked, 'smart-filler'));
  try {
    // Signed in once, as a person would, with the extension's own sign-in code.
    const signed = await panel.evaluate((pw) => SFConnection.signIn(settings, 'admin@example.test', pw), PASSWORD);
    assert.equal(signed.ok, true, `the extension could not sign in through the local gateway: ${JSON.stringify(signed)}`);
    await panel.reload();
    await panel.waitForFunction(() => typeof applyWorkdayHere === 'function' && typeof settings === 'object' && settings.tailorUrl);
    await watchStatus(panel);
    // A saved account for the mock's site, saved the way the run saves one: through the real gateway.
    const saved = await panel.evaluate(async (site) => {
      const { base } = await SFConnection.target(settings);
      const res = await fetch(`${base}/accounts/save`, { method: 'POST', headers: await SFConnection.headers(settings, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ site, company: 'Acme', password: 'Saved-Pass-9!x', status: 'verified', reason: 'saved by the test' }) });
      return { status: res.status, body: await res.text() };
    }, HOST);
    assert.equal(saved.status, 200, `saving an account through the local gateway failed: ${saved.body}`);
    await job.bringToFront();
    await startFill(panel, jobUrl);
    const end = Date.now() + 90000;
    while (Date.now() < end && !mock.log.signins.length) await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(mock.log.signins[0], { e: 'filler@example.test', p: 'Saved-Pass-9!x' }, `Smart Filler did not sign in with the saved account. It said:\n${await said(panel)}`);
    assert.doesNotMatch(await said(panel), BY_HAND);
    assert.equal(mock.log.submitted, 0, 'nothing was submitted');
    assert.deepEqual(accountRow().map(([site, email, sealed]) => [site, email, !!sealed]), [[HOST, 'filler@example.test', true]], 'the account is in the database');
  } finally { await ctx.close(); }
});

// Stand-in for the app's plain Python server (port 5070) that an unlinked copy talks to: it has no /accounts/* paths, so it
// answers 404 to everything, as the real one does for /accounts/site. (The real one can't be used: the owner's own may be on 5070.)
import { createServer as httpServer } from 'node:http';
const plain = httpServer((req, res) => { res.statusCode = 404; res.setHeader('Content-Type', 'application/json'); res.end('{}'); });

test('AC-11 an unlinked copy on the mock with no account says to sign in by hand, then points to the download page', async () => {
  const { ctx, job, panel, jobUrl } = await openExtension(join(ROOT, 'filler'));
  try {
    await new Promise((r) => plain.listen(0, '127.0.0.1', r));
    await panel.evaluate((u) => chrome.storage.local.set({ settings: { tailorUrl: u, resumeMode: 'off', useAi: false, workdayWhere: 'chrome' } }), `http://127.0.0.1:${plain.address().port}`);
    await panel.reload();
    await panel.waitForFunction(() => typeof applyWorkdayHere === 'function' && typeof settings === 'object' && settings.tailorUrl);
    await watchStatus(panel);
    await job.bringToFront();
    await startFill(panel, jobUrl);
    const text = await until(async () => { const t = await said(panel); return BY_HAND.test(t) && t; }, 'the sign-in message', 60)
      .catch(async (e) => assert.fail(`${e.message}. The panel said:\n${await said(panel)}\nResult: ${JSON.stringify(await panel.evaluate(() => window.__result))}`));
    assert.ok(text.includes(FOLLOW_UP), `the old-copy message lacks the download-page sentence. It said:\n${text}`);
  } finally { plain.close(); await ctx.close(); }
});

test('AC-11 a linked copy never shows the download-page sentence', async () => {
  const unpacked = join(dir, 'linked', 'smart-filler');
  const { ctx, job, panel, jobUrl } = await openExtension(unpacked);
  try {
    await panel.evaluate((pw) => SFConnection.signIn(settings, 'admin@example.test', pw), PASSWORD);
    await job.bringToFront();
    await startFill(panel, jobUrl);
    await new Promise((r) => setTimeout(r, 15000));
    assert.doesNotMatch(await said(panel), /download page/);
  } finally { await ctx.close(); }
});
