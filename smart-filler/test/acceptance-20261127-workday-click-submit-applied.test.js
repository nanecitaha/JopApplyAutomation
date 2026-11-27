// Acceptance tests for work item 20261127-workday-click-submit-applied: on Workday, clicking Submit marks the job
// Applied (work/20261127-workday-click-submit-applied/spec.md, with Flagged concern 5, the owner's change at plan
// approval: "I don't want the code to check for anything hit click and pass". A Submit click on Workday is always
// `submitted`, even when Workday shows error text afterwards; this overrides requirement 1's error case and AC-3).
//
// These are plain function tests on text: no browser, no page, no saved or fake Workday page (owner's rule,
// 2026-11-24, "no mock Workday tests"). The page text below is hand-made, shaped like what Workday shows.
// AC-7 is the owner's own `npm run test:workday-live -- --submit` run; agents never pass --submit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// A namespace import, so a missing `afterSubmit` fails each test on its own instead of the whole file.
import * as engine from '../src/engine.js';

const HERE = dirname(fileURLToPath(import.meta.url)); // smart-filler/test
const SF = join(HERE, '..');
const REPO = join(SF, '..');
const OLD_MESSAGE = 'Clicked Submit, but no confirmation showed.';
const CONFIRMED = 'The site confirmed the application.';

function afterSubmit(state) {
  assert.equal(typeof engine.afterSubmit, 'function', 'smart-filler/src/engine.js must export afterSubmit({ body, errors })');
  return engine.afterSubmit(state);
}

// What a Workday page can look like after the click when no "thank you" text matches (the Alkami case, 2026-11-27).
const NO_CONFIRMATION_BODY = [
  'Alkami Technology', 'Careers Home', 'Sr Staff Software Engineer', 'My Applications',
  'Candidate Home', 'Search for Jobs', 'Settings', 'Sign Out',
].join('\n');

test('test_ac1_click_without_confirmation_is_submitted: no confirmation text and no error still counts as Applied', () => {
  const out = afterSubmit({ body: NO_CONFIRMATION_BODY, errors: '' });
  assert.equal(out.status, 'submitted');
  assert.ok(out.reason.startsWith('Clicked Submit;'), `reason should say Submit was clicked, got: ${out.reason}`);
  assert.notEqual(out.reason, CONFIRMED);
  assert.notEqual(out.reason, OLD_MESSAGE);
});

test('test_ac1_click_with_empty_page_is_submitted: an empty page after the click still counts as Applied', () => {
  const out = afterSubmit({ body: '', errors: '' });
  assert.equal(out.status, 'submitted');
  assert.ok(out.reason.startsWith('Clicked Submit;'), `got: ${out.reason}`);
  const defaults = afterSubmit({});
  assert.equal(defaults.status, 'submitted');
});

test('test_ac2_confirmation_text_is_submitted_confirmed: Workday thank-you text gives "The site confirmed the application."', () => {
  for (const body of [
    'Alkami Technology\nApplication Submitted\nThank you for applying! We will review your application.',
    'Sr Staff Software Engineer\nYour application has been submitted.',
    "Thank you for your application. We've received your application and will be in touch.",
  ]) {
    const out = afterSubmit({ body, errors: '' });
    assert.equal(out.status, 'submitted', body);
    assert.equal(out.reason, CONFIRMED, body);
  }
});

test('test_ac3_error_text_after_click_still_submitted: Workday error text after the click does not change Applied (owner, 2026-11-27)', () => {
  const errors = 'Error: The field Phone Number is required and must have a value.';
  const out = afterSubmit({ body: `Review\n${errors}\nSubmit`, errors });
  assert.equal(out.status, 'submitted');
  assert.ok(!out.reason.startsWith('The site did not take it:'), `got: ${out.reason}`);
});

test('test_ac3_captcha_or_email_code_after_click_still_submitted: nothing is checked after the click', () => {
  for (const body of [
    'Please verify you are human. Complete the CAPTCHA to continue.',
    'Enter the verification code we sent to your email.',
  ]) {
    const out = afterSubmit({ body, errors: 'Something went wrong. Please try again.' });
    assert.equal(out.status, 'submitted', body);
  }
});

function filesUnder(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p));
    else out.push(p);
  }
  return out;
}

test('test_ac4_old_message_gone: "Clicked Submit, but no confirmation showed." is not in smart-filler/src or filler/workday/engine', () => {
  const found = [join(SF, 'src'), join(REPO, 'filler', 'workday', 'engine')]
    .flatMap(filesUnder)
    .filter((f) => readFileSync(f, 'utf8').includes(OLD_MESSAGE));
  assert.ok(!found.length, `old message still in: ${found.map((f) => f.slice(REPO.length + 1)).join(", ")}`);
});

test('test_ac5_extension_copy_identical_and_has_afterSubmit: the extension engine is the same file, with afterSubmit', () => {
  const src = readFileSync(join(SF, 'src', 'engine.js'), 'utf8');
  const copy = readFileSync(join(REPO, 'filler', 'workday', 'engine', 'engine.js'), 'utf8');
  assert.match(src, /export function afterSubmit\b/, 'smart-filler/src/engine.js has no afterSubmit');
  assert.equal(copy, src, 'filler/workday/engine/engine.js differs: run node filler/workday/sync-engine.mjs');
});

test('test_ac6_readme_says_workday_click_counts_as_applied: status table, Auto Submit rules and Workday paragraph', () => {
  const readme = readFileSync(join(REPO, 'README.md'), 'utf8');
  const lines = readme.split('\n');
  const says = (text) => /Workday[^\n]*Submit click counts as Applied/i.test(text);

  const appliedRow = lines.find((l) => l.startsWith('| `Applied` |'));
  assert.ok(appliedRow, 'README status table has no `Applied` row');
  assert.ok(says(appliedRow), `status table Applied row: ${appliedRow}`);
  assert.match(appliedRow, /confirmation/i, 'other sites still need a confirmation');

  const start = lines.findIndex((l) => l.startsWith('## Rules for Auto Submit'));
  assert.ok(start >= 0, 'README has no "Rules for Auto Submit" section');
  const end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  const rules = lines.slice(start, end < 0 ? undefined : end);
  const appliedRule = rules.find((l) => l.includes('`Applied` means'));
  assert.ok(appliedRule, 'Auto Submit rules have no "`Applied` means" line');
  assert.ok(says(appliedRule), `Auto Submit rule: ${appliedRule}`);
  assert.match(appliedRule, /confirmation was seen/i, 'other sites keep "a confirmation was seen"');

  const workdayPara = lines.find((l) => l.startsWith('**From the extension:**') && l.includes('Workday'));
  assert.ok(workdayPara, 'README has no Workday paragraph starting "**From the extension:**"');
  assert.ok(says(workdayPara), 'Workday paragraph must say a Submit click counts as Applied');
  assert.ok(!/records Applied when Workday confirms it/i.test(workdayPara), 'Workday paragraph still says Applied waits for Workday to confirm');
});
