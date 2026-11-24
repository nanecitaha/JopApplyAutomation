// Acceptance tests for 20261123-yes-option-adds-claim: the extension's filler (filler/content.js, used on Greenhouse,
// Lever, Ashby and every non-Workday site) must not answer a saved "Yes" with a "Yes, ..." option that adds something
// the person never saved, such as needing sponsorship, a visa type, or "current" rather than "former".
//
// The end-to-end tests run the extension's own fill code (filler/lib/match.js and filler/content.js, unchanged) in
// headless Chrome on a local page made with page.setContent: no site and no server is reached, nothing is sent.
// Only the chrome.* extension API is stood in for, because a plain page has none: storage hands the content script the
// test bank, and sendMessage (the AI and the server) answers with nothing.
//
// Real input: the option lists in test/fixtures/greenhouse-yes-options.json, copied word for word from the public
// Greenhouse job board API (read only) for Datadog, GitLab, Coinbase, Airbnb, Dropbox, Databricks and Brex on 2026-11-23.
// The bank is the seed bank with made-up answers, never the owner's.
//
// Run: .claude/scripts/run-one-test.sh smart-filler/test/acceptance-20261123-yes-option-adds-claim.test.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { M } from '../src/answers.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const file = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const MATCH = file('../../filler/lib/match.js');
const CONTENT = file('../../filler/content.js');
const REAL = JSON.parse(file('./fixtures/greenhouse-yes-options.json')).questions;
const real = (id) => REAL.find((q) => q.id === id);

let browser;
before(async () => { browser = await chromium.launch({ headless: true, channel: 'chrome' }); });
after(async () => { await browser?.close(); });

// Fills one question with the content script's own "fill" and says which option ended up chosen (as in intent.md).
async function pick(bank, kind, question, options) {
  const page = await browser.newPage();
  // Stand-in for the chrome.* extension API, which a plain page doesn't have. The bank is read from storage; any
  // message to the background page (the AI, the server) gets an empty reply.
  const stub = `Object.defineProperty(window, 'chrome', { configurable: true, value: { runtime: {
    onMessage: { addListener: (fn) => { window.__jaf = fn; } }, sendMessage: async () => ({}) },
    storage: { local: { get: async () => ({ bank: { entries: ${JSON.stringify(bank)} } }) } } } });`;
  const body = kind === 'select'
    ? `<label for="q">${question} *</label><select id="q" required><option value="">Select...</option>${options.map((o, i) => `<option value="v${i}">${o}</option>`).join('')}</select>`
    : `<fieldset><legend>${question} *</legend>${options.map((o, i) => `<label><input type="radio" name="q" value="v${i}" required> ${o}</label>`).join('')}</fieldset>`;
  await page.setContent(`<!doctype html><html><body><form>${body}</form></body></html>`);
  for (const content of [stub, MATCH, CONTENT]) await page.addScriptTag({ content });
  const res = await page.evaluate(() => new Promise((done) => window.__jaf({ type: 'fill', threshold: 0.6, target: 'content' }, {}, done)));
  const chosen = await page.evaluate((k) => (k === 'select' ? document.querySelector('#q').selectedOptions[0]?.textContent
    : document.querySelector('input[name=q]:checked')?.parentElement.textContent.trim()) || null, kind);
  await page.close();
  return { status: res.items[0]?.status, chosen };
}
const bankWith = (workAuth, sponsorship) => {
  const bank = M.seedBank().entries;
  bank.work_auth.answer = workAuth;
  bank.sponsorship.answer = sponsorship;
  return bank;
};
// The two statuses that mean "the bank answered this one" (the panel counts them as filled).
const ANSWERED = ['filled', 'fuzzy'];
// "Select..." is the dropdown's empty first entry: nothing was chosen.
const nothingChosen = (r) => r.chosen === null || r.chosen === 'Select...';

