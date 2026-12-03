// Acceptance tests for work item 20261128-repair-uses-other-box-dates (work/20261128-repair-uses-other-box-dates/spec.md).
//
// The bug (application 497, Summit Racing, 2026-11-28): the education entry had no From date in experience.json, so the
// filler rightly left Education 1 "From" empty. The AI repair step then offered the answer bank's "From" (01/2019, a
// job's start date) to the AI as the university's "saved answer", and the owner was told the fix "changes your saved
// answer". Job and school boxes must be repaired only from their own experience.json entry.
//
// These run the generic engine (fillApplication, the same entry point recovery.test.js uses) on a plain job-application
// form with numbered job and school boxes, the way sites such as Buildertrend ("Add a Job") show them. It is not a
// Workday page: Workday behaviour is checked only by the live tests (test/live/acceptance-20261128-...test.js).
// The repair callback stands in for the paid AI (the Anthropic API), which a test can't call for free; the repair step
// itself, the answer bank lookup, the box fill and the recovery report are all the real code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { fillApplication } from '../src/engine.js';
import { M } from '../src/answers.js';

// The answer bank entry from the bug: "From" saved once, for one job (bank id qmw37vxa2xfuz on the owner's machine).
const bankWithJobFrom = () => ({
  ...M.seedBank().entries,
  qmw37vxa2xfuz: { aliases: ['from'], answer: '01/2019', hints: [], id: 'qmw37vxa2xfuz', notAliases: [], options: [], q: 'From', verify: false },
});

// One labelled input. `keep: false` makes the page throw away whatever is typed (a box that "did not stick").
const input = (id, label, { required = true, keep = true, digitsOnly = false } = {}) =>
  `<label for=${id}>${label}</label><input id=${id} ${required ? 'required aria-required=true' : ''}`
  + `${keep ? '' : ` oninput="this.value=''"`}${digitsOnly ? ` oninput="this.value=this.value.replace(/[^0-9]/g,'')"` : ''}><br>`;

// A one-page application: optional questions on top, then the Work Experience and Education sections with one
// numbered box each. Next goes to Review only when every required box is filled.
function form({ top = '', job = true, jobFromKeeps = true, school = true }) {
  return `<h2>My Experience</h2>${top}
    ${job ? `<h2>Work Experience</h2><h3>Work Experience 1</h3>
      ${input('jt', 'Job Title')}${input('jc', 'Company')}${input('jf', 'From', { keep: jobFromKeeps })}` : ''}
    ${school ? `<h2>Education</h2><h3>Education 1</h3>
      ${input('ss', 'School or University')}${input('sd', 'Degree', { required: false })}${input('sf', 'From')}` : ''}
    <p id=err role=alert></p>
    <button onclick="const empty=[...document.querySelectorAll('input[required]')].filter(i=>!i.value);
      if (empty.length) { empty.forEach(i=>i.setAttribute('aria-invalid','true')); err.textContent='Please fill in the required fields.'; }
      else location.href='/done'">Next</button>`;
}

async function run(body, { bank = bankWithJobFrom(), experience, reply = () => ({ action: 'stop' }) }) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('http://test.local/**', (route) => route.fulfill({ contentType: 'text/html', body: route.request().url().endsWith('/done')
      ? '<h2>Review</h2><button>Submit</button>' : body }));
    const packets = [];
    const r = await fillApplication(page, { url: 'http://test.local/form', bank, experience,
      // Stands in for the paid AI (see the note at the top): records what the repair step would send it.
      repair: async (packet) => { packets.push(packet); return reply(packet); } });
    return { r, packets };
  } finally { await browser.close(); }
}

const schoolEntry = (r) => (r.recovery || []).find((e) => e.entry === 'Education 1' && e.question === 'From');

