// Choosing an option in the normal fill (no AI repair): the same rule as for AI repairs. An option is chosen only when
// it says the saved answer: the same words, an approved equal form, or an explicit alternate for that question. Workday
// accepts a wrong choice without any error, so nothing after the fill would catch one.
// Every page here is served by the test itself (no site, no server, no port); the data is made up.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { M, bankAnswer, degreeNames } from '../src/answers.js';
import { fillApplication } from '../src/engine.js';
import { countryNamed, isOptOut, isProtected, postingCountry, resolveChoice, statusFacts, statusScope, vetChoiceClaims, vetRepair } from '../src/recovery.js';
import { stepPage, startMock } from '../mock/mock-workday.js';

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

function bank(extra = {}, seeded = {}) {
  const b = M.seedBank().entries;
  for (const [id, answer] of Object.entries(seeded)) b[id].answer = answer;
  for (const [q, answer] of Object.entries(extra)) b[`t_${q}`] = { id: `t_${q}`, q, aliases: [M.normalize(q)], notAliases: [], answer, hints: [], verify: false, options: [], uses: 1 };
  return b;
}
const select = (id, label, options, required = true) => `<div data-automation-id="formField-${id}"><label for="${id}">${label}${required ? ' *' : ''}</label>
  <select id="${id}"${required ? ' required' : ''}><option value="">Select One</option>${options.map((o) => `<option>${o}</option>`).join('')}</select></div>`;
const radios = (id, label, options, required = true) => `<div data-automation-id="formField-${id}"><fieldset><legend>${label}${required ? ' *' : ''}</legend>
  ${options.map((o, i) => `<div><input id="${id}${i}" name="${id}" type="radio" value="${o}"${required ? ' required' : ''}><label for="${id}${i}">${o}</label></div>`).join('')}</fieldset></div>`;

// One form page with a Next to a Review page. The page counts every change to a choice, so "not touched" can be checked.
async function run(fields, opts = {}) {
  const page = await browser.newPage();
  try {
    await page.route('http://test.local/**', (r) => r.fulfill({ contentType: 'text/html', body: r.request().url().endsWith('/review')
      ? '<!doctype html><div data-automation-id=progressBarActiveStep><label>step 2 of 2</label><label>Review</label></div><form onsubmit="return false"><button type=button onclick="sessionStorage.submitted=1">Submit</button></form>'
      : `<!doctype html><meta charset=utf-8><div data-automation-id=progressBarActiveStep><label>step 1 of 2</label><label>Apply</label></div><form onsubmit="return false">${fields}
        <button type=button onclick="sessionStorage.values=JSON.stringify(Object.fromEntries([...document.querySelectorAll('select')].map((s) => [s.id, s.value]).concat([...document.querySelectorAll('input[type=radio]:checked')].map((x) => [x.name, x.value]))));sessionStorage.next=1;location.href='/review'">Next</button></form>
        <script>window.__changes = 0; document.addEventListener('change', () => window.__changes++);</script>` }));
    // No AI and no AI repair unless a test passes one.
    const r = await fillApplication(page, { url: 'http://test.local/form', ...opts });
    const seen = await page.evaluate(() => ({ next: !!sessionStorage.next, submitted: !!sessionStorage.submitted, sent: JSON.parse(sessionStorage.values || 'null'),
      changes: window.__changes ?? null, now: Object.fromEntries([...document.querySelectorAll('select')].map((s) => [s.id, s.value]).concat([...document.querySelectorAll('input[type=radio]:checked')].map((x) => [x.name, x.value]))) }));
    return { r, rows: r.pages.flatMap((p) => p.fields), seen };
  } finally { await page.close(); }
}

const AUTH_Q = 'Are you legally authorized to work in the United States?';

test('normal fill: a saved "Yes (does not require sponsorship)" never selects "Yes (requires sponsorship)"', async () => {
  const { r, rows, seen } = await run(select('auth', AUTH_Q, ['Yes (requires sponsorship)', 'No']),
    { bank: bank({}, { work_auth: 'Yes (does not require sponsorship)' }) });
  assert.equal(seen.next, false, `Next was clicked, sending ${JSON.stringify(seen.sent)}`);
  assert.equal(seen.changes, 0, 'nothing was selected');
  assert.equal(seen.now.auth, '');
  assert.equal(seen.submitted, false);
  assert.equal(r.status, 'needs_human', r.reason);
  assert.match(r.reason, /authorized to work/);
  assert.ok(!rows.some((f) => f.status === 'filled' && /authorized/.test(f.question)), JSON.stringify(rows));
});

test('normal fill: a saved "Remote" never selects "Remote after relocation"', async () => {
  for (const widget of [select, radios]) {
    const { r, seen } = await run(widget('arr', 'What is your preferred work arrangement?', ['Remote after relocation', 'Hybrid', 'On-site']),
      { bank: bank({ 'What is your preferred work arrangement?': 'Remote' }) });
    assert.equal(seen.next, false, `Next was clicked, sending ${JSON.stringify(seen.sent)}`);
    assert.equal(seen.changes, 0, 'nothing was chosen');
    assert.equal(r.status, 'needs_human', r.reason);
  }
});

test('a required choice left unmade is reported with its reason when the AI is asked and finds none to choose', async () => {
  const asked = [];
  const { r, rows, seen } = await run(select('auth', AUTH_Q, ['Yes (requires sponsorship)', 'No']),
    { bank: bank({}, { work_auth: 'Yes (does not require sponsorship)' }), repair: async (p) => { asked.push(p); return { action: 'stop', target: p.target, value: '', reason: 'none means the same' }; },
      ai: async (qs) => Object.fromEntries(qs.map((q) => [q.id, { status: 'unknown', reason: 'not known' }])) });
  assert.equal(asked.length, 0, 'a work-authorization question never goes to the repair model, as a pick or as a repair');
  assert.equal(seen.changes, 0);
  assert.equal(seen.next, false);
  assert.equal(r.status, 'needs_human');
  const row = rows.find((f) => f.question === AUTH_Q);
  assert.deepEqual([row.status, row.saved, row.required, row.review], ['left', 'Yes (does not require sponsorship)', true, true], JSON.stringify(row));
  assert.match(row.reason, /no choice says your saved answer "Yes \(does not require sponsorship\)"/);
  assert.deepEqual(r.blockers.map((b) => b.code), ['no_match']);
  assert.match(r.needsYou[0].todo, /Choose "Are you legally authorized[^"]*" yourself: no choice says your saved answer/);
  assert.deepEqual(r.review.map((v) => [v.question, v.saved, v.required]), [[AUTH_Q, 'Yes (does not require sponsorship)', true]]);
  assert.match(r.recovery[0].ineligible, /the AI did not settle on one/);
  assert.deepEqual(r.aiChoices, []);
});

test('an optional choice left unmade stays blank and is listed for review; the run goes on', async () => {
  const { r, rows, seen } = await run(
    select('arr', 'What is your preferred work arrangement?', ['Remote after relocation', 'Hybrid', 'On-site'], false)
    + select('state', 'State', ['Texas', 'California']),
    { bank: bank({ 'What is your preferred work arrangement?': 'Remote' }, { state: 'CA' }) });
  assert.equal(r.status, 'ready', r.reason);
  assert.equal(seen.next, true, 'Next was clicked: an optional blank blocks nothing');
  assert.deepEqual(seen.sent, { arr: '', state: 'California' });
  assert.equal(seen.submitted, false);
  const row = rows.find((f) => /work arrangement/.test(f.question));
  assert.deepEqual([row.status, row.saved, row.required, row.review], ['left', 'Remote', false, true]);
  assert.match(row.reason, /the nearest, "Remote after relocation", says something else/);
  assert.deepEqual(r.review.map((v) => [v.page, v.question, v.saved, v.required]), [['Apply', 'What is your preferred work arrangement?', 'Remote', false]]);
  assert.deepEqual(r.blockers, []);
  assert.deepEqual(r.needsYou, []);
});