// ---- AC-1: the failing test in intent.md passes ----
// The intent's steps: work authorization "Yes", sponsorship "No", and a question whose first option says sponsorship
// is needed. Today that option is chosen and marked filled, a false legal claim an Auto batch would submit.
const Q = 'Are you legally authorized to work in the US?';
const OPTS = ['Yes, but I will require sponsorship now or in the future', 'Yes, and I will not require sponsorship', 'No'];
for (const kind of ['select', 'radio']) {
  test(`test_ac1_${kind}_saved_yes_and_no_sponsorship_never_picks_the_option_that_says_sponsorship_is_needed`, async () => {
    const r = await pick(bankWith('Yes', 'No'), kind, Q, OPTS);
    console.log(JSON.stringify({ kind, chosen: r.chosen, status: r.status }));
    assert.notEqual(r.chosen, OPTS[0]);
  });
  // What should happen (intent): neither "Yes, ..." is the saved answer, so none is picked and the field is left for
  // the AI or the person, not marked as answered.
  test(`test_ac1_${kind}_the_field_is_left_unchosen_for_the_ai_or_the_person`, async () => {
    const r = await pick(bankWith('Yes', 'No'), kind, Q, OPTS);
    console.log(JSON.stringify({ kind, chosen: r.chosen, status: r.status }));
    assert.ok(nothingChosen(r), `nothing should be chosen, but "${r.chosen}" was`);
    assert.ok(!ANSWERED.includes(r.status), `the field should be left for the AI or the person, but its status is "${r.status}"`);
  });
}

// Datadog's real Greenhouse question and options (boards-api.greenhouse.io, read 2026-11-23).
const DD_Q = 'Are you legally authorised to work full-time in the country where this job is based?';
const DD = ['Yes, no restriction.', 'Yes, but I will need sponsorship in the future.', 'No, I need sponsorship now.'];
test('test_ac1_datadog_real_options_saved_yes_and_yes_sponsorship_never_picks_yes_no_restriction', async () => {
  assert.deepEqual(real('datadog-work-authorization').options, DD, 'the saved Datadog options are the ones in intent.md');
  const r = await pick(bankWith('Yes', 'Yes'), 'select', DD_Q, DD);
  console.log(JSON.stringify({ kind: 'select', chosen: r.chosen, status: r.status }));
  assert.notEqual(r.chosen, DD[0]);
});
test('test_ac1_datadog_real_options_the_field_is_left_unchosen_for_the_ai_or_the_person', async () => {
  const r = await pick(bankWith('Yes', 'Yes'), 'select', DD_Q, DD);
  console.log(JSON.stringify({ kind: 'select', chosen: r.chosen, status: r.status }));
  assert.ok(nothingChosen(r), `nothing should be chosen, but "${r.chosen}" was`);
  assert.ok(!ANSWERED.includes(r.status), `the field should be left for the AI or the person, but its status is "${r.status}"`);
});

// ---- AC-2: the quick check in intent.md prints "undefined" ----
test('test_ac2_the_quick_check_prints_undefined_instead_of_the_sponsorship_option', () => {
  // The intent's command, word for word, run from the repo root.
  const script = `globalThis.window=globalThis; require('./filler/lib/match.js'); const M=JAFMatch;
const o=['Yes, but I will require sponsorship now or in the future','Yes, and I will not require sponsorship','No'];
console.log(o[M.bestOption(o,'Yes',[])]);`;
  const run = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(run.status, 0, `the quick check should run: ${run.stderr}`);
  assert.equal(run.stdout.trim(), 'undefined');
});

// ---- AC-3: a plain "Yes" is still picked ----
test('test_ac3_saved_yes_still_picks_a_plain_yes_option', () => {
  for (const [opts, want] of [[['Yes', 'No'], 'Yes'], [['Yes, I agree', 'No'], 'Yes, I agree'], [['Y', 'N'], 'Y'],
    // Requirement 1: a known equal form, and a bare "Yes" listed beside "Yes, ..." options.
    [['Yes.', 'No.'], 'Yes.'], [['Yes', 'Yes, but I will need sponsorship', 'No'], 'Yes']]) {
    assert.equal(opts[M.bestOption(opts, 'Yes', [])], want, `"Yes" from ${JSON.stringify(opts)}`);
  }
});
// The same through the extension's fill code: an ordinary Yes/No question keeps filling and is marked filled.
for (const kind of ['select', 'radio']) {
  test(`test_ac3_${kind}_an_ordinary_yes_no_question_is_still_filled_with_yes`, async () => {
    const r = await pick(bankWith('Yes', 'No'), kind, Q, ['Yes', 'No']);
    console.log(JSON.stringify({ kind, chosen: r.chosen, status: r.status }));
    assert.equal(r.chosen, 'Yes');
    assert.equal(r.status, 'filled');
  });
}