// AC-1 (the bug as the intent reproduces it): bank From = 01/2019, Education 1 "From" has no experience.json value.
test('test_ac1_school_from_missing_in_experience_gets_no_ai_call_and_is_skipped_naming_experience_json', async () => {
  const experience = { jobs: [], education: [{ school: 'Marmara University', degree: "Bachelor's Degree" }] };
  const { r, packets } = await run(form({ job: false }), { experience });
  // The box fill itself is right today: the date is left, "Not in experience.json."
  assert.ok(r.pages.flatMap((p) => p.fields).some((f) => f.question === 'Marmara University: From' && f.status === 'left'),
    'the school box "From" should be left by the box fill');
  assert.equal(r.status, 'needs_human', r.reason);
  const sent = packets.filter((p) => p.question === 'From');
  assert.deepEqual(sent.map((p) => p.original), [],
    'the repair step sent Education 1 "From" to the AI with another box\'s saved answer');
  const e = schoolEntry(r);
  assert.ok(e, `no recovery entry for Education 1 "From": ${JSON.stringify(r.recovery)}`);
  assert.equal(e.eligible, false);
  assert.equal(e.attempts.length, 0);
  assert.match(e.ineligible, /not in experience\.json/i);
  assert.equal(e.ineligible, 'not in experience.json; only you can fill it');
});

// AC-2: Work Experience 1 "From" is in experience.json (03/2021) but the page did not keep it. The repair still runs,
// and the value it starts from is that job's own date, not the bank's 01/2019.
test('test_ac2_job_from_that_did_not_stick_is_repaired_from_its_own_experience_value', async () => {
  const experience = { jobs: [{ title: 'Software Engineer', company: 'Acme Robotics', current: true, from: '03/2021' }], education: [] };
  const { packets } = await run(form({ school: false, jobFromKeeps: false }), { experience });
  const sent = packets.filter((p) => p.question === 'From');
  assert.ok(sent.length >= 1, 'the repair step should still run for a job box value that did not stick');
  for (const p of sent) assert.equal(p.original, '03/2021', 'the repair started from another box\'s or the bank\'s "From"');
});

// AC-3: a field outside the job and school boxes (the pay question above the sections, on the same page) still starts
// its repair from the answer bank, as before. This guards the change against reaching too far, so it already passes.
test('test_ac3_field_outside_boxes_still_takes_its_original_from_the_bank', async () => {
  const bank = bankWithJobFrom(); bank.salary.answer = '101000-120000';
  const experience = { jobs: [{ title: 'Software Engineer', company: 'Acme Robotics', current: true, from: '03/2021' }], education: [] };
  // The site keeps digits only, so the saved range "101000-120000" does not stick and goes to repair.
  const top = input('pay', 'What is your desired annual salary?', { digitsOnly: true });
  const { packets } = await run(form({ top, school: false }), { bank, experience });
  const pay = packets.filter((p) => /desired annual salary/i.test(p.question));
  assert.ok(pay.length >= 1, 'the pay question should be sent to the repair step');
  assert.equal(pay[0].original, '101000-120000');
});

// AC-4: the owner's needs-human line for the AC-1 field says the value is missing from experience.json, never that
// the AI "changes your saved answer". The stand-in AI answers as it did on Summit Racing ("2019" for "01/2019").
test('test_ac4_needs_human_message_for_missing_school_date_does_not_say_changes_your_saved_answer', async () => {
  const experience = { jobs: [], education: [{ school: 'Marmara University', degree: "Bachelor's Degree" }] };
  const { r } = await run(form({ job: false }), { experience,
    reply: (packet) => ({ action: 'fill', target: packet.target, value: packet.question === 'From' ? '2019' : packet.original }) });
  assert.equal(r.status, 'needs_human', r.reason);
  const line = (r.needsYou || []).find((n) => n.entry === 'Education 1' && n.question === 'From');
  assert.ok(line, `no needs-you line for Education 1 "From": ${JSON.stringify(r.needsYou)}`);
  assert.doesNotMatch(line.todo, /changes your saved answer/i);
  assert.match(line.todo, /not in experience\.json/i);
});
