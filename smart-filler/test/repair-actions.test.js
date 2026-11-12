// Step 4: the AI proposes fill, select or check for one field the reader found; the filler checks it (vetRepair)
// against the field as it is now, its current options, and the saved answer, then acts and verifies. Unit tests for
// every rule, then small pages: a valid select repair, an option that vanished after a redraw (nothing is touched),
// and a protected question where the AI's pick isn't the saved answer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { M } from '../src/answers.js';
import { fillApplication } from '../src/engine.js';
import { isOptOut, isProtected, preserves, sameAnswer, savedOption, vetRepair } from '../src/recovery.js';

const text = { id: '7', kind: 'text', question: 'What are your salary expectations?', value: '101000120000' };
const office = { id: '8', kind: 'select', question: 'Preferred office', options: ['Austin', 'Boston'], value: '' };
// The AI names the field it was asked about; vetRepair is called with that field's id. (A missing or different target
// is its own test.)
const vet = (action, field, opts = {}) => vetRepair({ target: field?.id, ...action }, field, { target: field?.id, ...opts });
const phone = { id: '5', kind: 'text', type: 'tel', question: 'Phone Number', value: '' };

test('fill: formatting, the same digits, or a number inside the saved range are allowed', () => {
  assert.equal(vet({ action: 'fill', value: '110000' }, text, { original: '$101,000-$120,000' }).ok, true);
  assert.equal(vet({ action: 'fill', value: '5555550123' }, phone, { original: '+1 (555) 555-0123' }).ok, true);
  assert.equal(vet({ action: 'fill', value: 'TESTY' }, text, { original: 'Testy' }).ok, true);
  assert.equal(preserves('100k-120k', '115000', text), true);
});

test('AI repair can normalize a LinkedIn URL for the same profile only', () => {
  const field = { kind: 'text', question: 'LinkedIn' };
  const original = 'https://linkedin.com/in/example-profile';
  const repair = (value) => vetRepair({ action: 'fill', target: 'profile', value }, field, { target: 'profile', original });
  assert.equal(repair('https://www.linkedin.com/in/example-profile').ok, true);
  assert.equal(repair('https://www.linkedin.com/in/example-profile/').ok, true);
  assert.equal(repair('https://www.linkedin.com/in/another-profile').ok, false);
  assert.equal(repair('https://www.linkedin.com.example.org/in/example-profile').ok, false);
  assert.equal(repair('https://linkedin.com/in/example-profile?redirect=elsewhere').ok, false);
  assert.equal(repair('http://linkedin.com/in/example-profile').ok, false);
});

test('fill: a value that changes the saved answer is refused', () => {
  assert.match(vet({ action: 'fill', value: '95000' }, text, { original: '$101,000-$120,000' }).reason, /changes your saved answer/);
  assert.equal(vet({ action: 'fill', value: '123' }, text, { original: '1234' }).ok, false, 'a dropped digit');
  assert.equal(vet({ action: 'fill', value: '110000' }, text, { original: '' }).ok, false, 'no saved answer to adapt');
  assert.equal(preserves('100k-120k', '50', text), false, 'a number outside the range');
});

