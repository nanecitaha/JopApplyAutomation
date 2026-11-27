// Live acceptance tests for work item 20261123-workday-real-url-tests (work/20261123-workday-real-url-tests/spec.md,
// Amendments 2 and 3, which win over the earlier sections).
//
// `npm run test:workday-live` (test/live/run.js) fills each posting in postings.json in a real Chrome window with the
// owner's real account, answers and resume, through the running Job Apply server and its real AI, and stops on Review.
// It writes what happened to a run record, then runs these tests with WORKDAY_LIVE_RUN set to that record's path.
// These tests only read that record and the files it names (each filler's log, report and audit timeline). They never
// open a site, never start a browser and never submit anything. Without WORKDAY_LIVE_RUN every test fails at once.
// A check that a run can't show (no CAPTCHA appeared, every site already had an account, a run without --submit) is
// skipped with the reason, so the verifier marks that criterion UNVERIFIED rather than PASS.
// Nothing here prints a password, an email or an answer: a failure names only the company, the site and the check.
// The saved passwords, the job-site email and the answers are read only through Job Apply's own loaders, and only to
// make sure they are not in the run's record or logs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadPostings } from './postings.js';

const HERE = dirname(fileURLToPath(import.meta.url)); // smart-filler/test/live
const SF = join(HERE, '..', '..');                     // smart-filler
const REPO = join(SF, '..');                           // the project folder
const POSTINGS = loadPostings(join(HERE, 'postings.json'));
const importFile = (p) => import(pathToFileURL(p).href);

// The engine's own Submit button words (smart-filler/src/engine.js, SUBMIT) and the line it logs right before the
// only Submit click it ever makes.
const SUBMIT_LABEL = /^(submit( application)?|send application)$/i;
const SUBMITTING = /Submitting(…|\.\.\.)/;
// What the filler and the account creator log (smart-filler/src/cli.js, accounts/src/signup.js).
const MADE_ACCOUNT = /No account on \S+ yet: creating one/;
const PERSON_VERIFIES = /Open the verification link|Type the code \S+ emailed to|Nobody verified the account|Nobody typed the code|No verification email arrived in time/;
const EMAIL_SENT = /Waiting for the verification email|wants the account verified/;
const EMAIL_READ = /Confirmed with the (link|code)|Opening the link in/;

function liveRun() {
  const file = process.env.WORKDAY_LIVE_RUN;
  if (!file) {
    throw new Error('WORKDAY_LIVE_RUN is not set, so there is no live run to check: run npm run test:workday-live in smart-filler/. '
      + 'These tests only read that run\'s record; they never open a site or start a browser.');
  }
  if (!existsSync(file)) throw new Error(`The run record named by WORKDAY_LIVE_RUN is missing (${file}): run npm run test:workday-live again.`);
  const run = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(Array.isArray(run.postings), 'the run record has no list of postings');
  return { ...run, file };
}

// Job Apply's own settings, through its own loader. The live command points JOB_APPLY_CONFIG at them for these tests;
// without it the loader would fall back to this folder's defaults, so these tests stop instead.
async function jobApplyConfig() {
  if (!process.env.JOB_APPLY_CONFIG) {
    throw new Error('JOB_APPLY_CONFIG is not set: run these tests through npm run test:workday-live, which points it at Job Apply\'s own settings.');
  }
  const { loadConfig } = await importFile(join(REPO, 'accounts', 'src', 'config.js'));
  return loadConfig();
}

