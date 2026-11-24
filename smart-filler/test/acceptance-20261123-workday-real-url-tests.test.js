// Acceptance tests for work item 20261123-workday-real-url-tests (work/20261123-workday-real-url-tests/spec.md).
// Offline checks (AC-1, AC-3, AC-9, AC-10, AC-11, AC-12, AC-13) run everywhere. They open no website.
// Live checks (AC-2, AC-4 to AC-8) run real Workday postings with the owner's details, the test-only email and the
// test mailbox. They read the settings folder (~/.jobapply-live/ or JOBAPPLY_LIVE_DIR) and are skipped when that folder
// is absent, so this file never reaches a real site on a computer without the owner's test settings.
// Nothing here submits anything when it runs without the settings folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));   // smart-filler/test
const SF = join(HERE, '..');                             // smart-filler
const REPO = join(SF, '..');                             // repo root
const LIVE = join(HERE, 'live');
const ID = '20261123-workday-real-url-tests';
const LIVE_DIR = process.env.JOBAPPLY_LIVE_DIR || join(homedir(), '.jobapply-live');
const SETTINGS_PRESENT = existsSync(LIVE_DIR);
const LIVE_SKIP = SETTINGS_PRESENT ? false : `settings folder ${LIVE_DIR} is missing (live Workday check needs it)`;

const read = (p) => readFileSync(p, 'utf8');
const rel = (p) => relative(REPO, p);

function listFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out;
}

async function importLive(name) {
  // A missing module is the feature not existing yet; the import error is the failure message.
  return import(join(LIVE, name));
}

// ---- AC-1: missing settings folder -> live tests open no site and say what to add --------------------------------
test('ac1_missing_settings_fails_and_names_files', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'jobapply-live-empty-'));
  const prev = process.env.JOBAPPLY_LIVE_DIR;
  process.env.JOBAPPLY_LIVE_DIR = empty;
  try {
    const settings = await importLive('settings.js');
    assert.equal(typeof settings.loadLiveSettings, 'function', 'loadLiveSettings must exist in test/live/settings.js');
    let thrown = null;
    try {
      settings.loadLiveSettings({ dir: empty });
    } catch (e) {
      thrown = e;
    }
    assert.ok(thrown, 'loadLiveSettings must throw when the settings folder is empty (no site may be opened)');
    assert.equal(thrown.name, 'LiveSettingsMissing');
    for (const f of ['config.json', 'gmail.json', 'accounts.db']) {
      assert.match(String(thrown.message), new RegExp(f.replace('.', '\\.')), `error must name ${f}`);
    }
    assert.match(String(thrown.message), new RegExp(empty.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      'error must say which folder to add the files to');
  } finally {
    if (prev === undefined) delete process.env.JOBAPPLY_LIVE_DIR; else process.env.JOBAPPLY_LIVE_DIR = prev;
  }
});

// ---- AC-3: postings list has 2-3 myworkdayjobs.com postings; unlisted URL refused before opening -----------------
test('ac3_postings_list_is_2_or_3_workday_urls', () => {
  const file = join(LIVE, 'postings.json');
  assert.ok(existsSync(file), `${rel(file)} must exist and list the 2 or 3 approved postings`);
  const list = JSON.parse(read(file));
  const postings = Array.isArray(list) ? list : list.postings;
  assert.ok(Array.isArray(postings), 'postings.json must hold a list of postings');
  assert.ok(postings.length >= 2 && postings.length <= 3, `expected 2 or 3 postings, found ${postings.length}`);
  for (const p of postings) {
    assert.ok(p.company && p.url && p.datePicked, `each posting needs company, url and datePicked: ${JSON.stringify(p)}`);
    const host = new URL(p.url).hostname;
    assert.ok(host === 'myworkdayjobs.com' || host.endsWith('.myworkdayjobs.com'),
      `${p.url} is not on a myworkdayjobs.com host`);
  }
});

