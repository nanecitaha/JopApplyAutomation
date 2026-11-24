// Acceptance tests for work item 20261123-workday-account-creator (work/20261123-workday-account-creator/spec.md):
// job-site accounts are on by default for everyone, a saved "off" sticks after the one-time switch-on, and the words
// people read say so. The dashboard is the real one (finder/src/ui.html served by createApp), opened in a real headless
// browser; the database is a throwaway file with test people only. No real site is reached.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { readFillerSettings } from '../src/extCrawl.js';
import { createRunner } from '../src/runner.js';
import { HEADER } from '../src/shared/accessKey.js';
import { forUser } from '../src/shared/scoped.js';
import { accountSettings } from '../src/siteAccounts.js';
import { createApp } from '../src/ui.js';
import { addPerson, OTHER, OTHER_KEY, KEY, openTestDb } from './helpers.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const SITE = 'acme.wd5.myworkdayjobs.com';
const THEIR_EMAIL = 'other@example.test';

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

// The dashboard on a database file (so a "restart" opens the same file again), with one ordinary person in it.
async function startDashboard(dbPath, key = randomBytes(32)) {
  const db = await openTestDb(dbPath);
  addPerson(db, OTHER, { key: OTHER_KEY, name: 'Other Person', email: THEIR_EMAIL });
  const dir = mkdtempSync(join(tmpdir(), 'acc-dash-'));
  const runner = createRunner({ config: { root: '/proj' }, cliPath: '/proj/src/cli.js', historyPath: join(dir, 'runs.jsonl'), spawnImpl: () => { throw new Error('no runs in this test'); } });
  // readPage is left out on purpose: the real finder/src/ui.html is served.
  const server = createApp({ db: db.raw, config: { root: '/proj', dbPath: join(dir, 'jobs.db'), bigTechFile: join(REPO, 'finder', 'bigTech.json') }, runner,
    schedule: async () => 'Daily discovery: OFF', accessKey: KEY, accountsKey: key });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (path) => {
    const res = await fetch(base + path, { headers: { [HEADER]: OTHER_KEY } });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  return { db, theirs: forUser(db.raw, OTHER), base, get, key,
    close: async () => { await new Promise((resolve) => server.close(resolve)); db.raw.close(); } };
}

// The person opens the dashboard's Smart Filler section, signed in as themselves (their key on every request).
async function openSmartFillerSection(base) {
  const ctx = await browser.newContext({ extraHTTPHeaders: { [HEADER]: OTHER_KEY } });
  const page = await ctx.newPage();
  await page.goto(`${base}/#smart-filler`);
  // The section's values arrive from /api/filler-settings a moment after the page: wait until they are in.
  await page.waitForFunction(() => document.querySelector('#f-threshold')?.value !== '', null, { timeout: 15000 });
  return { page, close: () => ctx.close() };
}

const oldSavedOff = JSON.stringify({ resumeMode: 'tailor', tailorTimeout: 180, threshold: 0.6, autoRun: false, displayResumePath: false, useAi: true, autoDelay: 15,
  siteAccounts: false, accountEmail: '' });

test('test_ac1_on_for_new_people: a person with nothing saved sees the box ticked, and the account lookup answers on with their sign-in email', async () => {
  const f = await startDashboard(join(mkdtempSync(join(tmpdir(), 'acc-ac1-')), 'jobs.db'));
  try {
    assert.equal(f.db.raw.prepare("SELECT COUNT(*) AS n FROM settings WHERE user_id = ? AND key = 'smart_filler'").get(OTHER).n, 0, 'nothing saved for this person');
    const dash = await openSmartFillerSection(f.base);
    try {
      assert.equal(await dash.page.isChecked('#f-siteAccounts'), true,
        'the box "Let Smart Filler create and sign in to job-site accounts for me (Workday)" is ticked for someone who never saved it');
    } finally {
      await dash.close();
    }
    // What the extension's Smart Filler asks before a Workday sign-in page.
    const lookup = await f.get(`/ext/accounts/site?site=${SITE}`);
    assert.equal(lookup.status, 200);
    assert.deepEqual(lookup.data, { enabled: true, email: THEIR_EMAIL, password: null, status: null, site: SITE });
    // What a batch run reads for the same person (the same settings, through accountSettings).
    assert.deepEqual(accountSettings(f.theirs, readFillerSettings(f.theirs)), { enabled: true, email: THEIR_EMAIL });
  } finally {
    await f.close();
  }
});

test('test_ac2_existing_people_switched_on_once: a saved "off" from before the update shows ticked once; unticked and saved, it stays off after a restart', async () => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'acc-ac2-')), 'jobs.db');
  const key = randomBytes(32);
  let f = await startDashboard(dbPath, key);
  try {
    // Their row as it was saved before this change: every box written by Save, job-site accounts off.
    f.db.raw.prepare("INSERT INTO settings (user_id, key, value) VALUES (?, 'smart_filler', ?)").run(OTHER, oldSavedOff);
    let dash = await openSmartFillerSection(f.base);
    try {
      assert.equal(await dash.page.isChecked('#f-siteAccounts'), true, 'after the update, their old saved "off" is switched on once');
      // They untick it on purpose and press Save.
      await dash.page.uncheck('#f-siteAccounts');
      await dash.page.click('#filler-form button[type=submit]');
      await dash.page.waitForFunction(() => /Saved/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 10000 });
    } finally {
      await dash.close();
    }
    assert.equal((await f.get(`/ext/accounts/site?site=${SITE}`)).data.enabled, false, 'off right after Save');
  } finally {
    await f.close();
  }
  // A restart: the app opens the same database again.
  f = await startDashboard(dbPath, key);
  try {
    const dash = await openSmartFillerSection(f.base);
    try {
      assert.equal(await dash.page.isChecked('#f-siteAccounts'), false, 'still unticked on the dashboard after a restart');
    } finally {
      await dash.close();
    }
    for (let i = 0; i < 3; i++) {
      assert.equal(readFillerSettings(f.theirs).siteAccounts, false, `read ${i + 1}: still off`);
      assert.equal((await f.get('/api/filler-settings')).data.siteAccounts, false, `dashboard read ${i + 1}: still off`);
      assert.equal((await f.get('/ext/crawl/settings')).data.siteAccounts, false, `extension read ${i + 1}: still off`);
      assert.equal((await f.get(`/ext/accounts/site?site=${SITE}`)).data.enabled, false, `account lookup ${i + 1}: off`);
    }
    assert.equal(accountSettings(f.theirs, readFillerSettings(f.theirs)).enabled, false, 'a batch run reads it as off too');
  } finally {
    await f.close();
  }
});

