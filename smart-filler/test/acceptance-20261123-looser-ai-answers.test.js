// Acceptance tests for 20261123-looser-ai-answers, in a real browser on a hand-made local mock (fixtures/looser-gender.html,
// the Workday gender question) served from http://test.local by the test. No real site, URL or application; nothing is
// submitted (the Review page's Submit is never pressed; the tests check it).
// Faked, because a test can't reach it: the AI. `repair` and `ai` below stand in for the server's /ai/repair and /ai/answer,
// following the plan's contract: repair returns {action, target, value, source, match} and a same-meaning pick has
// match "closest". The filler engine, the page reader and the browser are real.
// Run: .claude/scripts/run-one-test.sh smart-filler/test/acceptance-20261123-looser-ai-answers.test.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { M } from '../src/answers.js';
import { fillApplication } from '../src/engine.js';

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

const GENDER_Q = 'Please select your gender.';
const OPTS = (list) => list.map((o) => `<option>${o}</option>`).join('');
const THREE = ['Female', 'Male', 'Undisclosed'];
const fixture = ({ required = true, options = THREE } = {}) => readFileSync(new URL('./fixtures/looser-gender.html', import.meta.url), 'utf8')
  .replace('__REQ__', required ? ' required' : '').replace('__STAR__', required ? '*' : '').replace('__OPTIONS__', OPTS(options));

// The saved answers: gender (null = nothing saved), plus nothing saved for the other topics unless given.
function bank({ gender = null, ...others } = {}) {
  const b = M.seedBank().entries;
  for (const id of ['gender', 'how_heard', 'work_auth', 'sponsorship', 'salary']) if (b[id]) b[id].answer = '';
  if (gender !== null) b.gender.answer = gender;
  for (const [id, a] of Object.entries(others)) if (b[id]) b[id].answer = a;
  return b;
}

// One page, then a Review page. `extra` is more form html.
async function run({ html = fixture(), extra = '', bank: bk, repair, ai }) {
  const page = await browser.newPage();
  const asked = [];
  try {
    await page.route('http://test.local/**', (r) => r.fulfill({ contentType: 'text/html', body: r.request().url().endsWith('/review')
      ? '<!doctype html><div data-automation-id=progressBarActiveStep><label>step 2 of 2</label><label>Review</label></div><form onsubmit="return false"><button type=button onclick="sessionStorage.submitted=1">Submit</button></form>'
      : `<!doctype html><meta charset=utf-8><div data-automation-id=progressBarActiveStep><label>step 1 of 2</label><label>Apply</label></div><form onsubmit="return false">${html}${extra}
        <button type=button onclick="sessionStorage.next=1;sessionStorage.gender=document.querySelector('#gender')?.value||'';location.href='/review'">Next</button></form>` }));
    const r = await fillApplication(page, { url: 'http://test.local/form', bank: bk,
      repair: repair ? async (p) => { asked.push(p); return repair(p); } : undefined,
      ai: ai ? async (qs) => { asked.push(...qs); return ai(qs); } : undefined });
    // The gender value is read on the form page (stored when Next is pressed), or live when the run stopped on it.
    const seen = await page.evaluate(() => ({ next: !!sessionStorage.next, submitted: !!sessionStorage.submitted,
      gender: sessionStorage.next ? sessionStorage.gender : (document.querySelector('#gender')?.value ?? '') }));
    return { r, rows: r.pages.flatMap((p) => p.fields || []), seen, asked };
  } finally { await page.close(); }
}
const row = (rows, q) => rows.filter((f) => String(f.question || '').replace(/\s*\*\s*$/, '').trim() === q).at(-1);
const why = (x) => JSON.stringify({ status: x.r.status, reason: x.r.reason, rows: x.rows, seen: x.seen }, null, 1);
const goesOn = (x) => x.seen.next && !x.seen.submitted && !['stopped', 'blocked'].includes(x.r.status);

// A stand-in for the server: it answers a gender question by meaning, from the saved answer.
const sameMeaning = (p) => {
  const said = String(p.original || '').toLowerCase();
  const decline = /prefer not|decline|not to (say|answer)|undisclosed|don.?t wish/;
  const pick = p.options.find((o) => (decline.test(said) && decline.test(o.toLowerCase())) || o.toLowerCase() === said);
  return pick ? { action: 'select', target: p.target, value: pick, reason: 'same meaning', match: 'closest', source: 'closest-match' }
    : { action: 'stop', target: p.target, value: '', reason: 'no choice means the same' };
};
// A stand-in AI that answers every question except the gender one (that one only the saved answer may settle).
const guess = (answer) => async (qs) => Object.fromEntries(qs.filter((q) => !/gender/i.test(q.question)).map((q) => [q.id, { status: 'answered', answer }]));
const never = (what) => async () => { assert.fail(`the AI must not be asked for ${what}`); };

test('test_ac1_saved_prefer_not_to_say_picks_undisclosed_and_goes_on', { timeout: 120000 }, async () => {
  const x = await run({ bank: bank({ gender: 'Prefer not to say' }), repair: sameMeaning });
  assert.equal(x.seen.gender, 'Undisclosed', why(x));
  assert.ok(goesOn(x), why(x));
  assert.equal(row(x.rows, GENDER_Q)?.source, 'closest-match', why(x));
});