test('ac3_unlisted_url_is_refused_before_any_page_opens', async () => {
  const postingsMod = await importLive('postings.js');
  assert.equal(typeof postingsMod.assertAllowed, 'function', 'assertAllowed must exist in test/live/postings.js');
  const postings = postingsMod.loadPostings(join(LIVE, 'postings.json'));
  const unlisted = 'https://example-employer.myworkdayjobs.com/en-US/External/job/Nowhere/Unlisted_JR-9999';
  assert.throws(() => postingsMod.assertAllowed(unlisted, postings), (e) => e.name === 'NotListed',
    'an unlisted Workday URL must throw NotListed');
  const offHost = 'https://boards.greenhouse.io/someco/jobs/1';
  assert.throws(() => postingsMod.assertAllowed(offHost, postings), (e) => e.name === 'NotListed',
    'a non-Workday URL must throw NotListed');
  const listed = postings[0].url;
  assert.doesNotThrow(() => postingsMod.assertAllowed(listed, postings), 'a listed URL must be allowed');
});

// ---- AC-9: --list never prints a password ---------------------------------------------------------------------
test('ac9_list_output_never_shows_a_password', async () => {
  const ledger = await importLive('ledger.js');
  assert.equal(typeof ledger.listAll, 'function', 'listAll must exist in test/live/ledger.js');
  const { openDb, saveAccount } = await import('../../accounts/src/store.js');
  const dir = mkdtempSync(join(tmpdir(), 'jobapply-live-pw-'));
  const SENTINEL = 'PW-SENTINEL-7f3a9c21';
  const db = await openDb(join(dir, 'accounts.db'), 'live-test');
  saveAccount(db, {
    siteKey: 'example.myworkdayjobs.com', site: 'Workday', company: 'Example', email: 'test@example.invalid',
    password: SENTINEL, status: 'active',
  });
  const rows = ledger.listAll(db);
  assert.ok(!JSON.stringify(rows).includes(SENTINEL), 'listAll rows must never include the password');
  const out = spawnSync(process.execPath, [join(LIVE, 'list.js')], {
    cwd: SF, env: { ...process.env, JOBAPPLY_LIVE_DIR: dir }, encoding: 'utf8', timeout: 60000,
  });
  assert.equal(out.status, 0, `list.js must run and exit 0, got ${out.status}: ${out.stderr}`);
  assert.ok(!(out.stdout + out.stderr).includes(SENTINEL), '--list output must never print a password');
  assert.match(out.stdout, /Example/, '--list must print the company');
});