// ---------- AC-13: the words people read ----------

// The dashboard's text under the box: the <p class="muted"> right after the "Email for job-site accounts" box.
function dashboardText() {
  const html = readFileSync(join(REPO, 'finder', 'src', 'ui.html'), 'utf8');
  const at = html.indexOf('id="f-accountEmail"');
  assert.ok(at > 0, 'the email box for job-site accounts is on the dashboard');
  const p = /<p class="muted">([\s\S]*?)<\/p>/.exec(html.slice(at));
  assert.ok(p, 'there is a text under the box');
  return p[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}

// The README's "Accounts on application sites" section, up to the next section.
function readmeSection() {
  const md = readFileSync(join(REPO, 'README.md'), 'utf8');
  const start = md.indexOf('## Accounts on application sites');
  assert.ok(start >= 0, 'README has the "Accounts on application sites" section');
  const end = md.indexOf('\n## ', start + 5);
  return md.slice(start, end < 0 ? undefined : end).replace(/\s+/g, ' ');
}

const docText = () => readFileSync(join(REPO, 'docs', 'site-accounts.md'), 'utf8').replace(/\s+/g, ' ');

function saysWhatItDoes(name, text) {
  assert.match(text, /\bon by default\b|\bon \(the default\)/i, `${name} says it's on by default`);
  assert.match(text, /\bterms\b/i, `${name} says it accepts the site's terms`);
  assert.match(text, /\bprivacy\b/i, `${name} says it accepts the site's privacy notice`);
  assert.match(text, /\bnever\b[^.]{0,80}\bmarketing\b/i, `${name} says it never accepts marketing`);
  assert.match(text, /\b(open|click)\b[^.]{0,80}\b(email|link)\b/i, `${name} says you open the verification email or link`);
  assert.match(text, /\b(type|enter)\b[^.]{0,80}\bcode\b/i, `${name} says you type the code`);
  assert.match(text, /\buntick|\bturn (it |this )?off\b|\bswitch (it |this )?off\b/i, `${name} says how to turn it off`);
  assert.doesNotMatch(text, /\boff by default\b|\boff \(the default\)|\(off by default\)|\bdefault is off\b/i, `${name} no longer says it's off by default`);
}

test('test_ac13_words_match: the dashboard text, docs/site-accounts.md and the README section say on by default, terms not marketing, you verify, and how to turn it off', () => {
  saysWhatItDoes('The dashboard text under the box', dashboardText());
  saysWhatItDoes('docs/site-accounts.md', docText());
  saysWhatItDoes('README "Accounts on application sites"', readmeSection());
});