test('legitimate equivalents still fill and the run moves on', async () => {
  const b = bank({ 'What is your preferred work arrangement?': 'Remote', 'Phone number country': 'United States' },
    { state: 'CA', country: 'United States', work_auth: 'Yes', sponsorship: 'no', how_heard: 'Indeed', gender: 'Decline To Self Identify' });
  const { r, seen } = await run(
    select('auth', AUTH_Q, ['No', 'Yes'])
    + radios('sponsor', 'Will you now or in the future require sponsorship for employment visa status?', ['Yes', 'No'])
    // The saved words are offered next to look-alikes: the exact one is chosen.
    + select('arr', 'What is your preferred work arrangement?', ['Remote after relocation', 'No remote work', 'Remote', 'Remote (US)'])
    + select('state', 'State', ['Alabama', 'California', 'Texas'])
    + select('country', 'Country', ['Canada', 'United States of America', 'United States Minor Outlying Islands'])
    + select('code', 'Phone number country', ['American Samoa (+1)', 'United States of America (+1)', 'U.S. Virgin Islands (+1)'])
    + select('heard', 'How did you hear about us?', ['Employee Referral', 'Indeed/Glassdoor', 'Other'])
    + select('gender', 'Please select your gender.', ['Male', 'Female', 'Not declared']),
    { bank: b });
  assert.equal(r.status, 'ready', `${r.reason} ${JSON.stringify(r.review)}`);
  assert.deepEqual(seen.sent, { auth: 'Yes', sponsor: 'No', arr: 'Remote', state: 'California', country: 'United States of America',
    code: 'United States of America (+1)', heard: 'Indeed/Glassdoor', gender: 'Not declared' });
  assert.deepEqual(r.review, []);
  assert.equal(seen.submitted, false);
});

// ---- The rule itself (resolveChoice), with the mappings that must keep working.
const pick = (options, answer, question = '', choice = {}) => { const c = resolveChoice(options, answer, { question }, choice); return c.ok ? c.label : null; };

test('the rule: the same words or an approved equal form, and only one such option', () => {
  assert.equal(pick(['Yes (requires sponsorship)', 'No'], 'Yes (does not require sponsorship)', AUTH_Q), null);
  assert.equal(pick(['Yes (requires sponsorship)', 'Yes (does not require sponsorship)', 'No'], 'Yes (does not require sponsorship)', AUTH_Q), 'Yes (does not require sponsorship)');
  assert.equal(pick(['Yes (requires sponsorship)', 'Yes (does not require sponsorship)', 'No'], 'Yes', AUTH_Q), null, 'a bare Yes does not say which');
  assert.equal(pick(['Remote after relocation', 'Hybrid'], 'Remote', 'Work arrangement'), null);
  assert.equal(pick(['Remote after relocation', 'Remote'], 'remote', 'Work arrangement'), 'Remote');
  assert.equal(pick(['YES', 'NO'], 'No', 'Do you require sponsorship?'), 'NO');
  assert.equal(pick(['Yes, I am willing to travel as needed', 'No, I am not willing to travel'], 'Yes', 'Are you willing to travel?'), null, 'the option says more than Yes');
  assert.equal(pick(['7+ years building enterprise applications', '4-6 years'], '7+', 'Years of .NET'), null);
  // Exact words win over an equal form; two options only an equal form reaches are a tie.
  assert.equal(pick(['Prefer not to say', 'Not declared', 'Male'], 'Not declared', 'Gender'), 'Not declared');
  assert.equal(pick(['Prefer not to say', 'Not declared', 'Male'], 'Decline to self-identify', 'Gender'), null);
  assert.match(resolveChoice(['Prefer not to say', 'Not declared'], 'Decline to self-identify', { question: 'Gender' }).reason, /2 choices say/);
  assert.equal(pick(['Male', 'Female', 'I do not wish to answer'], 'Decline To Self Identify', 'Gender'), 'I do not wish to answer');
  assert.equal(resolveChoice([], 'Yes').ok, false);
  assert.equal(resolveChoice(['Yes', 'No'], '').ok, false);
});

test('broad hints only name what was seen: they never choose', () => {
  const hints = ['decline', 'prefer not', 'not wish', 'opt out'];
  const c = resolveChoice(['Male', 'Female', 'Opt Out'], 'Decline To Self Identify', { question: 'Gender' }, { hints });
  assert.equal(c.ok, false);
  assert.deepEqual(c.near, ['Opt Out']);
  assert.match(c.reason, /the nearest, "Opt Out", says something else/);
  // With the hint or without it, the verdict is the same.
  assert.equal(pick(['I decline to self-identify for protected veteran status', 'I am not a protected veteran'], "I don't wish to answer", 'Veteran status', { hints }), null);
  assert.equal(pick(['Male', 'Female', 'Prefer not to say'], 'Decline To Self Identify', 'Gender', { hints: [] }), 'Prefer not to say');
});

test('countries and states: the supported aliases, as whole answers', () => {
  assert.equal(pick(['Alabama', 'California', 'Colorado'], 'CA', 'State'), 'California');
  assert.equal(pick(['AL', 'CA', 'CO'], 'California', 'State'), 'CA');
  assert.equal(pick(['Canada', 'United States of America', 'United States Minor Outlying Islands'], 'United States', 'Country'), 'United States of America');
  assert.equal(pick(['Canada', 'United States of America'], 'USA', 'Country'), 'United States of America');
  assert.equal(pick(['American Samoa (+1)', 'United States of America (+1)', 'U.S. Virgin Islands (+1)'], 'United States', 'Country Phone Code'), 'United States of America (+1)');
  assert.equal(pick(['United States+1', 'Canada+1'], 'United States of America (+1)', 'Phone number country'), 'United States+1');
  assert.equal(pick(['New California Republic', 'Texas'], 'CA', 'State'), null, 'containing the name is not the state');
  assert.equal(pick(['Remote (US)', 'Remote (Canada)'], 'Remote', 'Work location'), null, 'a country in an answer is part of it');
});

test('"How did you hear about us?": the saved source, then the listed job sources in order', () => {
  const b = bank({}, { how_heard: 'Indeed' });
  const a = bankAnswer({ question: 'How did you hear about us?', kind: 'select', options: [] }, b);
  const heard = (options) => pick(options, a.answer, 'How did you hear about us?', a);
  assert.equal(heard(['LinkedIn', 'Indeed', 'Other']), 'Indeed');
  assert.equal(heard(['Employee Referral', 'Career Site', 'Other']), 'Career Site');
  assert.equal(heard(['Employee Referral', 'Company Website', 'LinkedIn']), 'LinkedIn', 'the order of the sources decides, not the order of the list');
  assert.equal(heard(['Employee Referral', 'Indeed/Glassdoor', 'Other']), 'Indeed/Glassdoor', 'an option listing sources says each of them');
  assert.equal(heard(['Employee Referral', 'Indeed Hiring Event', 'Agency']), null, 'an option that only contains a source is another answer');
  // That reading of a list is for sources only.
  assert.equal(pick(['Remote/Hybrid', 'On-site'], 'Remote', 'Work arrangement'), null);
});

test('degrees: an abbreviation is its full name; a level alone never picks a degree type', () => {
  const degree = (options, saved) => pick(options, saved, 'Degree', { alternates: degreeNames(saved) });
  const typed = ['High School Diploma', 'Bachelor of Arts (B.A)', 'Bachelor of Science (B.S)', 'Master of Science (M.S)'];
  assert.equal(degree(typed, 'B.S.'), 'Bachelor of Science (B.S)');
  assert.equal(degree(typed, 'BS'), 'Bachelor of Science (B.S)');
  assert.equal(degree(typed, 'Bachelor of Science'), 'Bachelor of Science (B.S)');
  assert.equal(degree(['BA', 'BS', 'MS'], 'B.S.'), 'BS');
  assert.equal(degree(['BA', 'BS', 'MS'], 'Bachelor of Science'), 'BS');
  assert.equal(degree(['Bachelor of Science', 'Bachelor of Arts'], 'B.S.'), 'Bachelor of Science');
  assert.equal(degree(typed, 'M.S.'), 'Master of Science (M.S)');
  // "Bachelor's" does not say which bachelor's degree.
  assert.equal(degree(typed, "Bachelor's"), null);
  assert.equal(degree(['BA', 'BS', 'MS'], "Bachelor's"), null);
  assert.equal(degree(typed, "Master's"), null);
  // A list of levels takes the level, from either.
  const levels = ['High School', "Bachelor's Degree", "Master's Degree"];
  assert.equal(degree(levels, "Bachelor's"), "Bachelor's Degree");
  assert.equal(degree(['Associates', 'Bachelors', 'Masters'], "Bachelor's"), 'Bachelors');
  assert.equal(degree(levels, 'B.S.'), "Bachelor's Degree");
  assert.equal(degree([...levels, 'Bachelor of Science'], 'B.S.'), 'Bachelor of Science', 'its own name first, the level only when that is all there is');
  assert.deepEqual(degreeNames('Diploma in Welding'), []);
});