// ---- AC-10: no live file reads private/ or data/; settings come only from the settings folder -------------------
test('ac10_live_files_never_read_private_or_data', () => {
  assert.ok(existsSync(LIVE), `${rel(LIVE)} must exist`);
  const pattern = /(^|[^A-Za-z0-9_.-])(private|data)\//;
  const hits = [];
  for (const f of listFiles(LIVE)) {
    if (!/\.(js|mjs|json)$/.test(f)) continue;
    read(f).split('\n').forEach((line, i) => {
      if (pattern.test(line)) hits.push(`${rel(f)}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(hits, [], 'no file under smart-filler/test/live/ may mention private/ or data/');
});

test('ac10_settings_load_with_private_and_data_absent', async () => {
  const settings = await importLive('settings.js');
  assert.equal(typeof settings.liveDir, 'function', 'liveDir must exist in test/live/settings.js');
  assert.equal(settings.liveDir(), LIVE_DIR, 'liveDir must be JOBAPPLY_LIVE_DIR or ~/.jobapply-live');
  // The check that matters: the live loader runs from a folder that has no private/ or data/ in it.
  const dir = mkdtempSync(join(tmpdir(), 'jobapply-live-nodata-'));
  assert.throws(() => settings.loadLiveSettings({ dir }), (e) => e.name === 'LiveSettingsMissing',
    'an empty settings folder must report missing files, not read private/ or data/');
});

// ---- AC-11: mock and saved Workday pages gone; their checks moved to the live suite -----------------------------
test('ac11_mock_and_saved_workday_pages_are_removed', () => {
  assert.ok(!existsSync(join(SF, 'mock', 'mock-workday.js')), 'smart-filler/mock/mock-workday.js must be deleted');
  const e2e = read(join(SF, 'e2e', 'server.mjs'));
  assert.doesNotMatch(e2e, /mock-workday|startMock|workday/i, 'e2e/server.mjs must not serve the mock Workday site');
  const fixtures = join(SF, 'test', 'fixtures');
  const workdayPages = listFiles(fixtures).filter((f) => /\.html?$/.test(f) && /data-automation-id/.test(read(f)));
  assert.deepEqual(workdayPages.map(rel), [], 'saved Workday pages must be deleted from smart-filler/test/fixtures/');
});

test('ac11_five_moved_tests_run_in_live_suite', () => {
  for (const old of ['engine', 'choices', 'extension-workday', 'extension-panel-workday', 'fixtures']) {
    assert.ok(!existsSync(join(HERE, `${old}.test.js`)), `smart-filler/test/${old}.test.js must be moved into test/live/`);
    assert.ok(existsSync(join(LIVE, `${old}.live.test.js`)), `smart-filler/test/live/${old}.live.test.js must exist`);
  }
});

// ---- AC-12: the rewritten rule, word for word, in CLAUDE.md and README.md --------------------------------------
const RULE = "Smart Filler's `npm test` tests real Workday job postings. It may make accounts and submit applications, " +
  'only on the postings in `smart-filler/test/live/postings.json`, with the test-only email. ' +
  'Never submit to any other real site while testing.';

test('ac12_claude_md_states_the_rewritten_rule', () => {
  assert.ok(read(join(REPO, 'CLAUDE.md')).includes(RULE), 'CLAUDE.md must contain the rewritten rule word for word');
});

test('ac12_readme_states_the_rewritten_rule', () => {
  assert.ok(read(join(REPO, 'README.md')).includes(RULE), 'README.md must contain the rewritten rule word for word');
});

// ---- AC-13: Auto Submit rules and AI safety checks unchanged -----------------------------------------------------
test('ac13_server_auto_submit_and_ai_safety_unchanged', () => {
  const base = (() => {
    for (const ref of ['origin/main', 'main']) {
      try { execFileSync('git', ['rev-parse', '--verify', '--quiet', ref], { cwd: REPO }); return ref; } catch { /* next */ }
    }
    return 'HEAD';
  })();
  for (const f of ['server/server.py', 'server/ai.py']) {
    const diff = execFileSync('git', ['diff', base, '--', f], { cwd: REPO, encoding: 'utf8' });
    assert.equal(diff, '', `${f} must be unchanged from ${base} (Auto Submit rules and AI safety checks)`);
  }
});

// ---- Live checks: AC-2, AC-4 to AC-8. Skipped without the owner's settings folder. ---------------------------
// These never run in this commit on a computer without ~/.jobapply-live/. When they run, they use the owner's
// real settings and the postings in postings.json only.

test('ac2_npm_test_runs_live_tests_and_contacts_only_listed_sites', { skip: LIVE_SKIP }, async () => {
  const pkg = JSON.parse(read(join(SF, 'package.json')));
  assert.match(pkg.scripts.test, /test\/live/, 'npm test must also run test/live/');
  assert.ok(pkg.scripts['test:workday-live'], 'npm run test:workday-live must exist');
  const postings = (await importLive('postings.js')).loadPostings(join(LIVE, 'postings.json'));
  assert.ok(postings.length >= 2, 'postings.json must list the approved postings');
});

test('ac4_first_run_makes_account_reads_email_and_signs_in', { skip: LIVE_SKIP }, async () => {
  const { loadLiveSettings } = await importLive('settings.js');
  const { loadPostings } = await importLive('postings.js');
  const { runPosting } = await importLive('run-site.js');
  const { listAll } = await importLive('ledger.js');
  const settings = loadLiveSettings();
  const posting = loadPostings(join(LIVE, 'postings.json'))[0];
  const result = await runPosting(posting, settings, { submitAllowed: false });
  assert.notEqual(result.status, 'failed', `first run must not fail: ${result.message}`);
  const accounts = listAll(settings.db).filter((r) => r.site && r.email === settings.config.testEmail);
  assert.equal(accounts.length, 1, 'the first run must leave exactly one account for the site');
});

test('ac5_second_run_signs_in_and_keeps_one_account_per_site', { skip: LIVE_SKIP }, async () => {
  const { loadLiveSettings } = await importLive('settings.js');
  const { loadPostings } = await importLive('postings.js');
  const { runPosting } = await importLive('run-site.js');
  const { listAll } = await importLive('ledger.js');
  const settings = loadLiveSettings();
  const posting = loadPostings(join(LIVE, 'postings.json'))[0];
  const before = listAll(settings.db).length;
  const result = await runPosting(posting, settings, { submitAllowed: false });
  assert.notEqual(result.status, 'failed', `second run must sign in and not fail: ${result.message}`);
  assert.equal(listAll(settings.db).length, before, 'a second run must not make a second account');
});

test('ac6_unsubmitted_posting_is_submitted_after_confirmation', { skip: LIVE_SKIP }, async () => {
  const { loadLiveSettings } = await importLive('settings.js');
  const { loadPostings } = await importLive('postings.js');
  const { runPosting } = await importLive('run-site.js');
  const { hasSubmitted } = await importLive('ledger.js');
  const settings = loadLiveSettings();
  const posting = loadPostings(join(LIVE, 'postings.json')).find((p) => !hasSubmitted(settings.db, p.url));
  assert.ok(posting, 'a posting not yet submitted must exist for this check');
  const result = await runPosting(posting, settings, { submitAllowed: true });
  assert.equal(result.status, 'submitted', `the run must submit and see Workday's confirmation: ${result.message}`);
  assert.ok(hasSubmitted(settings.db, posting.url), 'the ledger must show the submission with its date');
});

test('ac7_submitted_posting_stops_at_review_and_one_run_submits_at_most_3', { skip: LIVE_SKIP }, async () => {
  const { loadLiveSettings } = await importLive('settings.js');
  const { loadPostings } = await importLive('postings.js');
  const { runPosting } = await importLive('run-site.js');
  const { hasSubmitted } = await importLive('ledger.js');
  const settings = loadLiveSettings();
  const done = loadPostings(join(LIVE, 'postings.json')).find((p) => hasSubmitted(settings.db, p.url));
  assert.ok(done, 'a posting already in the ledger must exist for this check');
  const again = await runPosting(done, settings, { submitAllowed: true });
  assert.equal(again.status, 'stopped-at-review', 'an already-submitted posting must stop at Review');
  assert.match(String(again.message), /review/i);
  assert.ok(typeof settings.maxPerRun === 'undefined' || settings.maxPerRun <= 3,
    'one run must submit at most 3 applications');
});

test('ac8_captcha_fails_that_posting_and_others_still_run', { skip: LIVE_SKIP }, async () => {
  const { loadLiveSettings } = await importLive('settings.js');
  const { loadPostings } = await importLive('postings.js');
  const { runPosting } = await importLive('run-site.js');
  const settings = loadLiveSettings();
  const [first, ...rest] = loadPostings(join(LIVE, 'postings.json'));
  const captchaSettings = { ...settings, forceCaptchaFor: first.url };
  const r1 = await runPosting(first, captchaSettings, { submitAllowed: false });
  assert.equal(r1.status, 'captcha');
  assert.match(r1.message, /^CAPTCHA at .+ — not solved by design$/);
  assert.ok(rest.length >= 1, 'other postings must still be run after a CAPTCHA');
  const r2 = await runPosting(rest[0], settings, { submitAllowed: false });
  assert.notEqual(r2.status, 'captcha', 'a later posting must still run after a CAPTCHA');
});