test('the action must fit the field, name the field asked about, and be one of fill, select, check', () => {
  assert.match(vet({ action: 'select', value: 'Boston' }, text, { original: 'x' }).reason, /doesn't fit a text field/);
  assert.match(vet({ action: 'fill', value: 'Boston' }, office, { original: 'Boston' }).reason, /doesn't fit a select field/);
  assert.match(vetRepair({ action: 'select', target: '99', value: 'Boston' }, office, { target: '8', original: 'Boston' }).reason, /different field/);
  assert.match(vetRepair({ action: 'select', value: 'Boston' }, office, { target: '8', original: 'Boston' }).reason, /names no field/);
  assert.match(vetRepair({ action: 'set', value: 'Boston' }, office, { target: '8', original: 'Boston' }).reason, /names no field/, 'set too, on an application');
  assert.match(vet({ action: 'click', value: 'Boston' }, office, { original: 'Boston' }).reason, /not fill, select or check/);
  assert.match(vet({ action: 'stop', value: '', reason: 'cannot' }, office).reason, /AI found no truthful fix/);
  assert.match(vet({ action: 'fill', value: 'x' }, { id: '1', kind: 'file', question: 'Resume' }).reason, /never repaired/);
  assert.match(vet({ action: 'fill', value: 'x' }, null, { target: '1' }).reason, /no longer on the page/);
  // The old reply ("set") means the field's own action.
  assert.deepEqual(vet({ action: 'set', value: 'Boston' }, office, { original: 'Boston' }), { ok: true, action: 'select', value: 'Boston' });
});

test('select and check: only options the page offers now', () => {
  assert.match(vet({ action: 'select', value: 'Chicago' }, office, { original: 'Chicago' }).reason, /not offered on the page now/);
  const where = { id: '9', kind: 'checkgroup', question: 'Locations you would work in', options: ['Austin', 'Boston'] };
  assert.deepEqual(vet({ action: 'check', value: 'Austin; Boston' }, where, { original: 'Austin, Boston' }), { ok: true, action: 'check', value: 'Austin; Boston' });
  assert.match(vet({ action: 'check', value: 'Austin; Denver' }, where, { original: 'Austin' }).reason, /a proposed option is not offered/);
});

test('protected questions: only the option the saved answer maps to, exactly or as an approved decline', () => {
  const eth = { id: '3', kind: 'select', question: 'Ethnicity', options: ['Asian', 'White', 'I do not wish to answer. (United States of America)'] };
  assert.equal(isProtected(eth), true);
  const label = savedOption(eth.options, 'Decline to self-identify', eth);
  assert.equal(label, 'I do not wish to answer. (United States of America)');
  assert.equal(vet({ action: 'select', value: label }, eth, { guard: { label } }).ok, true);
  assert.match(vet({ action: 'select', value: 'White' }, eth, { guard: { label } }).reason, /only your saved answer/);
  // No saved answer, or one that fits two options: stop for review, whatever the AI picks.
  assert.equal(vet({ action: 'select', value: 'Asian' }, eth, { guard: { reason: 'no saved answer for this question; review it' } }).ok, false);
  assert.equal(savedOption(['I prefer not to answer', 'Decline to self-identify', 'Yes'], 'Decline'), null, 'two declines: ambiguous');
  assert.equal(savedOption(['Yes', 'No'], 'Yes, I am authorized'), null, 'not the same words');
  // A consent box: only the saved Yes ticks it.
  const terms = { id: '4', kind: 'checkbox', question: 'I agree to the terms and conditions' };
  assert.equal(isProtected(terms), true);
  assert.equal(vet({ action: 'check', value: 'Yes' }, terms, { guard: { label: 'Yes' } }).ok, true);
  assert.equal(vet({ action: 'check', value: 'Yes' }, terms, { guard: { reason: 'no saved yes or no for this box; review it' } }).ok, false);
  // Disability boxes say so in their options, not the question.
  assert.equal(isProtected({ question: 'Please check one of the boxes below:', options: ['Yes, I have a disability, or have had one in the past'] }), true);
});

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

function bank(extra = {}) {
  const b = M.seedBank().entries;
  for (const [q, answer] of Object.entries(extra)) b[`t_${q}`] = { id: `t_${q}`, q, aliases: [M.normalize(q)], notAliases: [], answer, hints: [], verify: false, options: [], uses: 1 };
  return b;
}
// One form page with a Next to a Review page. The page counts change events on its select (any touch would fire one).
async function run(fields, opts) {
  const page = await browser.newPage();
  try {
    await page.route('http://test.local/**', (r) => r.fulfill({ contentType: 'text/html', body: r.request().url().endsWith('/review')
      ? '<!doctype html><div data-automation-id=progressBarActiveStep><label>step 2 of 2</label><label>Review</label></div><form onsubmit="return false"><button type=button onclick="sessionStorage.submitted=1">Submit</button></form>'
      : `<!doctype html><meta charset=utf-8><div data-automation-id=progressBarActiveStep><label>step 1 of 2</label><label>Apply</label></div><form onsubmit="return false">${fields}
        <button type=button onclick="sessionStorage.next=1;location.href='/review'">Next</button></form>
        <script>window.__changes = 0; document.querySelectorAll('select').forEach((s) => s.addEventListener('change', () => window.__changes++));</script>` }));
    const repair = typeof opts.repair === 'function' ? (p) => opts.repair(p, page) : undefined;
    const r = await fillApplication(page, { url: 'http://test.local/form', ...opts, repair });
    const seen = await page.evaluate(() => ({ next: !!sessionStorage.next, submitted: !!sessionStorage.submitted,
      changes: window.__changes ?? null, value: document.querySelector('select')?.value ?? null }));
    return { r, rows: r.pages.flatMap((p) => p.fields), seen };
  } finally { await page.close(); }
}
// The page undoes the first two choices (a redraw), so the filler's own fill fails and the repair is asked.
const OFFICE = `<label for=off>Home state *</label><select id=off required><option value="">Select One</option><option>Texas</option><option>Massachusetts</option></select>
  <script>let undo = 2; document.getElementById('off').addEventListener('change', (e) => { if (undo-- > 0) setTimeout(() => { e.target.value = ''; }, 30); });</script>`;

test('a valid select repair: the offered option is chosen, verified, and Next goes on', async () => {
  const { r, rows, seen } = await run(OFFICE, { bank: bank({ 'Home state': 'MA' }),
    repair: async (p) => ({ action: 'select', target: p.target, value: 'Massachusetts', reason: 'MA is Massachusetts' }) });
  const fix = rows.find((f) => f.source === 'ai-repair');
  assert.ok(fix, JSON.stringify({ rows, reason: r.reason }));
  assert.deepEqual([fix.action, fix.status, fix.answer], ['select', 'filled', 'Massachusetts']);
  assert.equal(seen.next, true);
  assert.equal(r.status, 'ready', r.reason);
});

test('an option the AI saw but a redraw removed: the action is refused and the field is not touched', async () => {
  const { r, rows, seen } = await run(OFFICE, { bank: bank({ 'Home state': 'MA' }),
    repair: async (p, page) => {
      assert.ok(p.options.includes('Massachusetts'), 'the AI saw Massachusetts');
      await page.evaluate(() => { [...document.querySelectorAll('#off option')].find((o) => o.textContent === 'Massachusetts').remove(); window.__changes = 0; });
      return { action: 'select', target: p.target, value: 'Massachusetts', reason: 'MA is Massachusetts' };
    } });
  const fix = rows.find((f) => f.source === 'ai-repair');
  assert.equal(fix.status, 'refused');
  assert.match(fix.reason, /the proposed option is not offered on the page now/);
  assert.equal(seen.changes, 0, 'nothing was selected');
  assert.equal(seen.value, '');
  assert.equal(seen.next, false);
  assert.equal(r.status, 'needs_human', r.reason);
});

// The page already holds an answer that is not the saved one: the fill stops on that itself (a "conflict" blocker) and
// keeps it as it was, so the repair is never asked. vetRepair's own refusal of such a pick is the unit test above.
test('a protected question the page already answered otherwise: kept as it was, and the AI is not asked to pick', async () => {
  const VETERAN = `<div data-automation-id="formField-veteran"><label for=vet>Veteran status</label>
    <select id=vet><option value="">Select One</option><option>I am a protected veteran</option><option>I am not a protected veteran</option>
    <option>I do not wish to answer</option></select><p data-automation-id=inputAlert>Please choose again.</p></div>
    <script>document.getElementById('vet').value = 'I am a protected veteran';</script>`;
  const b = bank();
  b.veteran.answer = 'Decline to self-identify';
  const asked = [];
  const { r, rows, seen } = await run(VETERAN, { bank: b,
    repair: async (p) => { asked.push(p); return { action: 'select', target: p.target, value: 'I am not a protected veteran', reason: 'most likely' }; } });
  assert.equal(asked.length, 0, 'the repair was not asked');
  assert.ok(!rows.some((f) => f.source === 'ai-repair'), JSON.stringify(rows));
  assert.deepEqual(r.blockers.map((x) => x.code), ['conflict']);
  assert.match(r.reason, /already shows "I am a protected veteran", but your saved answer is "Decline to self-identify"/);
  assert.equal(seen.changes, 0);
  assert.equal(seen.value, 'I am a protected veteran', 'left as the page had it');
  assert.equal(seen.next, false);
  assert.equal(r.status, 'needs_human', r.reason);
});

// ---- Regressions from Codex's review of 8f84287: each is a proposal that changes the saved answer.

test('an ordinary choice must say the saved answer, not just be on the page', () => {
  const where = { id: '20', kind: 'select', question: 'Work arrangement', options: ['Remote', 'Relocate', 'No remote work', 'Remote after relocation', 'Remote (US)'] };
  assert.match(vet({ action: 'select', value: 'Relocate' }, where, { original: 'Remote' }).reason, /isn't your saved answer/);
  assert.match(vet({ action: 'select', value: 'No remote work' }, where, { original: 'Remote' }).reason, /isn't your saved answer/);
  assert.match(vet({ action: 'select', value: 'Remote after relocation' }, where, { original: 'Remote' }).reason, /isn't your saved answer/);
  assert.equal(vet({ action: 'select', value: 'Remote (US)' }, where, { original: 'Remote' }).ok, false, 'the (US) restriction is not in the saved answer');
  assert.equal(vet({ action: 'select', value: 'Remote' }, where, { original: 'remote' }).ok, true);
  assert.equal(vet({ action: 'select', value: 'Remote (US)' }, where, { original: 'Remote (US)' }).ok, true);
  // Approved equal forms are whole answers.
  const country = { id: '21', kind: 'select', question: 'Country', options: ['Canada', 'United States of America'] };
  assert.equal(vet({ action: 'select', value: 'United States of America' }, country, { original: 'USA' }).ok, true);
  const state = { id: '22', kind: 'select', question: 'State', options: ['Texas', 'Massachusetts'] };
  assert.equal(vet({ action: 'select', value: 'Massachusetts' }, state, { original: 'MA' }).ok, true);
  assert.equal(sameAnswer('Yes', 'y'), true);
});

test('a checkbox group: every ticked box must be in the saved answer', () => {
  const where = { id: '23', kind: 'checkgroup', question: 'Locations you would work in', options: ['Austin', 'Boston', 'Denver'] };
  assert.equal(vet({ action: 'check', value: 'Austin; Boston' }, where, { original: 'Austin, Boston' }).ok, true);
  assert.match(vet({ action: 'check', value: 'Austin; Denver' }, where, { original: 'Austin' }).reason, /"Denver" isn't in your saved answer/);
});

test('qualifiers are part of the answer; only display labels on identity questions are dropped', () => {
  const sponsor = { question: 'Will you require sponsorship?', kind: 'select' };
  assert.equal(savedOption(['Yes (requires sponsorship)', 'No'], 'Yes (does not require sponsorship)', sponsor), null);
  assert.equal(savedOption(['Remote (US)', 'Remote (Canada)'], 'Remote', { question: 'Work location' }), null, 'a country can change a location answer');
  assert.equal(savedOption(['Asian (United States of America)', 'White (United States of America)'], 'Asian', { question: 'Ethnicity' }), 'Asian (United States of America)', 'Workday labels EEO answers this way');
  assert.equal(savedOption(['Authorized (US)', 'Authorized (Canada)'], 'Authorized', { question: 'Are you authorized to work?' }), null);
});

test('a saved range is read first: one number inside it, never the two run together', () => {
  const range = '$101,000–$120,000';
  assert.equal(vet({ action: 'fill', value: '110000' }, text, { original: range }).ok, true);
  assert.equal(vet({ action: 'fill', value: '101000120000' }, text, { original: range }).ok, false, 'the College Board failure');
  assert.equal(vet({ action: 'fill', value: '101,000 - 120,000' }, text, { original: range }).ok, true, 'the same range, written another way');
  assert.equal(vet({ action: 'fill', value: '95000' }, text, { original: range }).ok, false);
  assert.equal(preserves('12 34', '1234'), false, 'two numbers never join into one');
});

test('phone digits are only normalized on a phone field with one saved number', () => {
  assert.equal(vet({ action: 'fill', value: '5555550123' }, phone, { original: '+1 (555) 555-0123' }).ok, true);
  assert.equal(vet({ action: 'fill', value: '5555550123' }, text, { original: '+1 (555) 555-0123' }).ok, false, 'not a phone field');
  assert.equal(vet({ action: 'fill', value: '5555550123' }, phone, { original: '555-0123 or 555-0199' }).ok, false, 'two numbers saved');
});

// ---- Regressions from Codex's review of 86d335d.

test('a range becomes one number only on a pay field, only when the whole answer is a range, keeping its units', () => {
  const zip = { id: '30', kind: 'text', question: 'ZIP code' };
  assert.equal(vet({ action: 'fill', value: '10000' }, zip, { original: '12345-6789' }).ok, false, 'a ZIP is not a range');
  assert.equal(vet({ action: 'fill', value: '6' }, { id: '31', kind: 'text', question: 'Years of experience' }, { original: '5-7' }).ok, false, 'not a pay field');
  const range = '$101,000–$120,000';
  assert.equal(vet({ action: 'fill', value: '101000–120000 per month' }, text, { original: range }).ok, false, 'a pay period added');
  assert.equal(vet({ action: 'fill', value: '€110000' }, text, { original: range }).ok, false, 'another currency');
  assert.equal(vet({ action: 'fill', value: '-110000' }, text, { original: range }).ok, false, 'a sign');
  assert.equal(vet({ action: 'fill', value: '110000' }, text, { original: 'Around 100-120k depending on benefits' }).ok, false, 'the whole answer must be a range');
  const hourly = { id: '32', kind: 'text', question: 'Desired hourly pay rate' };
  assert.equal(vet({ action: 'fill', value: '45' }, hourly, { original: '$40-$50 per hour' }).ok, false, 'the pay period dropped');
  assert.equal(vet({ action: 'fill', value: '$125,000' }, text, { original: '125000' }).ok, false, 'a currency added');
  // Still allowed:
  assert.equal(vet({ action: 'fill', value: '110000' }, text, { original: range }).ok, true);
  assert.equal(vet({ action: 'fill', value: '$110,000' }, text, { original: range }).ok, true);
  assert.equal(vet({ action: 'fill', value: '45/hr' }, hourly, { original: '$40-$50 per hour' }).ok, true);
  assert.equal(vet({ action: 'fill', value: '12345 6789' }, zip, { original: '12345-6789' }).ok, true, 'formatting only');
  assert.equal(preserves('5', '-5', { question: 'Offset' }), false, 'a sign changes a number');
});

test('an opt-out is a complete opt-out phrase, never an answer that contains "decline"', () => {
  assert.equal(isOptOut('I decline sponsorship'), false);
  assert.equal(sameAnswer('I decline sponsorship', 'I prefer not to answer'), false);
  assert.equal(savedOption(['Yes', 'No', 'I decline sponsorship'], 'Decline to self-identify'), null);
  assert.equal(savedOption(['Yes', 'No', 'I decline sponsorship', 'I prefer not to answer'], 'Prefer not to say'), 'I prefer not to answer');
  assert.equal(sameAnswer("I don't wish to answer", 'I do not wish to answer.'), true);
  assert.equal(savedOption(['Asian (United States of America)', 'I do not wish to answer. (United States of America)'], 'Decline to self-identify', { question: 'Ethnicity' }),
    'I do not wish to answer. (United States of America)');
});

test('a protected question already answered "Yes" on the page, with a saved opt-out: kept, stopped, and no repair is asked', async () => {
  const SPONSOR = `<div data-automation-id="formField-sponsor"><label for=sp>Will you now or in the future require visa sponsorship?</label>
    <select id=sp><option value="">Select One</option><option>Yes</option><option>No</option><option>I decline sponsorship</option>
    <option>I prefer not to answer</option></select><p data-automation-id=inputAlert>Please choose again.</p></div>
    <script>document.getElementById('sp').value = 'Yes';</script>`;
  const b = bank();
  b.sponsorship.answer = 'Prefer not to say';
  const asked = [];
  const { r, rows, seen } = await run(SPONSOR, { bank: b,
    repair: async (p) => { asked.push(p); return { action: 'select', target: p.target, value: 'I decline sponsorship', reason: 'declines' }; } });
  assert.equal(asked.length, 0, 'the repair was not asked');
  assert.ok(!rows.some((f) => f.source === 'ai-repair'), JSON.stringify(rows));
  assert.deepEqual(r.blockers.map((x) => x.code), ['conflict']);
  assert.match(r.reason, /already shows "Yes", but your saved answer is "Prefer not to say"/);
  assert.equal(seen.changes, 0);
  // The refusal itself, as vetRepair gives it for this pick.
  const field = { id: '9', kind: 'select', question: 'Will you now or in the future require visa sponsorship?', options: ['Yes', 'No', 'I decline sponsorship', 'I prefer not to answer'] };
  assert.match(vetRepair({ action: 'select', target: '9', value: 'I decline sponsorship' }, field, { target: '9', guard: { label: savedOption(field.options, 'Prefer not to say', field) } }).reason,
    /only your saved answer \("I prefer not to answer"\)/);
  assert.equal(seen.value, 'Yes', 'left as the page had it');
  assert.equal(r.status, 'needs_human', r.reason);
});

// ---- Regressions from Codex's review of 5be5c96.

test('a sign is kept on every path: "-$100" never becomes "100", "$-100" never "$100"', () => {
  assert.equal(vet({ action: 'fill', value: '100' }, text, { original: '-$100' }).ok, false);
  assert.equal(vet({ action: 'fill', value: '$100' }, text, { original: '$-100' }).ok, false);
  assert.equal(vet({ action: 'fill', value: '-5' }, { id: '40', kind: 'text', question: 'Offset' }, { original: '5' }).ok, false);
  assert.equal(vet({ action: 'fill', value: '$-100' }, text, { original: '-$100' }).ok, true, 'the same signed amount, written another way');
});

test('a range needs a compensation phrase: "Military base ZIP code" is not pay', () => {
  const zip = { id: '41', kind: 'text', question: 'Military base ZIP code' };
  assert.equal(vet({ action: 'fill', value: '10000' }, zip, { original: '12345-6789' }).ok, false);
  assert.equal(vet({ action: 'fill', value: '15' }, { id: '42', kind: 'text', question: 'Do you agree to pay the fee?' }, { original: '10-20' }).ok, false);
  assert.equal(vet({ action: 'fill', value: '110000' }, { id: '43', kind: 'text', question: 'Base pay' }, { original: '100k-120k' }).ok, true);
});

// ---- Regressions from Codex's review of 196fd63.

test('every way of writing a minus is a minus: "−$100" and "$ - 100" never become positive', () => {
  assert.equal(vet({ action: 'fill', value: '100' }, text, { original: '−$100' }).ok, false, 'Unicode minus');
  assert.equal(vet({ action: 'fill', value: '$100' }, text, { original: '$ - 100' }).ok, false, 'spaces around the sign');
  assert.equal(vet({ action: 'fill', value: '-$100' }, text, { original: '−$100' }).ok, true, 'the same minus, written another way');
  assert.equal(vet({ action: 'fill', value: '110000' }, text, { original: '$101,000 - $120,000' }).ok, true, 'a spaced range is still a range');
});

test('a date written another way is the same answer; a different day is not (Streamline start date)', async () => {
  const { calendarParts } = await import('../src/recovery.js');
  assert.deepEqual(calendarParts('2026-11-30'), [11, 30, 2026]);
  assert.deepEqual(calendarParts('11/30/2026'), [11, 30, 2026]);
  assert.deepEqual(calendarParts('2026-11'), [11, 2026]);
  assert.deepEqual(calendarParts('07/2023'), [7, 2023]);
  assert.equal(calendarParts('next Monday'), null);
  const date = { id: '248', kind: 'date', question: 'What is your desired start date?', value: '' };
  assert.equal(vet({ action: 'fill', value: '11/30/2026' }, date, { original: '2026-11-30' }).ok, true, 'the AI reformatted the same day');
  assert.equal(vet({ action: 'fill', value: '12/01/2026' }, date, { original: '2026-11-30' }).ok, false, 'another day');
  assert.equal(vet({ action: 'fill', value: '30/11/2026' }, date, { original: '2026-11-30' }).ok, false, 'day first is not read as the same day');
  assert.equal(preserves('2026-11', '11/2026'), true);
});