test('an AI repair is checked by the same rule, with the same other answers the fill had', () => {
  const vet = (value, field, opts) => vetRepair({ action: 'select', target: field.id, value }, field, { target: field.id, ...opts });
  const degree = { id: '1', kind: 'listbox', question: 'Degree', options: ['Bachelor of Arts (B.A)', 'Bachelor of Science (B.S)'] };
  assert.equal(vet('Bachelor of Science (B.S)', degree, { original: 'B.S.', choice: { alternates: degreeNames('B.S.') } }).ok, true);
  assert.match(vet('Bachelor of Science (B.S)', degree, { original: "Bachelor's", choice: { alternates: degreeNames("Bachelor's") } }).reason, /isn't your saved answer/);
  assert.match(vet('Bachelor of Arts (B.A)', degree, { original: 'B.S.', choice: { alternates: degreeNames('B.S.') } }).reason, /isn't your saved answer/);
  const heard = { id: '2', kind: 'select', question: 'How did you hear about us?', options: ['Employee Referral', 'Career Site', 'Other'] };
  const a = bankAnswer(heard, bank({}, { how_heard: 'Indeed' }));
  assert.equal(vet('Career Site', heard, { original: a.answer, choice: a }).ok, true);
  assert.match(vet('Other', heard, { original: a.answer, choice: a }).reason, /isn't your saved answer/, 'the first listed source that is offered, not any of them');
  assert.match(vet('Employee Referral', heard, { original: a.answer, choice: a }).reason, /isn't your saved answer/);
  // A protected question never takes another way of answering, whatever comes with it.
  const auth = { id: '3', kind: 'select', question: AUTH_Q, options: ['Yes (requires sponsorship)', 'No'] };
  assert.equal(vet('Yes (requires sponsorship)', auth, { original: 'Yes (does not require sponsorship)', choice: { alternates: ['Yes (requires sponsorship)'] } }).ok, false);
  assert.equal(resolveChoice(auth.options, 'Yes (does not require sponsorship)', auth, { alternates: ['Yes (requires sponsorship)'] }).ok, false);
});

// NCR Atleos, Nov 18: a source list with a "Military/Veteran" recruiting event was taken for a protected question, so
// the source alternates were dropped and the run stopped with no_match although "Other" was offered (fixed in dd8e8e1).
const NCR_SOURCES = ['Campus Event University Recruiting', 'Current Contractor at the company', 'Job Posting on BetterTeam', 'Job Posting on Indeed',
  'Job Posting on OCC Mexico', 'LinkedIn Job Posting', 'My Computer Career', 'Company Careers Site', 'Company Recruiter contacted me on Indeed',
  'Company Recruiter contacted me on LinkedIn', 'nPower Canada', 'Other', 'Previously worked at the company', 'Recruiting Event: DeVry University',
  'Recruiting Event: Military/Veteran', 'Referred by employee of the company'];

test('a source question is not protected because one option names a veteran recruiting event', () => {
  assert.equal(isProtected({ question: 'How Did You Hear About Us?', options: NCR_SOURCES }), false);
  assert.equal(isProtected({ question: 'Referral source', options: ['Recruiting Event: Military/Veteran', 'Other'] }), false);
});

test('an NCR-style source list resolves to "Other" through the source alternates', () => {
  const field = { question: 'How Did You Hear About Us?', kind: 'listbox', required: true, options: NCR_SOURCES };
  const a = bankAnswer(field, bank({}, { how_heard: 'Other Job Board' }));
  assert.equal(a.listed, true);
  assert.ok(a.alternates.includes('Other'));
  // The saved answer alone is not offered: without the alternates nothing is chosen.
  assert.equal(resolveChoice(NCR_SOURCES, a.answer, field).ok, false);
  const c = resolveChoice(NCR_SOURCES, a.answer, field, { alternates: a.alternates, listed: a.listed });
  assert.deepEqual({ ok: c.ok, label: c.label, via: c.via }, { ok: true, label: 'Other', via: 'alternate' });
});

test('a real veteran-status question stays protected and never takes alternates', () => {
  const vet = { question: 'Veteran Status', kind: 'listbox', options: ['I am a protected veteran', 'I am not a protected veteran', 'Other', 'I decline to self-identify'] };
  assert.equal(isProtected(vet), true);
  assert.equal(isProtected({ question: 'Are you a protected veteran?', options: ['Yes', 'No'] }), true);
  // The source list's alternates ("Other" among them) never reach a protected question.
  const c = resolveChoice(vet.options, 'I identify as one or more of the classifications of protected veteran', vet, { alternates: ['Other', 'Indeed'], listed: true });
  assert.equal(c.ok, false);
  assert.equal(resolveChoice(vet.options, 'I am not a protected veteran', vet, { alternates: ['Other'] }).label, 'I am not a protected veteran');
});

// ---- Degree and Field of Study, from experience.json, on the mock Workday (its own server on a free local port).
const resume = join(mkdtempSync(join(tmpdir(), 'sf-')), 'Testy_Resume.pdf');
writeFileSync(resume, '%PDF-1.4 test');
const DEGREES = ['High School Diploma', 'Bachelor of Arts (B.A)', 'Bachelor of Science (B.S)', 'Master of Science (M.S)'];
const FIELDS = ['Computer and Information Science', 'Mathematics'];
// My Experience only, stopped before Next (a dry run): what the page holds is read back from it.
async function school(education, { degrees = DEGREES, fields = FIELDS, optionalDegree = false, shows = '', repair = null, ai = null } = {}) {
  const mock = await startMock();
  const page = await browser.newPage();
  try {
    await page.route('**/step/1', (route) => route.fulfill({ contentType: 'text/html',
      body: `<script>window.SF_DEGREES = ${JSON.stringify(degrees)}; window.SF_FIELDS = ${JSON.stringify(fields)}; window.SF_DEGREE_OPTIONAL = ${optionalDegree};</script>${stepPage(1)}`
        // shows: Field of Study already holds a choice when its box appears (a saved draft of the application).
        + (shows ? `<script>new MutationObserver(() => { const list = document.querySelector('[data-automation-id="formField-edu-1-field"] [data-automation-id="selectedItemList"]'); if (list && !list.dataset.preset) { list.dataset.preset = 1; list.innerHTML = '<li><div role="option" data-automation-id="selectedItem">${shows}</div></li>'; } }).observe(document.body, { childList: true, subtree: true })</script>` : '') }));
    const experience = { jobs: [{ title: 'Engineer', company: 'Acme', from: '07/2023', current: true }], education: [education] };
    const r = await fillApplication(page, { url: `${mock.base}/step/1`, bank: bank({}, { linkedin: 'https://linkedin.com/in/testy' }), resume, experience, dryRun: true, repair, ai });
    const v = await page.evaluate(() => values());
    return { r, rows: r.pages.flatMap((p) => p.fields), v, log: mock.log };
  } finally { await page.close(); mock.server.close(); }
}

test('a Degree the list words its own way: the AI reads it with the whole saved education entry, and the pick is listed for review', async () => {
  const packets = [];
  const repair = async (p) => { packets.push(p); return { action: 'select', target: p.target, value: /degree/i.test(p.question) ? 'Bachelor of Arts (B.A)' : p.original }; };
  const { r, v } = await school({ school: 'Test University', degree: "Bachelor's", field: 'Mathematics', from: '2016', to: '2020' }, { repair });
  assert.equal(v['edu-1-degree'], 'Bachelor of Arts (B.A)');
  const asked = packets.find((p) => /degree/i.test(p.question));
  for (const part of ['Test University', "Bachelor's", 'Mathematics', '2016', '2020']) assert(asked.original.includes(part), asked.original);
  assert(r.aiChoices.some((c) => /Degree/.test(c.question) && c.saved === "Bachelor's" && c.chose === 'Bachelor of Arts (B.A)'), JSON.stringify(r.aiChoices));
});

test('experience.json: "B.S." and a Field of Study the list has are chosen', async () => {
  const { r, rows, v } = await school({ school: 'Test University', degree: 'B.S.', field: 'Mathematics' });
  assert.equal(r.status, 'dry_run', r.reason + JSON.stringify(rows.filter((f) => f.status !== 'filled')));
  assert.equal(v['edu-1-degree'], 'Bachelor of Science (B.S)');
  assert.equal(v['edu-1-field'], 'Mathematics');
  assert.deepEqual(r.review, []);
});

test('experience.json: a required Degree that "Bachelor\'s" does not settle is left unchosen and stops before Next', async () => {
  const { r, rows, v, log } = await school({ school: 'Test University', degree: "Bachelor's", field: 'Mathematics' });
  assert.equal(v['edu-1-degree'], '', 'no degree was chosen');
  assert.equal(r.status, 'needs_human', r.reason);
  assert.match(r.reason, /left for you to choose: Degree: no choice says your saved answer "Bachelor's"/);
  assert.equal(log.steps.length, 0, 'Next was not pressed');
  const row = rows.find((f) => /: Degree$/.test(f.question));
  assert.deepEqual([row.status, row.saved, row.source, row.review], ['left', "Bachelor's", 'experience', true]);
  assert.equal(v['edu-1-school'], 'Test University', 'the rest of the page was still filled');
  assert.equal(v['edu-1-field'], 'Mathematics');
  assert.deepEqual(r.review.map((x) => [x.question, x.saved, x.required]), [['Test University: Degree', "Bachelor's", true]]);
});

test('experience.json: "Computer Science" is not "Computer and Information Science": the site\'s own pick is taken back out and the field is listed for review', async () => {
  const { r, rows, v } = await school({ school: 'Test University', degree: 'B.S.', field: 'Computer Science' });
  assert.equal(v['edu-1-field'], '', 'Field of Study is blank again');
  assert.equal(v['edu-1-degree'], 'Bachelor of Science (B.S)');
  assert.equal(r.status, 'dry_run', `an optional blank does not stop the page: ${r.reason}`);
  const row = rows.find((f) => /Field of Study$/.test(f.question));
  assert.deepEqual([row.status, row.saved, row.required, row.review], ['left', 'Computer Science', false, true], JSON.stringify(row));
  assert.match(row.reason, /Computer and Information Science/);
  assert.deepEqual(r.review.map((x) => [x.question, x.saved, x.required]), [['Test University: Field of Study', 'Computer Science', false]]);
});

test('experience.json: an optional Degree left unchosen does not stop the page', async () => {
  const { r, v } = await school({ school: 'Test University', degree: "Bachelor's", field: 'Mathematics' }, { optionalDegree: true });
  assert.equal(v['edu-1-degree'], '');
  assert.equal(r.status, 'dry_run', r.reason);
  assert.deepEqual(r.review.map((x) => [x.question, x.required]), [['Test University: Degree', false]]);
});

test('experience.json: a Field of Study the page already shows is kept; it counts as filled only when it is the saved one', async () => {
  const other = await school({ school: 'Test University', degree: 'B.S.', field: 'Computer Science' }, { shows: 'Computer and Information Science' });
  assert.equal(other.v['edu-1-field'], 'Computer and Information Science', 'left as the page had it');
  const row = other.rows.find((f) => /Field of Study$/.test(f.question));
  assert.deepEqual([row.status, row.saved, row.review], ['left', 'Computer Science', true], JSON.stringify(row));
  assert.match(row.reason, /already shows "Computer and Information Science", which is not your saved "Computer Science"/);
  assert.equal(other.r.status, 'dry_run', other.r.reason);
  const same = await school({ school: 'Test University', degree: 'B.S.', field: 'Mathematics' }, { shows: 'Mathematics' });
  assert.equal(same.rows.find((f) => /Field of Study$/.test(f.question)).status, 'filled');
  assert.deepEqual(same.r.review, []);
});

// ---- Follow-up to the review of bebc924.

test('a protected choice the page already holds is checked: one that is not the saved answer is kept and stops the run', async () => {
  const SPONSOR_Q = 'Will you now or in the future require sponsorship for employment visa status?';
  const preset = (id, value) => `<script>document.getElementById('${id}').value = ${JSON.stringify(value)};</script>`;
  const asked = [];
  const wrong = await run(select('sponsor', SPONSOR_Q, ['Yes', 'No']) + preset('sponsor', 'Yes'),
    { bank: bank({}, { sponsorship: 'No' }), repair: async (p) => { asked.push(p); return { action: 'select', target: p.target, value: 'No' }; } });
  assert.equal(wrong.seen.next, false, `Next was clicked, sending ${JSON.stringify(wrong.seen.sent)}`);
  assert.equal(wrong.seen.now.sponsor, 'Yes', 'the draft is kept as it was');
  assert.equal(wrong.seen.changes, 0);
  assert.equal(asked.length, 0, 'the AI is not asked to change it');
  assert.equal(wrong.r.status, 'needs_human', wrong.r.reason);
  assert.match(wrong.r.reason, /already shows "Yes", but your saved answer is "No"/);
  assert.deepEqual(wrong.r.blockers.map((b) => b.code), ['conflict']);
  assert.deepEqual(wrong.r.review.map((v) => [v.question, v.saved]), [[SPONSOR_Q, 'No']]);
  // A dry run stops on it too.
  const dry = await run(select('sponsor', SPONSOR_Q, ['Yes', 'No']) + preset('sponsor', 'Yes'), { bank: bank({}, { sponsorship: 'No' }), dryRun: true });
  assert.equal(dry.r.status, 'needs_human', dry.r.reason);
  // Radio buttons the same.
  const radio = await run(radios('sponsor', SPONSOR_Q, ['Yes', 'No']) + `<script>document.getElementById('sponsor0').checked = true;</script>`, { bank: bank({}, { sponsorship: 'No' }) });
  assert.equal(radio.seen.next, false);
  assert.equal(radio.seen.now.sponsor, 'Yes');
  // One that says the saved answer (an equal form counts) goes on; so does one with no saved answer to compare.
  const right = await run(select('sponsor', SPONSOR_Q, ['YES', 'NO']) + preset('sponsor', 'NO'), { bank: bank({}, { sponsorship: 'No' }) });
  assert.equal(right.r.status, 'ready', right.r.reason);
  assert.deepEqual(right.seen.sent, { sponsor: 'NO' });
  assert.deepEqual(right.r.review, []);
  const unsaved = await run(select('sponsor', SPONSOR_Q, ['Yes', 'No']) + preset('sponsor', 'Yes'), { bank: bank({}, { sponsorship: '' }) });
  assert.equal(unsaved.r.status, 'ready', unsaved.r.reason);
});

test('symbols that change the answer are part of it: "C++" is not "C#", "7+" is not "7"', () => {
  assert.equal(pick(['C#', 'C', 'Java'], 'C++', 'Main language'), null);
  assert.equal(pick(['C#', 'C++', 'C'], 'C++', 'Main language'), 'C++');
  assert.equal(pick(['C#', 'C++', 'C'], 'c', 'Main language'), 'C');
  assert.equal(pick(['7', '8'], '7+', 'Years of experience'), null);
  assert.equal(pick(['5', '7+', '7'], '7+', 'Years of experience'), '7+');
  assert.equal(pick(['7 +', '5'], '7+', 'Years of experience'), '7 +', 'a space before the sign is formatting');
  assert.equal(pick(['5', '10'], '<5', 'Team size'), null);
  assert.equal(pick(['50', '75'], '50%', 'Travel'), null);
  assert.equal(pick(['5', '10'], '-5', 'Offset'), null);
  assert.equal(pick(['5-7 years', '57 years'], '5 - 7 years', 'Experience'), '5-7 years', 'a dash between numbers is not a sign');
  assert.equal(pick(["I don't wish to answer.", 'Yes'], 'I do not wish to answer', 'Gender'), "I don't wish to answer.", 'ordinary punctuation is still formatting');
  const lang = { id: '1', kind: 'select', question: 'Main language', options: ['C#', 'Java'] };
  assert.equal(vetRepair({ action: 'select', target: '1', value: 'C#' }, lang, { target: '1', original: 'C++' }).ok, false, 'the AI repair path too');
});

test('a radio group takes the whole saved answer: "Yes; No" selects nothing', async () => {
  const q = 'Have you worked with our products before?';
  const { r, rows, seen } = await run(radios('worked', q, ['Yes', 'No']), { bank: bank({ [q]: 'Yes; No' }) });
  assert.equal(seen.next, false, `Next was clicked, sending ${JSON.stringify(seen.sent)}`);
  assert.equal(seen.changes, 0, 'nothing was selected');
  assert.equal(r.status, 'needs_human', r.reason);
  assert.deepEqual(rows.filter((f) => f.review).map((f) => [f.question, f.saved]), [[q, 'Yes; No']]);
});

// ---- The owner's decision after review: when no option says the saved answer, the AI chooses one rather than leave
// the field for the person, on every question. Only an offered option is ever used.

test('no option says the saved answer: the AI picks the one that means the same, and the run goes on', async () => {
  const q = 'Are you willing to travel?';
  const asked = [];
  const { r, rows, seen } = await run(select('travel', q, ['Yes, I am willing to travel as needed', 'No, I am not willing to travel']),
    { bank: bank({ [q]: 'Yes' }), repair: async (p) => { asked.push(p); return { action: 'select', target: p.target, value: 'Yes, I am willing to travel as needed', reason: 'same answer' }; } });
  assert.equal(r.status, 'ready', r.reason);
  assert.deepEqual(seen.sent, { travel: 'Yes, I am willing to travel as needed' });
  assert.equal(asked.length, 1);
  const row = rows.find((f) => f.question === q);
  assert.deepEqual([row.status, row.source, row.saved, row.answer], ['filled', 'ai-choice', 'Yes', 'Yes, I am willing to travel as needed']);
  assert.deepEqual(r.aiChoices, [{ page: 'Apply', question: q, saved: 'Yes', chose: 'Yes, I am willing to travel as needed' }]);
  assert.deepEqual(r.review, []);
  assert.equal(seen.submitted, false);
});

test('the AI pick: the answer model is the second try; a label that is not offered chooses nothing', async () => {
  const q = 'Are you willing to travel?';
  const page = select('travel', q, ['Yes, I am willing to travel as needed', 'No, I am not willing to travel']);
  const second = await run(page, { bank: bank({ [q]: 'Yes' }), repair: async (p) => ({ action: 'stop', target: p.target, value: '', reason: '' }),
    ai: async (qs) => Object.fromEntries(qs.map((x) => [x.id, { status: 'answered', answer: 'Yes, I am willing to travel as needed' }])) });
  assert.equal(second.r.status, 'ready', second.r.reason);
  assert.match(second.rows.find((f) => f.question === q).reason, /worked out from your resume/);
  const invented = await run(page, { bank: bank({ [q]: 'Yes' }), repair: async (p) => ({ action: 'select', target: p.target, value: 'Yes, always', reason: '' }),
    ai: async (qs) => Object.fromEntries(qs.map((x) => [x.id, { status: 'answered', answer: 'Sometimes' }])) });
  assert.equal(invented.seen.changes, 0, 'nothing was selected');
  assert.equal(invented.seen.next, false);
  assert.equal(invented.r.status, 'needs_human');
  const other = await run(page, { bank: bank({ [q]: 'Yes' }), repair: async () => ({ action: 'select', target: 'some-other-field', value: 'Yes, I am willing to travel as needed', reason: '' }) });
  assert.equal(other.seen.changes, 0, 'a reply about another field chooses nothing');
});

test('the AI pick on experience.json: a Degree and a Field of Study the site words its own way', async () => {
  const mock = await startMock();
  const page = await browser.newPage();
  try {
    await page.route('**/step/1', (route) => route.fulfill({ contentType: 'text/html',
      body: `<script>window.SF_DEGREES = ${JSON.stringify(DEGREES)}; window.SF_FIELDS = ${JSON.stringify(FIELDS)};</script>${stepPage(1)}` }));
    const experience = { jobs: [{ title: 'Engineer', company: 'Acme', from: '07/2023', current: true }], education: [{ school: 'Test University', degree: "Bachelor's", field: 'Computer Science' }] };
    const packets = [];
    const want = { Degree: 'Bachelor of Science (B.S)', 'Field of Study': 'Computer and Information Science' };
    const r = await fillApplication(page, { url: `${mock.base}/step/1`, bank: bank({}, { linkedin: 'https://linkedin.com/in/testy' }), resume, experience, dryRun: true,
      repair: async (p) => { packets.push(p); return { action: 'select', target: p.target, value: want[p.question], reason: '' }; } });
    const v = await page.evaluate(() => values());
    assert.equal(r.status, 'dry_run', r.reason);
    assert.equal(v['edu-1-degree'], 'Bachelor of Science (B.S)');
    assert.equal(v['edu-1-field'], 'Computer and Information Science');
    assert.deepEqual(packets.find((p) => p.question === 'Field of Study').options, ['Computer and Information Science', 'Mathematics'], 'the options the search and the whole list showed');
    assert.deepEqual(r.aiChoices.map((c) => [c.question, c.saved, c.chose]), [['Test University: Degree', "Bachelor's", 'Bachelor of Science (B.S)'], ['Test University: Field of Study', 'Computer Science', 'Computer and Information Science']]);
  } finally { await page.close(); mock.server.close(); }
});

// ---- After the review of 04494be: the AI can interpret an answer, it can't override a known fact.
// Work authorization and sponsorship: the AI reads what each option claims; the filler checks every claim against the
// saved facts. The AI here is a fake that returns the reading written in each test.
const claim = (quote, topic, value, extra = {}) => ({ quote, kind: 'fact', topic, value, fact: '', ...extra });
const ack = (quote) => ({ quote, kind: 'acknowledgement', topic: '', value: '', fact: '' });
const reading = (...options) => ({ options: options.map(([label, ...claims]) => ({ label, claims })) });
const FACTS = { work_authorized: 'yes', needs_sponsorship: 'no' };
const statusBank = () => bank({}, { work_auth: 'Yes', sponsorship: 'No' });
const NO = ['No', claim('No', 'work_authorized', 'no')];
async function status(options, reply, opts = {}) {
  const asked = [];
  const out = await run(select('auth', AUTH_Q, options), { bank: statusBank(), choose: async (p) => { asked.push(p); return reply; }, ...opts });
  return { ...out, asked };
}

test('work authorization: a paraphrase whose every claim is a saved fact is chosen, and shown as a protected pick', async () => {
  const yes = 'Yes. If presented with an offer, I understand that documentation is required';
  const { r, rows, seen, asked } = await status([yes, 'No'], reading([yes, claim('Yes', 'work_authorized', 'yes'), ack('If presented with an offer, I understand that documentation is required')], NO));
  assert.equal(r.status, 'ready', r.reason);
  assert.deepEqual(seen.sent, { auth: yes });
  assert.equal(asked.length, 1);
  assert.deepEqual(Object.keys(asked[0]).sort(), ['facts', 'options', 'question']);
  assert.ok(!/"answer"|"Yes"\s*,\s*"No"\s*\]\s*,\s*"saved"/.test(JSON.stringify(asked[0].facts)), 'the saved answers are not sent');
  assert.deepEqual(asked[0].facts.map((f) => f.topic), ['work_authorized', 'needs_sponsorship']);
  const row = rows.find((f) => f.question === AUTH_Q);
  assert.deepEqual([row.status, row.source, row.saved, row.protected], ['filled', 'ai-choice', 'Yes', true]);
  assert.deepEqual(r.aiChoices, [{ page: 'Apply', question: AUTH_Q, saved: 'Yes', chose: yes, protected: true }]);
});

test('work authorization: a combined option that contradicts the profile is never chosen', async () => {
  const withIt = 'Yes, with employer sponsorship';
  const { r, seen } = await status([withIt, 'No'], reading([withIt, claim('Yes', 'work_authorized', 'yes'), claim('with employer sponsorship', 'needs_sponsorship', 'yes')], NO));
  assert.equal(seen.changes, 0, 'nothing was selected');
  assert.equal(seen.next, false, `Next was clicked, sending ${JSON.stringify(seen.sent)}`);
  assert.equal(r.status, 'needs_human', r.reason);
  assert.match(r.reason, /every option says something your saved answers do not/);
  assert.deepEqual(r.aiChoices, []);
  assert.deepEqual(r.missingFacts, []);
});

test('work authorization: an option that needs a fact not saved stops, and the report names the fact', async () => {
  const citizen = 'Yes, I am a U.S. citizen or permanent resident';
  const { r, rows, seen } = await status([citizen, 'No'],
    reading([citizen, claim('Yes', 'work_authorized', 'yes'), claim('I am a U.S. citizen or permanent resident', 'other', '', { fact: 'Are you a U.S. citizen or permanent resident?' })], NO));
  assert.equal(seen.changes, 0);
  assert.equal(seen.next, false);
  assert.equal(r.status, 'needs_human', r.reason);
  assert.match(r.reason, /needs a fact you have not saved: Are you a U\.S\. citizen or permanent resident\?/);
  assert.deepEqual(r.missingFacts, [{ page: 'Apply', question: AUTH_Q, facts: ['Are you a U.S. citizen or permanent resident?'] }]);
  assert.deepEqual(rows.find((f) => f.question === AUTH_Q).missing, ['Are you a U.S. citizen or permanent resident?']);
  assert.match(r.needsYou[0].todo, /needs a fact you have not saved/);
});

test('work authorization: the model leaves the sponsorship clause out of its reading, and the filler stops', async () => {
  const never = 'Yes, and I will never need sponsorship';
  // The profile says sponsorship IS needed, so this option is false; the model only reported the "Yes".
  const b = bank({}, { work_auth: 'Yes', sponsorship: 'Yes' });
  const { r, seen } = await status([never, 'No'], reading([never, claim('Yes', 'work_authorized', 'yes')], NO), { bank: b });
  assert.equal(seen.changes, 0, 'nothing was selected');
  assert.equal(seen.next, false, `Next was clicked, sending ${JSON.stringify(seen.sent)}`);
  assert.equal(r.status, 'needs_human', r.reason);
  assert.match(r.reason, /leaves part of it out/);
});

test('work authorization: the model calls "I will never need sponsorship" an acknowledgement, and the filler stops', async () => {
  const never = 'Yes, and I will never need sponsorship';
  const b = bank({}, { work_auth: 'Yes', sponsorship: 'Yes' });
  const { r, seen } = await status([never, 'No'], reading([never, claim('Yes', 'work_authorized', 'yes'), ack('and I will never need sponsorship')], NO), { bank: b });
  assert.equal(seen.changes, 0, 'nothing was selected');
  assert.equal(seen.next, false, `Next was clicked, sending ${JSON.stringify(seen.sent)}`);
  assert.equal(r.status, 'needs_human', r.reason);
  assert.match(r.reason, /read as a mere acknowledgement/);
  // The whole option filed as one work-authorization claim is caught too.
  const merged = await status([never, 'No'], reading([never, claim(never, 'work_authorized', 'yes')], NO), { bank: b });
  assert.equal(merged.seen.next, false);
  assert.match(merged.r.reason, /joins two claims/);
});

test('the claim check: what passes and what stops', () => {
  const vet = (options, reply, facts = FACTS) => { const v = vetChoiceClaims(reply, options, facts); return v.ok ? v.label : v.reason; };
  const both = 'Yes, and I will not need sponsorship';
  const good = reading([both, claim('Yes', 'work_authorized', 'yes'), claim('and I will not need sponsorship', 'needs_sponsorship', 'no')], NO);
  assert.equal(vet([both, 'No'], good), both, 'a combined option whose claims are both saved facts');
  assert.match(vet([both, 'No'], good, { work_authorized: 'yes', needs_sponsorship: 'yes' }), /every option says something/);
  assert.match(vet([both, 'No'], good, { work_authorized: 'yes' }), /needs a fact you have not saved/, 'the sponsorship answer is not saved');
  assert.match(vet([both, 'No'], reading([both, claim('Yes', 'work_authorized', 'yes'), claim('and I will not need sponsorship', 'needs_sponsorship', 'no')])), /did not account for the option "No"/);
  assert.match(vet([both, 'No'], reading([both, claim('Yes', 'work_authorized', 'yes'), claim('I will not need a sponsor', 'needs_sponsorship', 'no')], NO)), /leaves part of it out/, 'a quote that is not the option\'s text');
  assert.match(vet([both, 'No'], reading([both, claim('Yes, and I will', 'work_authorized', 'yes'), claim('I will not need sponsorship', 'needs_sponsorship', 'no')], NO)), /leaves part of it out/, 'overlapping quotes');
  assert.match(vet([both, 'No'], reading([both, claim('Yes', 'work_authorized', 'maybe'), claim('and I will not need sponsorship', 'needs_sponsorship', 'no')], NO)), /has no yes or no/);
  assert.match(vet(['Yes', 'Yes, I am authorized'], reading(['Yes', claim('Yes', 'work_authorized', 'yes')], ['Yes, I am authorized', claim('Yes, I am authorized', 'work_authorized', 'yes')])), /2 options fit/);
  assert.match(vet([both, 'No'], null), /gave no reading/);
  // Only a plain saved Yes or No is a fact.
  assert.deepEqual(statusFacts(bank({}, { work_auth: 'Yes', sponsorship: 'no' })), FACTS);
  assert.deepEqual(statusFacts(bank({}, { work_auth: 'Yes (does not require sponsorship)', sponsorship: '' })), {});
});

test('a blocked Sidley-style disclosure uses AI only to interpret a saved opt-out', async () => {
  const q = 'Race/Ethnicity (select all that apply):';
  const decline = 'Opt out (United States of America)'; // a wording only the AI interprets
  const identity = 'White (United States of America)';
  const html = `<fieldset><legend>${q} *</legend>
    <input id="identity" type="checkbox" aria-required="true"><label for="identity">${identity}</label>
    <input id="decline" type="checkbox" aria-required="true"><label for="decline">${decline}</label></fieldset>`;
  const b = bank({ [q]: "I don't wish to answer" });
  const asked = [];
  const repair = (value) => async (p) => {
    asked.push(p.options);
    return { action: 'check', target: p.target, value };
  };
  const good = await run(html, { bank: b, repair: repair(decline) });
  assert.equal(good.r.status, 'ready', good.r.reason);
  assert.equal(good.seen.next, true);
  assert.deepEqual(good.r.aiChoices.map((choice) => [choice.chose, choice.protected]), [[decline, true]]);
  const bad = await run(html, { bank: b, repair: repair(identity) });
  assert.equal(bad.r.status, 'needs_human', bad.r.reason);
  assert.equal(bad.seen.changes, 0);
  assert.equal(bad.seen.next, false);
  assert.deepEqual(asked, [[decline], [decline]]);
});

test('an explicit disclosure choice works without AI; hints alone do not choose', async () => {
  const b = bank({}, { gender: 'Decline To Self Identify' });
  b.gender.hints = ['decline', 'prefer not', 'opt out'];
  const html = select('gender', 'Gender', ['Male', 'Female', 'Opt Out']);
  const unmatched = await run(html, { bank: b });
  assert.equal(unmatched.seen.changes, 0);
  assert.equal(unmatched.r.status, 'needs_human', unmatched.r.reason);
  b.gender.answer = 'Opt Out';
  const exact = await run(html, { bank: b });
  assert.deepEqual(exact.seen.sent, { gender: 'Opt Out' });
});

test('the opposite sponsorship answer is never chosen, whatever the AI reads', async () => {
  const SPONSOR_Q = 'Will you now or in the future require sponsorship for employment visa status?';
  const options = ['Yes, I will require sponsorship', 'No, I will not require sponsorship'];
  const honest = reading([options[0], claim(options[0], 'needs_sponsorship', 'yes')], [options[1], claim(options[1], 'needs_sponsorship', 'no')]);
  const good = await run(select('sponsor', SPONSOR_Q, options), { bank: statusBank(), choose: async () => honest });
  assert.equal(good.r.status, 'ready', good.r.reason);
  assert.deepEqual(good.seen.sent, { sponsor: 'No, I will not require sponsorship' });
  // The repair and answer models, which would pick by likeness or from the resume, are never asked on this question.
  const repairAsked = [];
  await run(select('sponsor', SPONSOR_Q, options), { bank: statusBank(), repair: async (p) => { repairAsked.push(p); return { action: 'select', target: p.target, value: options[0] }; },
    ai: async (qs) => Object.fromEntries(qs.map((q) => [q.id, { status: 'answered', answer: options[0] }])) }).then(({ seen, r }) => {
    assert.deepEqual(repairAsked, [], 'the repair and answer models are not asked on a sponsorship question');
    assert.equal(seen.changes, 0, 'with no reading, nothing is chosen');
    assert.equal(r.status, 'needs_human');
  });
});




test('two questions with the same wording are both checked: a wrong answer already in the second stops the run', async () => {
  const SPONSOR_Q = 'Will you now or in the future require sponsorship for employment visa status?';
  const { r, seen } = await run(select('s1', SPONSOR_Q, ['Yes', 'No']) + select('s2', SPONSOR_Q, ['Yes', 'No'])
    + `<script>document.getElementById('s1').value = 'No'; document.getElementById('s2').value = 'Yes';</script>`, { bank: bank({}, { sponsorship: 'No' }) });
  assert.equal(seen.next, false, `Next was clicked, sending ${JSON.stringify(seen.sent)}`);
  assert.deepEqual(seen.now, { s1: 'No', s2: 'Yes' }, 'both kept as they were');
  assert.equal(r.status, 'needs_human', r.reason);
  assert.deepEqual(r.blockers.map((b) => [b.code, b.shows]), [['conflict', 'Yes']]);
});

test('a minus with a space after it is still a minus: "- 5" is not "5"', () => {
  assert.equal(pick(['5', '10'], '- 5', 'Offset'), null);
  assert.equal(pick(['5', '-5'], '- 5', 'Offset'), '-5');
  assert.equal(pick(['5', '10'], '− 5', 'Offset'), null, 'the Unicode minus too');
  assert.equal(pick(['5-7 years', '57 years'], '5 - 7 years', 'Experience'), '5-7 years', 'a dash between numbers is still a range');
});

// ---- After the review of bacf318.

test('an option of acknowledgements only does not answer the question, and is never chosen', async () => {
  const only = 'I understand that documentation will be required if I am hired';
  const { r, seen } = await status([only, 'No'], reading([only, ack(only)], NO));
  assert.equal(seen.changes, 0, 'nothing was selected');
  assert.equal(seen.next, false, `Next was clicked, sending ${JSON.stringify(seen.sent)}`);
  assert.equal(r.status, 'needs_human', r.reason);
  assert.match(r.reason, /no option that fits your saved answers actually answers the question/);
  // A true statement about something else than what is asked doesn't answer it either.
  const SPONSOR_Q = 'Will you now or in the future require sponsorship for employment visa status?';
  const aside = 'I am authorized to work';
  const v = vetChoiceClaims(reading([aside, claim(aside, 'work_authorized', 'yes')], ['Maybe later', ack('Maybe later')]), [aside, 'Maybe later'], FACTS, SPONSOR_Q);
  assert.equal(v.ok, false);
  // With a verified claim on the question's topic, it is chosen.
  const yes = 'Yes, I am authorized';
  assert.equal(vetChoiceClaims(reading([yes, claim(yes, 'work_authorized', 'yes')], NO), [yes, 'No'], FACTS, AUTH_Q).label, yes);
});

test('a Canada question with only U.S. authorization saved: not answered, in the normal fill or by the AI', async () => {
  const q = 'Are you legally authorized to work in Canada?';
  const asked = [];
  const plain = await run(select('auth', q, ['Yes', 'No']), { bank: statusBank(), choose: async (p) => { asked.push(p); return reading(['Yes', claim('Yes', 'work_authorized', 'yes')], NO); } });
  assert.equal(plain.seen.changes, 0, 'the saved U.S. "Yes" was not used');
  assert.equal(plain.seen.next, false, `Next was clicked, sending ${JSON.stringify(plain.seen.sent)}`);
  assert.equal(asked.length, 0, 'and the AI was not asked');
  assert.equal(plain.r.status, 'needs_human', plain.r.reason);
  assert.deepEqual(plain.r.missingFacts.map((m) => m.facts), [['Are you authorized to work in Canada? (Your saved answer is for the United States.)']]);
  assert.match(plain.r.reason, /a fact you have not saved: Are you authorized to work in Canada\?/);
  // The country named in an option, on a U.S. question, through the AI's reading.
  const inCanada = 'Yes, I am authorized to work in Canada';
  const v = vetChoiceClaims(reading([inCanada, claim(inCanada, 'work_authorized', 'yes')], NO), [inCanada, 'No'], FACTS, AUTH_Q);
  assert.equal(v.ok, false);
  assert.deepEqual(v.missing, ['Are you authorized to work in Canada?']);
  // A country that is on no list, and sponsorship for a named country.
  assert.equal(statusScope('Are you eligible to work in Freedonia?').ok, false);
  assert.equal(statusScope('Will you require sponsorship to work in the United Kingdom?').ok, false);
  assert.equal(statusScope('Will you now or in the future require sponsorship for employment visa status?').ok, true, 'sponsorship with no country named is the saved answer');
  assert.equal(statusScope('Are you legally authorized to work in the U.S.?').ok, true);
  assert.equal(statusScope('What is your preferred work arrangement?').ok, true, 'not a status question');
});

test('a role-relative question: the saved U.S. answer is used only when the posting plainly is for the United States', async () => {
  const q = 'Are you legally authorized to work in the country where this role is located?';
  // The test page has no posting: the country is unknown.
  const { r, seen } = await run(select('auth', q, ['Yes', 'No']), { bank: statusBank() });
  assert.equal(seen.changes, 0);
  assert.equal(seen.next, false, `Next was clicked, sending ${JSON.stringify(seen.sent)}`);
  assert.equal(r.status, 'needs_human', r.reason);
  assert.match(r.missingFacts[0].facts[0], /the country of this job\? The question doesn't name it and the posting doesn't make it plain/);
  assert.equal(statusScope(q, ['Yes', 'No'], 'Senior Engineer. Remote, United States. Apply now.').ok, true);
  assert.equal(statusScope(q, ['Yes', 'No'], 'Senior Engineer, Irvine, CA. Apply now.').ok, true);
  assert.equal(statusScope('Work eligibility', ['Yes', 'No'], 'Senior Engineer. Remote, United States.').ok, true, 'no country named at all: the same rule');
  assert.match(statusScope(q, ['Yes', 'No'], 'Senior Engineer, Toronto. Our offices are in Canada.').fact, /work in Canada\?/);
  assert.equal(statusScope(q, ['Yes', 'No'], 'Roles in the United States and Canada.').ok, false, 'two countries: not plain');
  assert.equal(statusScope(q, ['Yes', 'No'], 'Senior Engineer. Join us.').ok, false, '"us" is not the United States');
  assert.deepEqual([postingCountry('Remote - US'), postingCountry('London, UK'), postingCountry('')], ['us', 'UK', '']);
  assert.deepEqual([countryNamed('work in the United States').kind, countryNamed('work in Germany').kind, countryNamed('in the country of hire').kind, countryNamed('authorized to work').kind], ['us', 'other', 'role', '']);
});

// Arch and MasterCorp (Nov 12): a required "Hispanic or Latino?" with only Yes and No. The owner's rule: decline when
// the site offers that, otherwise "No". The second choice is saved with the answer (fallback), never guessed.
test('a protected question takes the saved decline when offered, else only the owner-saved fallback', () => {
  const q = 'Please indicate if you are Hispanic or Latino?';
  const hints = ['decline', 'prefer not', 'not wish'];
  assert.equal(pick(['Yes', 'No', 'I decline to self-identify'], 'Decline To Self Identify', q, { hints, fallback: 'No' }), 'I decline to self-identify');
  assert.equal(pick(['Yes', 'No'], 'Decline To Self Identify', q, { hints, fallback: 'No' }), 'No');
  assert.equal(resolveChoice(['Yes', 'No'], 'Decline To Self Identify', { question: q }, { fallback: 'No' }).via, 'fallback');
  // Without a saved fallback nothing is chosen, and alternates still never apply to a protected question.
  assert.equal(pick(['Yes', 'No'], 'Decline To Self Identify', q, { hints }), null);
  assert.equal(pick(['Yes', 'No'], 'Decline To Self Identify', q, { alternates: ['No'] }), null);
});

test('a required Yes/No Hispanic question is filled with the saved fallback and the run moves on', async () => {
  const b = bank();
  b.hispanic = { ...b.hispanic, answer: 'Decline To Self Identify', fallback: 'No' };
  assert.equal(bankAnswer({ question: 'Please indicate if you are Hispanic or Latino?', kind: 'radio', options: ['Yes', 'No'] }, b).fallback, 'No');
  const { r, seen } = await run(radios('hisp', 'Please indicate if you are Hispanic or Latino?', ['Yes', 'No']), { bank: b });
  assert.equal(r.status, 'ready', `${r.reason} ${JSON.stringify(r.review)}`);
  assert.deepEqual(seen.sent, { hisp: 'No' });
});

// Nasdaq (Nov 13): Workday's EEO options end in "(United States of America)", and the declines are worded
// "I elect not to self-identify." and "Wish to not disclose".
test('elect-not-to and wish-to-not declines are the same decline, display endings aside', () => {
  assert.equal(pick(['Asian (Not Hispanic or Latino) (United States of America)', 'I do not wish to answer. (United States of America)'],
    'I elect not to self-identify.', 'Race/Ethnicity:'), 'I do not wish to answer. (United States of America)');
  assert.equal(pick(['Female', 'Male', 'Non Binary', 'Wish to not disclose'], 'Decline To Self Identify', 'Gender:'), 'Wish to not disclose');
  assert.equal(pick(['Yes', 'No'], 'I elect not to self-identify.', 'Race/Ethnicity:'), null);
});

// Rockwell, Kansas, Beckett (Nov 13): "the country to which you have applied" on U.S. jobs whose Workday page shows
// only "Remote - Texas". The app's own record knows the job is in the U.S.; it counts unless the posting names another.
test('the app\'s U.S. job record answers "the country of this job", unless the posting names another country', () => {
  const q = 'Are you eligible to work in the country to which you have applied?';
  assert.equal(statusScope(q, ['Yes', 'No'], 'locations Remote - Texas').ok, false);
  assert.equal(statusScope(q, ['Yes', 'No'], 'locations Remote - Texas', 'us').ok, true);
  assert.equal(statusScope(q, ['Yes', 'No'], 'This role is based in Toronto, Canada.', 'us').ok, false);
  assert.equal(statusScope('Are you eligible to work in Canada?', ['Yes', 'No'], '', 'us').ok, false);
});

// Surescripts (Nov 13): "Prefer not to identify" saved, "(I don't wish to declare)" offered. Any whole refusal to
// answer is a decline; an answer that only starts like one is not.
test('any whole refusal to answer is a decline, and nothing else is', () => {
  assert.equal(pick(['(I don\u2019t wish to declare)', 'Female', 'Male'], 'Prefer not to identify', 'Please select your Gender:'), '(I don\u2019t wish to declare)');
  assert.equal(pick(['(I do not wish to answer.) (United States of America)', 'White (United States of America)'], 'I elect not to self-identify.', 'Race/Ethnicity'), '(I do not wish to answer.) (United States of America)');
  for (const no of ['Male', 'White', 'I prefer not to relocate', 'Yes', 'No', 'I do not wish to work weekends']) assert.equal(isOptOut(no), false, no);
});

// NCR Atleos, Nov 20 (live): the AI's answer to "Are you currently employed by any ... government?" was saved to the
// bank by itself, and the next run filled "Is any Family member currently employed by ... government?" with it.
const GOV_YOU = 'Are you currently employed by any department, agency or instrumentality of any national, regional, state or local government?';
const GOV_FAMILY = 'Is any Family member currently employed by any department, agency or instrumentality of any national, regional, state or local government?';
const govEntry = (extra = {}) => ({ id: 'gov', q: GOV_YOU, aliases: [M.normalize(GOV_YOU)], notAliases: [], answer: 'No', hints: [], ...extra });
const yesNo = (question) => ({ question, kind: 'radio', required: true, options: ['Yes', 'No'] });

test('answer integrity: a question about a family member never takes your own saved answer', () => {
  assert.equal(bankAnswer(yesNo(GOV_FAMILY), { gov: govEntry() }), null);
  // Row 84 of the same run: the "worked here before" topic took "Are you a former Employee/Contractor?" for these.
  const former = { former: { id: 'former', q: 'Are you a former Employee/Contractor?', aliases: ['are you a former employee/contractor'], notAliases: [], answer: 'No', hints: [] } };
  for (const who of ['you or any Family member(s)', 'you'])
    assert.equal(bankAnswer(yesNo(`In the past 3 years, have ${who} been employed by any department, agency or instrumentality of any national, regional, state or local government?`), former), null, who);
  assert.equal(bankAnswer(yesNo('Have you previously worked for NCR Atleos?'), former)?.answer, 'No');
});

test('answer integrity: the AI\'s unreviewed saved answer never fills a form; once approved it does', () => {
  assert.equal(bankAnswer(yesNo(GOV_YOU), { gov: govEntry({ auto: true, source: 'ai' }) }), null);
  const approved = bankAnswer(yesNo(GOV_YOU), { gov: govEntry({ auto: false, source: 'ai' }) });
  assert.deepEqual([approved.answer, approved.source, approved.kind], ['No', 'bank', 'exact']);
});

test('answer integrity: a loose match about the same person still uses your saved answer', () => {
  const reworded = 'Are you currently employed by any department, agency or instrumentality of any national, state or local government?';
  const you = bankAnswer(yesNo(reworded), { gov: govEntry() });
  assert.deepEqual([you.answer, you.kind], ['No', 'fuzzy']);
  const family = 'Is any family member currently employed by any agency or instrumentality of any national, state or local government?';
  const theirs = bankAnswer(yesNo(family), { fam: { id: 'fam', q: GOV_FAMILY, aliases: [M.normalize(GOV_FAMILY)], notAliases: [], answer: 'No', hints: [] } });
  assert.deepEqual([theirs.answer, theirs.kind], ['No', 'fuzzy']);
});

test('answer integrity: the AI\'s unreviewed saved answer is not evidence of permanent U.S. status', () => {
  const citizen = (auto) => ({ id: 'auto_x', q: 'Are you a U.S. citizen?', aliases: ['are you a us citizen'], answer: 'Yes', auto });
  const base = { work_auth: { id: 'work_auth', q: 'Authorized to work in the US?', answer: 'Yes' } };
  assert.equal(statusFacts({ ...base, auto_x: citizen(true) }).permanent_us, undefined);
  assert.equal(statusFacts({ ...base, auto_x: citizen(false) }).permanent_us, 'yes');
});

test('answer integrity: a sponsorship sentence that fits no option gives way to the saved Yes/No sponsorship answer', () => {
  const q = 'Do you now, or will you in the future, require sponsorship?';
  const sentence = { id: 'long', q: 'Do you require sponsorship, now or in the future, for permanent employment?', aliases: ['do you require sponsorship now or in the future for permanent employment'], notAliases: [], answer: 'I will not require sponsorship now or in the future for employment', hints: [] };
  const short = { id: 'sponsorship', q: 'Require visa sponsorship (now or future)?', aliases: ['require visa sponsorship now or future'], notAliases: [], answer: 'No', hints: [], uses: 3 };
  const a = bankAnswer(yesNo(q), { long: sentence, sponsorship: short });
  assert.deepEqual([a.answer, a.source, a.matched], ['No', 'bank', short.q]);
  // No saved answer that is one of the choices: nothing is filled, and the question is not handed a different topic.
  assert.equal(bankAnswer(yesNo(q), { long: sentence }), null);
  assert.equal(bankAnswer(yesNo(q), { long: sentence, sponsorship: { ...short, auto: true } }), null);
});