// ---- AC-4: real lists with two or more "Yes, ..." options ----
// What a saved "No" picks in each real list: its one "No..." option.
const NO_PICK = {
  'datadog-work-authorization': 'No, I need sponsorship now.',
  'gitlab-visa-sponsorship': 'No',
  'coinbase-government-official': 'No, I am not a current or former Government Official',
  'airbnb-sponsorship': 'No, I do not and will not require immigration sponsorship to legally work in the country where the job is located.',
  'airbnb-based-in-japan': 'No, I am based outside of Japan',
  'dropbox-former-worker': 'No, I have not previously worked for Dropbox',
  'databricks-former-worker': 'No',
  'brex-live-here-or-relocate': 'No',
  'brex-in-office': 'No, I’m not located nearby',
};
for (const q of REAL) {
  test(`test_ac4_saved_yes_picks_nothing_from_${q.id.replace(/-/g, '_')}`, () => {
    const i = M.bestOption(q.options, 'Yes', []);
    assert.equal(i, -1, `"${q.question}" (${q.company}): a saved "Yes" chose "${q.options[i]}"`);
  });
}
test('test_ac4_saved_no_still_picks_the_one_no_option_in_each_real_list', () => {
  for (const q of REAL) {
    assert.equal(q.options[M.bestOption(q.options, 'No', [])], NO_PICK[q.id], `"${q.question}" (${q.company})`);
  }
});
// GitLab's real question through the extension's fill code: a saved sponsorship "Yes" is not turned into "Yes,
// Netherlands Highly Skilled Migrant Visa" (a visa nobody saved); a saved "No" still fills "No".
test('test_ac4_gitlab_real_question_saved_sponsorship_yes_is_left_for_the_ai_or_the_person', async () => {
  const g = real('gitlab-visa-sponsorship');
  const r = await pick(bankWith('Yes', 'Yes'), 'select', g.question, g.options);
  console.log(JSON.stringify({ kind: 'select', chosen: r.chosen, status: r.status }));
  assert.ok(nothingChosen(r), `nothing should be chosen, but "${r.chosen}" was`);
  assert.ok(!ANSWERED.includes(r.status), `the field should be left for the AI or the person, but its status is "${r.status}"`);
});
test('test_ac4_gitlab_real_question_saved_sponsorship_no_still_fills_no', async () => {
  const g = real('gitlab-visa-sponsorship');
  const r = await pick(bankWith('Yes', 'No'), 'select', g.question, g.options);
  console.log(JSON.stringify({ kind: 'select', chosen: r.chosen, status: r.status }));
  assert.equal(r.chosen, 'No');
  assert.ok(ANSWERED.includes(r.status), `status is "${r.status}"`);
});

// ---- AC-5: the matching checks pass, with the new ones counted ----
// The 79 checks on main before this item, plus the new ones (20 for the ten "Yes, ..." lists, 6 plain picks).
const CHECKS_BEFORE = 79;
const NEW_CHECKS = 26;
test('test_ac5_match_tests_pass_and_count_the_new_checks', () => {
  const run = spawnSync(process.execPath, ['filler/test-harness/match-tests.js'], { cwd: ROOT, encoding: 'utf8' });
  const out = `${run.stdout}${run.stderr}`;
  assert.equal(run.status, 0, `match-tests.js failed:\n${out}`);
  const n = Number((out.match(/^All (\d+) checks passed\.$/m) || [])[1]);
  assert.ok(n >= CHECKS_BEFORE + NEW_CHECKS, `expected at least ${CHECKS_BEFORE + NEW_CHECKS} checks, got: ${out.trim()}`);
});
