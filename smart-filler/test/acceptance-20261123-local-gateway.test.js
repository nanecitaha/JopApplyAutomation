// Acceptance tests for 20261123-local-gateway, the browser side (AC-9). Spec: work/20261123-local-gateway/spec.md.
// Real Chrome against the real gateway (gateway/gateway.py) and the real dashboard (finder/src/cli.js ui), both on
// localhost, with a temp database and test people. This is what proves Chrome keeps the sign-in cookies on
// http://localhost. Nothing real is reached, nothing in private/ or data/ is used, nothing is submitted.
//
// AC-10 and AC-11 ran Smart Filler on the mock Workday site; they were deleted with it (20261123-workday-real-url-tests:
// Workday is tested live only).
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
