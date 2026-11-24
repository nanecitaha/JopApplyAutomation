// Reproduction for work item 20261123-workday-account-creator: on the owner's own computer, does Smart Filler in the tab
// (filler/workday/run.js) get its job-site account when it talks to the app the way the panel does by default?
//
// Set up as the launcher sets things up (launcher.py): the Python server on its own port with JOB_APPLY_CONFIG and
// JOB_APPLY_KEY, and no gateway. The panel's default server address is that server (filler/panel/panel.js DEFAULTS
// tailorUrl), so the run's base is the server itself. Test data only: a throwaway config, database and key, the mock
// Workday site on localhost, no AI (useAi: false), nothing from private/ or data/, no real site.
//
// Run from the project folder: node work/20261123-workday-account-creator/evidence/repro-extension-account-lookup.mjs
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from '../../../smart-filler/node_modules/playwright-core/index.mjs';
import { startMock } from '../../../smart-filler/mock/mock-workday.js';
import { KEY, openTestDb } from '../../../finder/test/helpers.js';
import { readFillerSettings } from '../../../finder/src/extCrawl.js';
import { accountSettings } from '../../../finder/src/siteAccounts.js';

const ROOT = resolve(import.meta.dirname, '../../..');
globalThis.SFExtension = true;
createRequire(import.meta.url)('../../../filler/lib/match.js');
const { fillWorkday } = await import('../../../filler/workday/run.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => done(p)); }); });

// A throwaway install: <T>/private/config.json and its database, with the test admin and their test key.
const T = mkdtempSync(join(tmpdir(), 'repro-accounts-'));
mkdirSync(join(T, 'private'));
const config = join(T, 'private', 'config.json');
writeFileSync(config, JSON.stringify({ template_path: join(T, 'missing.docx'), output_dir: T, placeholder: '{{x}}', font_size_pt: 10, font_color_hex: '000000',
  file_name: 'Test_Resume.docx', backup_resume_path: join(T, 'resume.pdf'), db_path: join(T, 'jobs.db'), prompt_path: join(T, 'prompt.txt'),
  home_location: 'Irvine, CA', location_placeholder: '{{loc}}', accounts: { email: 'admin-jobs@example.test', profile_dir: join(T, 'profile') } }));
writeFileSync(join(T, 'prompt.txt'), 'List the tools.');
const db = await openTestDb(join(T, 'jobs.db'));
const switchOn = accountSettings(db, readFillerSettings(db));
db.raw.close();
console.log(`Job-site accounts for the test person: ${switchOn.enabled ? 'ON' : 'off'} (nothing saved, so the default)`);

// The Python server, started the way launcher.py starts it (no gateway).
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const py = join(ROOT, 'server', 'venv', 'bin', 'python');
let serverOut = '';
const server = spawn(py, [join(ROOT, 'server', 'server.py')], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(port), JOB_APPLY_CONFIG: config, JOB_APPLY_KEY: KEY, PYTHONUNBUFFERED: '1' } });
server.stdout.on('data', (d) => { serverOut += d; });
server.stderr.on('data', (d) => { serverOut += d; });
const mock = await startMock();
let browser;
try {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`${base}/test`)).ok) break; } catch { /* not up yet */ } await sleep(250); }
  const headers = async (h = {}) => ({ ...h, 'X-Job-Apply-Key': KEY, 'X-Job-Apply-Device': 'repro' });

  // 1. What the run asks first: this person's account on the site.
  const lookup = await fetch(`${base}/accounts/site?site=127.0.0.1`, { headers: await headers() });
  console.log(`GET ${'<server>'}/accounts/site?site=127.0.0.1 -> HTTP ${lookup.status}: ${(await lookup.text()).replace(/\s+/g, ' ').slice(0, 120)}`);

  // 2. The real Workday run in a tab, as the panel starts it, on a mock Workday Create Account page.
  browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const page = await (await browser.newContext()).newPage();
  const session = await page.context().newCDPSession(page);
  const handlers = [];
  for (const event of ['Page.frameNavigated', 'Page.navigatedWithinDocument', 'Page.domContentEventFired', 'Page.loadEventFired']) {
    session.on(event, (params) => { for (const fn of handlers) fn(event, params); });
  }
  const transport = { send: (m, p) => session.send(m, p), onEvent: (fn) => handlers.push(fn), onClose: () => {} };
  const said = [];
  const r = await fillWorkday({ transport, url: `${mock.base}/job-wdaccount`, base, headers, bank: {}, useAi: false, signInWait: 5000,
    say: (t) => said.push(String(t)), ask: async () => null });
  console.log(`Run result: ${r.status}: ${r.reason}`);
  console.log(`The panel was told: ${said.find((t) => /Sign in or create your account/.test(t)) || '(no sign-in message)'}`);
  console.log(`Accounts made on the mock Workday site: ${(mock.log.signups || []).length}`);
  const gap = lookup.status !== 200 && !(mock.log.signups || []).length;
  console.log(gap ? 'REPRODUCED: with accounts on, the run gets no account from the server and asks the person to sign in by hand.'
    : 'NOT REPRODUCED: the run got its account answer.');
  process.exitCode = gap ? 1 : 0;
} finally {
  await browser?.close();
  mock.server.close();
  server.kill();
  if (process.exitCode === undefined) console.log(serverOut.slice(-2000));
}