const statusOf = (account) => (account && typeof account === 'object' ? account.status ?? null : account || null);
const hostOf = (url) => new URL(url).hostname.toLowerCase();
const label = (p) => `${p.company} (${p.site || hostOf(p.url)})`;
const readText = (path) => (typeof path === 'string' && existsSync(path) ? readFileSync(path, 'utf8') : null);
function reportOf(p) {
  if (p.report && typeof p.report === 'object') return p.report;
  const text = readText(p.report);
  return text === null ? null : JSON.parse(text);
}
const auditPathOf = (p) => (typeof p.audit === 'string' ? p.audit : reportOf(p)?.auditPath ?? null);
function auditOf(p) {
  const text = readText(auditPathOf(p));
  if (text === null) return null;
  return text.split('\n').filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
}
function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => strings(v, out));
  return out;
}
function keys(value, out = []) {
  if (Array.isArray(value)) value.forEach((v) => keys(v, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { out.push(k); keys(v, out); }
  return out;
}
// A click on Submit in the audit timeline. Sign-in and sign-up buttons (signin.*, account.*) are not the application's.
const isSubmitClick = (event) => !/^(signin|account)\./.test(event.type || '') && /click|navigation/i.test(event.type || '')
  && strings(event).some((s) => SUBMIT_LABEL.test(s.trim()));

// ---- AC-2 (live half): only the listed postings, each on its own site -------------------------------------------------

test('test_ac2_live_run_opened_only_the_listed_postings_on_their_own_sites', () => {
  const run = liveRun();
  const listed = new Set(POSTINGS.map((p) => p.url));
  let pages = 0;
  for (const p of run.postings) {
    assert.ok(listed.has(p.url), `the run opened a posting that is not in postings.json: ${p.url}`);
    assert.equal(String(p.site).toLowerCase(), hostOf(p.url), `${p.company}: the record's site is not the posting's own host`);
    const report = reportOf(p);
    if (!report) continue;
    if (report.url) assert.equal(hostOf(report.url), hostOf(p.url), `${label(p)}: the run ended on another site`);
    (report.pages || []).forEach((page, i) => {
      const at = page.url ?? page.pageUrl ?? page.href;
      assert.ok(at, `${label(p)}: page ${i + 1} (${page.step}) in the report has no address, so the sites it opened can't be checked`);
      assert.equal(hostOf(at), hostOf(p.url), `${label(p)}: page ${i + 1} (${page.step}) was not on the posting's own site`);
      pages++;
    });
  }
  assert.ok(pages > 0, 'no posting in this run recorded a page with its address, so the sites it opened could not be checked');
});

// ---- AC-4: a site with no saved account gets one made with the job-site email, verified from the mailbox ---------------

test('test_ac4_a_site_with_no_saved_account_gets_one_made_and_verified_from_the_mailbox', (t) => {
  const run = liveRun();
  const fresh = run.postings.filter((p) => !statusOf(p.accountBefore));
  if (!fresh.length) {
    t.skip('every posting\'s site already had a saved account before this run, so none was made: AC-4 needs a run where a site has none');
    return;
  }
  for (const p of fresh) {
    assert.equal(p.accountsForSite, 1, `${label(p)}: after the run Job Apply must hold exactly one account for this site`);
    assert.equal(statusOf(p.accountAfter), 'verified', `${label(p)}: the new account must end verified and signed in to`);
    const log = readText(p.log);
    assert.ok(log !== null, `${label(p)}: the run record names no readable filler log`);
    assert.match(log, MADE_ACCOUNT, `${label(p)}: the filler log does not show the account being made in this run`);
    assert.doesNotMatch(log, PERSON_VERIFIES, `${label(p)}: the run waited for a person to verify the account instead of reading the email itself`);
    if (EMAIL_SENT.test(log)) assert.match(log, EMAIL_READ, `${label(p)}: Workday sent a verification email, and the log does not show it read from the mailbox`);
  }
});

// ---- AC-5: a site with a saved account is signed in to with it, and still has one account ---------------------------

test('test_ac5_a_saved_account_is_signed_in_with_and_the_site_keeps_one_account', (t) => {
  const run = liveRun();
  const saved = run.postings.filter((p) => statusOf(p.accountBefore));
  if (!saved.length) {
    t.skip('no posting\'s site had a saved account before this run (a first run): AC-5 is checked on the next run');
    return;
  }
  for (const p of saved) {
    assert.equal(p.accountsForSite, 1, `${label(p)}: the site must still have exactly one saved account`);
    assert.equal(statusOf(p.accountAfter), 'verified', `${label(p)}: signing in with the saved account did not work`);
    const log = readText(p.log);
    assert.ok(log !== null, `${label(p)}: the run record names no readable filler log`);
    assert.doesNotMatch(log, MADE_ACCOUNT, `${label(p)}: the run tried to make a second account for a site that already had one`);
  }
});

// ---- AC-6: without --submit, every posting stops at Review, Submit is never clicked, the window stays open -------------

test('test_ac6_without_submit_every_posting_stops_at_review_never_clicks_submit_and_stays_open', (t) => {
  const run = liveRun();
  if (run.submitMode) {
    t.skip('the owner started this run with --submit; AC-6 is about runs without it');
    return;
  }
  const byUrl = new Map(run.postings.map((p) => [p.url, p]));
  for (const posting of POSTINGS) {
    const p = byUrl.get(posting.url);
    assert.ok(p, `${posting.company}: the run has no record for this posting`);
    assert.equal(p.status, 'ready', `${label(p)}: it must be filled to Review with nothing blocking it, but its status is "${p.status}" (the run record has its message)`);
    assert.notEqual(p.submitted, true, `${label(p)}: the record says it was submitted in a run without --submit`);
    const audit = auditOf(p);
    assert.ok(audit, `${label(p)}: no audit timeline (the run's own record of every click) was found`);
    assert.equal(audit.filter(isSubmitClick).length, 0, `${label(p)}: the audit timeline shows Submit being clicked`);
    assert.ok(!audit.some((event) => SUBMITTING.test(JSON.stringify(event))), `${label(p)}: the audit timeline shows "Submitting…"`);
    const finished = audit.filter((event) => event.type === 'run.finished').at(-1);
    assert.notEqual(finished?.summary?.status, 'submitted', `${label(p)}: the audit timeline ends with the application submitted`);
    const log = readText(p.log);
    assert.ok(log !== null, `${label(p)}: the run record names no readable filler log`);
    assert.doesNotMatch(log, SUBMITTING, `${label(p)}: the filler log shows "Submitting…", so Submit was clicked`);
    // What the run recorded when it finished (run.js: windowOpen is true when the filler was still running with its
    // window open), so this holds however long after the run the tests are read (owner, 2026-11-26).
    assert.equal(p.windowOpen, true, `${label(p)}: the run recorded that its filler had stopped, so its window was not left open on Review`);
  }
});

// ---- AC-7 (live half): only in the owner's own --submit runs. Agents never pass --submit. ---------------------------

test('test_ac7_with_submit_only_typed_postings_are_sent_once_and_at_most_3', async (t) => {
  const run = liveRun();
  if (!run.submitMode) {
    t.skip('this run was not started with --submit (agents never pass it): AC-7\'s live half is checked only on the owner\'s own --submit run');
    return;
  }
  const sent = run.postings.filter((p) => p.submitted === true || p.status === 'submitted');
  assert.ok(sent.length <= 3, `this run submitted ${sent.length} applications; one run submits at most 3`);
  for (const p of sent) assert.equal(p.typedSubmit, true, `${label(p)}: it was submitted without "submit" being typed at its prompt`);
  for (const p of run.postings.filter((q) => q.typedSubmit !== true)) {
    assert.ok(p.submitted !== true && p.status !== 'submitted', `${label(p)}: "submit" was not typed, so it must not be submitted`);
  }
  const config = await jobApplyConfig();
  const ledger = await importFile(join(HERE, 'ledger.js'));
  const db = ledger.openLedger(ledger.ledgerPath(config));
  try {
    const rows = new Map(ledger.listSubmissions(db).map((row) => [row.url, row]));
    for (const p of sent) {
      const row = rows.get(p.url);
      assert.ok(row, `${label(p)}: it was submitted in this run, and the ledger has no record of it`);
      assert.ok(new Date(row.submitted_at) >= new Date(run.startedAt), `${label(p)}: it was already in the ledger before this run, and was submitted again`);
    }
  } finally {
    db.close();
  }
});

// ---- AC-8 (live half): only when a site showed a CAPTCHA in this run ---------------------------------------------------

test('test_ac8_a_captcha_fails_only_that_posting_with_the_not_solved_message', (t) => {
  const run = liveRun();
  const hit = run.postings.filter((p) => p.status === 'captcha');
  if (!hit.length) {
    t.skip('no site showed a CAPTCHA in this run, so AC-8 could not be checked live');
    return;
  }
  for (const p of hit) {
    assert.ok(p.message === `CAPTCHA at ${p.site} — not solved by design`, `${label(p)}: its message must be exactly "CAPTCHA at ${p.site} — not solved by design"`);
  }
  const order = POSTINGS.map((p) => p.url);
  const byUrl = new Map(run.postings.map((p) => [p.url, p]));
  const first = Math.min(...hit.map((p) => order.indexOf(p.url)));
  for (const posting of POSTINGS.slice(first + 1)) {
    const p = byUrl.get(posting.url);
    assert.ok(p, `${posting.company}: the run stopped after a CAPTCHA instead of going on to this posting`);
    assert.ok(readText(p.log) !== null, `${label(p)}: this posting was not filled after the CAPTCHA at an earlier one`);
  }
});

// ---- AC-9 (live half): no saved password in the run record or any log of the run ------------------------------------

test('test_ac9_no_saved_password_appears_in_the_run_record_or_its_logs', async (t) => {
  const run = liveRun();
  const config = await jobApplyConfig();
  const { openDb, findAccount } = await importFile(join(REPO, 'accounts', 'src', 'store.js'));
  let passwords = [];
  const db = await openDb(config.dbPath);
  try {
    passwords = run.postings.map((p) => (config.email ? findAccount(db, p.site, config.email)?.password : null))
      .filter((pw) => typeof pw === 'string' && pw.length >= 6);
  } finally {
    db.close();
  }
  if (!passwords.length) {
    t.skip('no saved password for the listed sites, so there was none to look for');
    return;
  }
  const files = [...new Set([run.file, ...run.postings.flatMap((p) => [p.log, typeof p.report === 'string' ? p.report : null, auditPathOf(p)])])]
    .filter(Boolean);
  for (const f of files) {
    const text = readText(f);
    if (text !== null) assert.ok(!passwords.some((pw) => text.includes(pw)), `a saved job-site password appears in ${f}`);
  }
});

// ---- AC-10 (live half): the run record shows no email, password or answer --------------------------------------------

test('test_ac10_the_run_record_shows_no_email_password_or_answer', async () => {
  const run = liveRun();
  const text = readFileSync(run.file, 'utf8');
  const config = await jobApplyConfig();
  const { openDb } = await importFile(join(REPO, 'accounts', 'src', 'store.js'));
  const { loadBank } = await importFile(join(SF, 'src', 'answers.js'));
  if (config.email) assert.ok(!text.toLowerCase().includes(config.email.toLowerCase()), 'the run record shows the job-site email');
  assert.deepEqual(keys(run).filter((k) => /password|secret|token/i.test(k)), [], 'the run record has a password, secret or token field');
  let answers = [];
  const db = await openDb(config.dbPath);
  try {
    answers = Object.values(loadBank(db)).map((entry) => String(entry?.answer ?? '').trim()).filter((a) => a.length >= 20);
  } finally {
    db.close();
  }
  assert.ok(!answers.some((a) => text.includes(a)), 'the run record shows an answer from the answer bank');
});