test('test_ac2_saved_male_picks_male_never_another_choice', { timeout: 120000 }, async () => {
  // A careless AI that offers Female: the filler must still end on Male.
  const x = await run({ bank: bank({ gender: 'Male' }), repair: (p) => ({ action: 'select', target: p.target, value: 'Female', reason: 'x', match: 'closest' }) });
  assert.equal(x.seen.gender, 'Male', why(x));
  assert.ok(goesOn(x), why(x));
});

test('test_ac3_required_identity_with_nothing_saved_stops_and_names_the_question', { timeout: 120000 }, async () => {
  const x = await run({ bank: bank(), repair: sameMeaning, ai: async () => ({ gender: { status: 'answered', answer: 'Male' } }) });
  assert.equal(x.seen.gender, '', why(x));
  assert.ok(!x.seen.next && !x.seen.submitted, why(x));
  assert.match(`${x.r.reason} ${JSON.stringify(x.r.blockers || '')}`, /gender/i, why(x));
});

test('test_ac4_optional_identity_with_nothing_saved_is_left_blank_and_goes_on', { timeout: 120000 }, async () => {
  const x = await run({ html: fixture({ required: false }), bank: bank(), repair: sameMeaning, ai: async () => ({ gender: { status: 'answered', answer: 'Male' } }) });
  assert.equal(x.seen.gender, '', why(x));
  assert.ok(goesOn(x), why(x));
  assert.equal(row(x.rows, GENDER_Q)?.source, 'left-blank', why(x));
});

test('test_ac5_required_ordinary_question_with_nothing_saved_gets_an_ai_guess', { timeout: 120000 }, async () => {
  const extra = '<div><label for=heard>Which team size do you prefer working in? *</label><input id=heard type=text required></div>';
  const html = fixture({ options: THREE }).replace('required>', 'required>'); // gender saved below so it does not stop
  const x = await run({ html, extra, bank: bank({ gender: 'Male' }), repair: sameMeaning,
    ai: guess('Job board') });
  const r = row(x.rows, 'Which team size do you prefer working in?');
  assert.ok(x.asked.some((q) => /team size/i.test(q.question || '')), 'the AI stand-in must really be asked: ' + why(x));
  assert.equal(r?.status, 'filled', why(x));
  assert.equal(r?.source, 'ai-guess', why(x));
  assert.ok(goesOn(x), why(x));
});

test('test_ac6_required_work_authorization_with_nothing_saved_still_stops', { timeout: 120000 }, async () => {
  const extra = '<div><label for=wa>Are you legally authorized to work in the US? *</label><select id=wa required><option value="">Select One</option><option>Yes</option><option>No</option></select></div>';
  const x = await run({ extra, bank: bank({ gender: 'Male' }), repair: sameMeaning,
    ai: guess('Yes') });
  assert.equal(await Promise.resolve(x.seen.next), false, why(x));
  assert.ok(!x.seen.submitted, why(x));
});

test('test_ac7_optional_salary_with_nothing_saved_is_left_blank', { timeout: 120000 }, async () => {
  const extra = '<div><label for=sal>Desired salary</label><input id=sal type=text></div>';
  const x = await run({ extra, bank: bank({ gender: 'Male' }), repair: sameMeaning,
    ai: guess('150000') });
  const r = row(x.rows, 'Desired salary');
  assert.equal(r?.source, 'left-blank', why(x));
  assert.ok(goesOn(x), why(x));
});

test('test_ac8_no_choice_means_the_saved_answer_required_stops_optional_is_left_blank', { timeout: 120000 }, async () => {
  const two = ['Female', 'Male'];
  const req = await run({ html: fixture({ options: two }), bank: bank({ gender: 'Prefer not to say' }), repair: sameMeaning });
  assert.equal(req.seen.gender, '', why(req));
  assert.ok(!req.seen.next, why(req));
  const opt = await run({ html: fixture({ required: false, options: two }), bank: bank({ gender: 'Prefer not to say' }), repair: sameMeaning });
  assert.equal(opt.seen.gender, '', why(opt));
  assert.ok(goesOn(opt), why(opt));
  assert.equal(row(opt.rows, GENDER_Q)?.source, 'left-blank', why(opt));
});

test('test_ac9_every_field_in_the_log_shows_where_its_answer_came_from', { timeout: 120000 }, async () => {
  const extra = '<div><label for=heard>Which team size do you prefer working in? *</label><input id=heard type=text required></div><div><label for=sal>Desired salary</label><input id=sal type=text></div>';
  const x = await run({ extra, bank: bank({ gender: 'Prefer not to say' }), repair: sameMeaning,
    ai: guess('Job board') });
  const allowed = ['bank', 'closest-match', 'ai-guess', 'left-blank'];
  const mine = [GENDER_Q, 'Which team size do you prefer working in?', 'Desired salary'].map((q) => row(x.rows, q));
  for (const r of mine) assert.ok(r && allowed.includes(r.source), `${JSON.stringify(r)}\n${why(x)}`);
  assert.deepEqual(mine.map((r) => r.source), ['closest-match', 'ai-guess', 'left-blank'], why(x));
});

test('test_ac10_nothing_is_submitted', { timeout: 120000 }, async () => {
  const x = await run({ bank: bank({ gender: 'Prefer not to say' }), repair: sameMeaning });
  assert.equal(x.seen.submitted, false);
  assert.equal(x.seen.gender, 'Undisclosed', 'the run must reach Review through the new rule, still unsubmitted');
});
