// The page-by-page filler against a mock Workday site on localhost. No real site is opened; the AI is a fake.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { M } from '../src/answers.js';
import { fillApplication, signInWith, applyManuallyUrl } from '../src/engine.js';
import { stepPage, startMock } from '../mock/mock-workday.js';

const resume = join(mkdtempSync(join(tmpdir(), 'sf-')), 'Testy_Resume.pdf');
writeFileSync(resume, '%PDF-1.4 test');

function testBank({ consent = true } = {}) {
  const bank = M.seedBank().entries;
  const answers = { first_name: 'Testy', last_name: 'Tester', full_name: 'Testy Tester', email: 'testy@example.com', phone: '5555550123',
    city: 'Springfield', state: 'CA', address: '1 Test St', zip: '90000', linkedin: 'https://linkedin.com/in/testy',
    work_auth: 'Yes', sponsorship: 'No', salary: '150000', how_heard: 'Indeed', preferred_name: 'Testy' };
  for (const [id, a] of Object.entries(answers)) if (bank[id]) bank[id].answer = a;
  if (consent) {
    const q = 'Yes, I have read and consent to the terms and conditions';
    bank.l_consent = { id: 'l_consent', q, aliases: [M.normalize(q)], notAliases: [], answer: 'Yes', hints: [], verify: false, options: [], uses: 1 };
  }
  // Workday's disability boxes, saved one by one the way the extension saves them.
  const no = 'No, I do not have a disability and have not had one in the past';
  bank.l_no_disability = { id: 'l_no_disability', q: no, aliases: [M.normalize(no)], notAliases: [], answer: 'Yes', hints: [], verify: false, options: [], uses: 3 };
  return bank;
}

const asked = [];
const fakeAi = async (questions) => {
  asked.push(...questions);
  const out = {};
  for (const q of questions) {
    if (/worked for acme/i.test(q.question)) out[q.id] = { status: 'answered', answer: 'No' };
    else if (/why are you interested/i.test(q.question)) out[q.id] = { status: 'answered', answer: 'I build .NET services like the ones this team runs.' };
    else out[q.id] = { status: 'unknown', reason: 'Not in the resume.' };
  }
  return out;
};

let browser, mock;
before(async () => {
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); });

async function run(path, opts = {}) {
  mock = await startMock();
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    // lockedLocation: every job's (optional) Location box refuses typing, the way a broken widget would.
    if (opts.lockedLocation) await page.route('**/step/1', async route => route.fulfill({ contentType: 'text/html', body: stepPage(1) + `<script>new MutationObserver(()=>document.querySelectorAll('[id$="-location"]').forEach(e=>e.readOnly=true)).observe(document.body,{childList:true,subtree:true})</script>` }));
    // stubbornTitle: job 1's title box throws away its first four blurs (two fills), so the normal fill fails.
    if (opts.stubbornTitle) await page.route('**/step/1', route => route.fulfill({ contentType: 'text/html', body: stepPage(1) + `<script>window.__wipes = 0; new MutationObserver(() => { const t = document.getElementById('work-1-title'); if (t && !t.dataset.stubborn) { t.dataset.stubborn = 1; t.addEventListener('blur', () => { if (window.__wipes < 4) { window.__wipes++; setTimeout(() => { t.value = ''; }, 50); } }); } }).observe(document.body, { childList: true, subtree: true })</script>` }));
    if (opts.ethnicityBoxes) await page.route('**/step/3', route => route.fulfill({ contentType: 'text/html', body: stepPage(3, { ethnicityBoxes: true }) }));
    if (opts.reactChecks) await page.route('**/step/4', route => route.fulfill({ contentType: 'text/html', body: stepPage(4, { reactChecks: true }) }));
    if (opts.savedHistory) await page.route('**/step/1', route => route.fulfill({ contentType: 'text/html', body: stepPage(1).replace('<h3>Work Experience</h3>', '<h3>Add a Job</h3>') + `<script>addWork();addWork();document.getElementById('work-1-title').value='Old title';document.getElementById('work-1-company').value='Old employer';document.getElementById('work-2-current').checked=true;</script>` }));
    // routes: a page of the mock replaced for one test, { glob: (stepPage) => html }.
    for (const [glob, html] of Object.entries(opts.routes || {})) await page.route(glob, (route) => route.fulfill({ contentType: 'text/html', body: html(stepPage) }));
    const r = await fillApplication(page, { url: mock.base + path, bank: testBank(), ai: fakeAi, resume, ...opts });
    return { r, log: mock.log };
  } finally {
    await ctx.close();
    mock.server.close();
  }
}

test('a guest Workday application is filled page by page and stops at Review without submitting', async () => {
  const { r, log } = await run('/job');
  assert.equal(r.status, 'ready', `${r.reason}\n${JSON.stringify(r.pages, null, 1)}`);
  assert.equal(log.submitted, 0, 'nothing was submitted');
  assert.equal(r.pages.at(-1).step, 'Review', "it stopped on Review, whose Submit button shares the Next button's id (as on Workday)");
  const [info, exp, qs, vol, self] = log.steps;
  assert.equal(info.source, 'Indeed', 'Indeed is found inside the Job Sites category');
  assert.equal(info.previousWorker, 'No');
  assert.deepEqual([info.firstName, info.lastName, info.email, info.phoneNumber, info.city], ['Testy', 'Tester', 'testy@example.com', '5555550123', 'Springfield']);
  assert.equal(info.countryRegion, 'California');
  assert.equal(info.country, 'United States of America', 'a preset value is left as it is');
  assert.equal(info.middleName, '', 'an optional field the bank has no answer for stays empty');
  assert.equal(info.preferredCheck, false, 'a box is ticked only for its own question, not a look-alike ("Preferred name")');
  assert.ok(!asked.some((q) => /middle name/i.test(q.question)), 'optional questions are not sent to the AI');
  assert.equal(exp.resume, 'Testy_Resume.pdf');
  assert.equal(exp.linkedin, 'https://www.linkedin.com/in/testy', 'the saved LinkedIn address, normalized (dd8e8e1)');
  assert.deepEqual([qs.auth, qs.sponsor, qs.salary], ['Yes', 'No', '150000']);
  assert.equal(qs.heard2, 'Career Site', 'a list without Indeed gets the closest true answer');
  assert.match(qs.why, /\.NET services/);
  assert.equal(qs.ssn, '', 'a Social Security Number is never filled');
  assert.ok(!asked.some((q) => /social security/i.test(q.question)), 'and never sent to the AI');
  assert.match(vol.gender, /do not wish/);
  assert.match(vol.veteran, /do not wish/);
  assert.equal(vol.consent, true);
  assert.equal(vol.ack, 'I acknowledge', 'a required consent with no bank answer is accepted');
  assert.equal(vol.fired, undefined, 'a question about what you did is never "accepted", even if it says "policy"');
  assert.ok(!asked.some((q) => /acknowledge|consent/i.test(q.question)), 'consents are not sent to the AI');
  assert.equal(self.sdName, 'Testy Tester');
  assert.match(self.sdDate, /^\d\d\/\d\d\/\d{4}$/);
  assert.equal(self.disability, 'No, I do not have a disability and have not had one in the past', 'only the box saved as Yes is ticked, never "Yes, I have a disability"');
  assert.equal(log.errors.length, 0, 'Next never hit a missing required field');
  assert.ok(r.pages.flatMap((p) => p.fields).some((f) => f.source === 'ai-guess'));
});

test('with submit turned on it sends the application and sees the confirmation', async () => {
  const { r, log } = await run('/job', { submit: true });
  assert.equal(r.status, 'submitted', r.reason);
  assert.equal(log.submitted, 1);
});

test('an Auto batch submit is recorded with the app first, once, right before Submit', async () => {
  let calls = 0;
  let submittedWhenCalled = null;
  const { r, log } = await run('/job', { submit: true, beforeSubmit: () => { calls++; submittedWhenCalled = mock.log.submitted; return true; } });
  assert.equal(r.status, 'submitted', r.reason);
  assert.equal(calls, 1);
  assert.equal(submittedWhenCalled, 0, 'the app was told before the click');
  assert.equal(log.submitted, 1);
});

test('if the app cannot record the submit, nothing is sent', async () => {
  for (const beforeSubmit of [() => false, () => { throw new Error('server down'); }, async () => { throw new Error('timeout'); }]) {
    const { r, log } = await run('/job', { submit: true, beforeSubmit });
    assert.equal(r.status, 'needs_human');
    assert.match(r.reason, /could not record the submit/);
    assert.equal(log.submitted, 0);
  }
});

test('experience configuration does not suppress disclosure fields when employment wording appears', async () => {
  const { r, log } = await run('/job', { experience: { jobs: [], education: [] } });
  assert.equal(r.status, 'ready', r.reason + JSON.stringify(r.pages.flatMap(p => p.fields).filter(f => f.status === 'failed')));
  assert.equal(log.submitted, 0);
  assert.match(log.steps[3].gender, /do not wish/);
  assert.equal(log.steps[3].consent, true);
});

test('without the AI, a question the bank cannot answer stops that page for you', async () => {
  const { r, log } = await run('/job', { ai: null });
  assert.equal(r.status, 'needs_human');
  assert.match(r.reason, /My Information.*worked for Acme/);
  assert.equal(log.steps.length, 0, 'Next was not pressed with a blank required field');
});

test('a required consent box the bank has no answer for is ticked, since leaving it ends the application', async () => {
  const { r, log } = await run('/job', { bank: testBank({ consent: false }) });
  assert.equal(r.status, 'ready', r.reason + JSON.stringify(r.pages.flatMap(p => p.fields).filter(f => f.status === 'failed')));
  assert.equal(log.steps[3].consent, true);
  assert.ok(r.pages.flatMap((p) => p.fields).some((f) => f.source === 'accept' && /consent to the terms/.test(f.question)));
});

test('a closed job is reported and nothing is filled', async () => {
  const { r } = await run('/closed');
  assert.equal(r.status, 'closed');
});

test('a sign-in page is handed to the sign-in step, then the form is filled', async () => {
  const { r, log } = await run('/job-account', { signIn: (page, state) => signInWith(page, state, 'testy@example.com', 'Test-Only-Pa55!') });
  assert.equal(r.status, 'ready', r.reason + JSON.stringify(r.pages.flatMap(p => p.fields).filter(f => f.status === 'failed')));
  assert.deepEqual(log.signins, [{ e: 'testy@example.com', p: 'Test-Only-Pa55!' }]);
});

test("Workday's Create Account step (inside the step bar) goes to sign-in, not to the form filler", async () => {
  const t = Date.now();
  const { r, log } = await run('/job-wdaccount', { signIn: (page, state) => signInWith(page, state, 'testy@example.com', 'Test-Only-Pa55!') });
  assert.equal(r.status, 'ready', r.reason + JSON.stringify(r.pages.flatMap(p => p.fields).filter(f => f.status === 'failed')));
  assert.deepEqual(log.signins, [{ e: 'testy@example.com', p: 'Test-Only-Pa55!' }]);
  assert.ok(!r.pages.some((p) => /create account/i.test(p.step)), 'the account step is not filled as a form page');
  // Catches a field hanging for Playwright's 30 seconds; checking each fill adds a few seconds to the whole run.
  assert.ok(Date.now() - t < 75000);
});

test('an account Workday wants verified first is reported as such, not as a failed sign-in', async () => {
  const { r, log } = await run('/wdaccount?unverified=1', { signIn: async (page, state) => {
    const got = await signInWith(page, state, 'testy@example.com', 'Test-Only-Pa55!');
    assert.equal(got.verify, true, got.reason);
    return { ok: false, reason: got.reason };
  } });
  assert.equal(r.status, 'needs_human');
  assert.match(r.reason, /verified by email/);
  assert.equal(log.signins.length, 0);
});

test('an account verification redirect resumes the application flow', async () => {
  const { r, log } = await run('/wdaccount?unverified=1', { signIn: async (page) => {
    await page.goto(new URL('/job', page.url()).href);
    return { resume: true };
  } });
  assert.equal(r.status, 'ready', r.reason);
  assert.equal(log.signins.length, 0);
});

test("Workday's 'Something went wrong, please refresh' page is reloaded, then filled", async () => {
  const { r, log } = await run('/oops-step');
  assert.equal(r.status, 'ready', r.reason + JSON.stringify(r.pages.flatMap(p => p.fields).filter(f => f.status === 'failed')));
  assert.equal(log.oops, 2);
});

test('Work Experience and Education are added from experience.json, one Add per job and school', async () => {
  const experience = {
    jobs: [
      { title: 'Senior Software Engineer', company: 'Acme', location: 'Remote', from: '07/2023', current: true, description: 'Built things.' },
      { title: 'Developer', company: 'Beta Co', location: 'Chicago, IL', from: '02/2022', to: '07/2023', description: 'Built more things.' },
    ],
    education: [{ school: 'Test University', degree: "Bachelor's", field: 'Computer Science' }],
  };
  const { r, log } = await run('/job', { experience });
  assert.equal(r.status, 'ready', r.reason + JSON.stringify(r.pages.flatMap(p => p.fields).filter(f => f.status === 'failed')));
  const v = log.steps[1];
  assert.equal(v['work-1-title'], 'Senior Software Engineer');
  assert.equal(v['work-1-company'], 'Acme');
  assert.equal(v['work-1-current'], true);
  assert.equal(v['work-1-from'], '07/2023');
  assert.equal(v['work-1-to'], '');
  assert.equal(v['work-2-company'], 'Beta Co');
  assert.equal(v['work-2-to'], '07/2023');
  assert.equal(v['work-2-desc'], 'Built more things.');
  assert.equal(v['edu-1-school'], 'Test University');
  assert.equal(v['edu-1-degree'], "Bachelor's Degree");
  assert.equal(v['edu-1-field'], 'Computer Science');
  assert.equal(v['work-3-title'], undefined);
});

test("an 'Add a Job' section that already shows an empty box gets the first job there, then Add for the rest", async () => {
  const experience = { jobs: [
    { title: 'Senior Software Engineer', company: 'Acme', location: 'Remote', from: '07/2023', current: true, description: 'Built things.' },
    { title: 'Developer', company: 'Beta Co', location: 'Chicago, IL', from: '02/2022', to: '07/2023', description: 'Built more things.' },
  ], education: [{ school: 'Test University', degree: "Bachelor's", field: 'Computer Science' }] };
  const { r, log } = await run('/job-b', { experience });
  assert.equal(r.status, 'ready', r.reason + JSON.stringify(r.pages.flatMap(p => p.fields).filter(f => f.status === 'failed')));
  const v = log.steps[1];
  assert.equal(v['work-1-title'], 'Senior Software Engineer');
  assert.equal(v['work-1-company'], 'Acme');
  assert.equal(v['work-1-from'], '07/2023');
  assert.equal(v['work-1-current'], true);
  assert.equal(v['work-2-title'], 'Developer'); // not written over job 1 after its box was redrawn
  assert.equal(v['work-2-company'], 'Beta Co');
  assert.equal(v['work-2-current'], false);
  assert.equal(v['work-2-to'], '07/2023');
  assert.equal(v['work-3-title'], undefined);
  assert.equal(v['edu-1-school'], 'Test University');
});

test('the resume made on the job page (tailored) is the one uploaded', async () => {
  const tailored = join(mkdtempSync(join(tmpdir(), 'sf-')), 'Testy_Tester_Resume.pdf');
  writeFileSync(tailored, '%PDF-1.4 tailored');
  let seen = '';
  const { r, log } = await run('/job', { onJobPage: async (state) => { seen = state.body; return tailored; } });
  assert.equal(r.status, 'ready', r.reason + JSON.stringify(r.pages.flatMap(p => p.fields).filter(f => f.status === 'failed')));
  assert.match(seen, /Senior Engineer/);
  assert.equal(log.steps[1].resume, 'Testy_Tester_Resume.pdf');
});

test("a job the skip rules rule out (citizenship, clearance) stops before filling", async () => {
  const { r, log } = await run('/job', { jobCheck: async (qs) => (qs.some((q) => /worked for acme/i.test(q)) ? 'Asks about something you skip' : null) });
  assert.equal(r.status, 'skipped');
  assert.equal(log.steps.length, 0);
});

test('saved Add a Job history is refreshed and missing latest entries are added', async () => {
  const experience = { jobs: [
    { title: 'Senior Engineer', company: 'Current Co', from: '07/2023', current: true, description: 'Latest work' },
    { title: 'Developer', company: 'Previous Co', from: '02/2022', to: '07/2023', description: 'Previous work' },
    { title: 'Engineer', company: 'Earlier Co', from: '02/2021', to: '02/2022' },
  ] };
  const { r, log } = await run('/step/1', { experience, savedHistory: true });
  assert.equal(r.status, 'ready', r.reason + JSON.stringify(r.pages.flatMap(p => p.fields).filter(f => f.status === 'failed')));
  assert.equal(log.steps[1]['work-1-company'], 'Current Co');
  assert.equal(log.steps[1]['work-1-desc'], 'Latest work');
  assert.equal(log.steps[1]['work-1-current'], true);
  assert.equal(log.steps[1]['work-2-current'], false);
  assert.equal(log.steps[1]['work-2-to'], '07/2023');
  assert.equal(log.steps[1]['work-3-company'], 'Earlier Co');
  assert.equal(log.steps[1]['work-4-title'], undefined);
  assert.equal(log.submitted, 0);
});

test('extra saved history stops for review instead of claiming the application is ready', async () => {
  const { r, log } = await run('/step/1', { savedHistory: true, experience: { jobs: [{ title: 'Engineer', company: 'Current Co', from: '07/2023', current: true }] } });
  assert.equal(r.status, 'needs_human');
  assert.match(r.reason, /reconcile/);
  assert.equal(log.submitted, 0);
  assert.equal(log.steps[1], undefined);
});

test("an optional job field that won't fill is left in the report; the run goes on", async () => {
  const experience = { jobs: [
    { title: 'Senior Software Engineer', company: 'Acme', location: 'Remote', from: '07/2023', current: true },
    { title: 'Developer', company: 'Beta Co', location: 'Chicago, IL', from: '02/2022', to: '07/2023' },
  ] };
  const { r, log } = await run('/step/1', { experience, lockedLocation: true });
  assert.equal(r.status, 'ready', r.reason);
  const failed = r.pages.flatMap((p) => p.fields).filter((f) => f.status === 'failed');
  assert.ok(failed.length && failed.every((f) => /Location/.test(f.question) && !f.required), JSON.stringify(failed));
  assert.equal(log.steps[1]['work-1-current'], true);
  assert.equal(log.steps[1]['work-2-company'], 'Beta Co');
  assert.equal(log.submitted, 0);
});

test('skills come from experience.json: each typed and taken only when the site offers it by name', async () => {
  const experience = {
    jobs: [{ title: 'Senior Software Engineer', company: 'Acme', from: '07/2023', current: true }],
    // On the test site Enter takes the top result: "Java" gets "JavaScript", which must be taken back out.
    skills: ['Python', 'C#', '.NET', 'React', 'Kubernetes', 'AWS', 'C#', 'Java'],
  };
  const { r, log } = await run('/job', { experience });
  assert.equal(r.status, 'ready', r.reason);
  assert.deepEqual(log.steps[1].skills.split(';').sort(), ['.NET', 'Amazon Web Services (AWS)', 'C# Programming', 'Python', 'React.js'].sort());
  const row = r.pages.flatMap((p) => p.fields).find((f) => f.question === 'Type to Add Skills');
  assert.equal(row.status, 'filled');
  assert.match(row.reason, /Kubernetes/);
  assert.match(row.reason, /Java\b/);
});

test('skills the job posting mentions go first; a skill only matches an offered one by name', async () => {
  const { skillsForJob, skillFits } = await import('../src/engine.js');
  assert.deepEqual(skillsForJob(['Python', 'C#', '.NET', 'React', 'Java'], 'We use C# and .NET with React.js; no Java required? JavaScript yes', 3), ['C#', '.NET', 'React']);
  assert.deepEqual(skillsForJob(['Python', 'Go'], 'Golang only'), ['Python', 'Go']);
  assert.ok(skillFits('React.js', 'React') && skillFits('Amazon Web Services (AWS)', 'AWS') && skillFits('C#', 'c#'));
  assert.ok(skillFits('REST APIs', 'REST API') && skillFits('Docker (Software)', 'Docker') && skillFits('Node.js', 'Node.js'));
  assert.ok(!skillFits('C', 'C#') && !skillFits('C#', 'C') && !skillFits('JavaScript', 'Java') && !skillFits('ASP.NET Core', '.NET'));
  assert.ok(skillFits('C Sharp (Programming Language)', 'C#') && skillFits('C# Programming', 'C#') && skillFits('Python (Programming Language)', 'Python'));
  assert.ok(skillFits('PostgreSQL', 'Postgres') && skillFits('.NET Framework', '.NET') && skillFits('Go (Programming Language)', 'Go'));
  assert.ok(!skillFits('C++ (Programming Language)', 'C#') && !skillFits('C (Programming Language)', 'C#') && !skillFits('C# Unit Testing', 'C#'));
  assert.ok(!skillFits('SQL Server Reporting Services', 'SQL Server') && !skillFits('Microsoft SQL Server', 'SQL'));
});

test("the job's tech stack goes into Skills first, with the tailored resume", async () => {
  const { skillsForJob } = await import('../src/engine.js');
  assert.deepEqual(skillsForJob(['Python', 'C#', 'React'], 'React shop', 4, ['Go', 'React.js', 'C#']), ['Go', 'React.js', 'C#', 'Python']);
  const tailored = join(mkdtempSync(join(tmpdir(), 'sf-')), 'Testy_Tester_Resume.pdf');
  writeFileSync(tailored, '%PDF-1.4 tailored');
  const experience = { jobs: [{ title: 'Senior Software Engineer', company: 'Acme', from: '07/2023', current: true }], skills: ['Python'] };
  const { r, log } = await run('/job', { experience, onJobPage: async () => ({ resume: tailored, techStack: ['JavaScript', 'SQL', 'Kubernetes'] }) });
  assert.equal(r.status, 'ready', r.reason);
  assert.deepEqual(log.steps[1].skills.split(';'), ['JavaScript', 'SQL', 'Python']);
  assert.equal(log.steps[1].resume, 'Testy_Tester_Resume.pdf');
});

test("Slate's Self Identify: a disability box React ticks a moment late is ticked once, and checked", async () => {
  const { r, log } = await run('/job', { reactChecks: true });
  assert.equal(r.status, 'ready', r.reason);
  assert.equal(log.steps[4].disability, 'No, I do not have a disability and have not had one in the past');
});

test("Alkami's ethnicity boxes: the question is read from the field's legend, and a saved decline ticks the decline box", async () => {
  const { r, log } = await run('/job', { ethnicityBoxes: true });
  assert.equal(r.status, 'ready', r.reason);
  assert.equal(log.steps[3].ethnicity, 'I do not wish to answer. (United States of America)');
  const row = r.pages.flatMap((p) => p.fields).find((f) => /ethnicit/i.test(f.question));
  assert.match(row.question, /^Please select the ethnicity/);
});

test('a box the page never keeps gets 3 AI tries, is emptied, and stops the run for you', async () => {
  const asked = [];
  const lines = [];
  // The salary box changes whatever is put in it (as MSK's digits-only pay box turned "90000-200000" into 90000200000).
  const mangle = `<script>new MutationObserver(() => { const s = document.getElementById('salary'); if (s && !s.dataset.mangle) { s.dataset.mangle = 1; s.addEventListener('blur', () => setTimeout(() => { if (s.value) s.value = s.value + '9'; }, 30)); } }).observe(document.body, { childList: true, subtree: true })</script>`;
  const { r, log } = await run('/job', {
    log: (t) => lines.push(t),
    repair: async (p) => {
      if (/salary/i.test(p.question)) { asked.push(p.history.length); return { action: 'fill', target: p.target, value: ['150000', '150,000', '150000.00'][asked.length - 1] || '150000', reason: 'the saved amount' }; }
      return { action: 'fill', target: p.target, value: p.original, reason: 'saved' };
    },
    routes: { '**/step/2': (stepPage) => stepPage(2) + mangle },
  });
  assert.equal(asked.length, 3, `the AI was asked ${asked.length} times`);
  assert.equal(r.status, 'needs_human');
  assert.match(r.reason, /salary expectations/);
  assert.ok(lines.some((t) => /^Cleared "What are your salary expectations\?"/.test(t)), lines.join('\n'));
  assert.equal(log.steps[2], undefined, 'Next was not pressed with the wrong value');
});

test('a year-first date from the AI (2026-11-30) goes into a Workday date box as 11/30/2026 (Streamline)', async () => {
  const box = `<div data-automation-id="formField-startDate"><fieldset><legend><label id="startDate-l"><span>What is your desired start date?<abbr>*</abbr></span></label></legend>
  <div id="startDate" name="startDate" role="group" data-automation-id="dateInputWrapper" aria-required="true">${['Month', 'Day', 'Year'].map((p) => `<input role="spinbutton" aria-label="${p}" data-automation-id="dateSection${p}-input" aria-required="true" size="4" value="">`).join('/')}</div></fieldset></div>`;
  const ai = async (questions) => {
    const out = await fakeAi(questions);
    for (const q of questions) if (/desired start date/i.test(q.question)) out[q.id] = { status: 'answered', answer: '2026-11-30' };
    return out;
  };
  const { r, log } = await run('/job', { ai, routes: { '**/step/2': (stepPage) => stepPage(2).replace('<div data-automation-id="formField-salary">', box + '<div data-automation-id="formField-salary">') } });
  assert.equal(r.status, 'ready', r.reason);
  assert.equal(log.steps[2].startDate, '11/30/2026');
});

test("a job field the AI repairs clears that job field's failure, and the run goes on", async () => {
  const experience = { jobs: [{ title: 'Senior Engineer', company: 'Acme', from: '07/2023', current: true }] };
  const asked = [];
  const { r, log } = await run('/job', { experience, stubbornTitle: true, repair: async (p) => { asked.push(p.question); return { action: 'set', target: p.target, value: 'Senior Engineer', reason: 'same title' }; } });
  assert.equal(r.status, 'ready', r.reason + JSON.stringify(r.pages.flatMap((p) => p.fields).filter((f) => f.status !== 'filled')));
  assert.ok(asked.some((q) => /Job Title/.test(q)), JSON.stringify(asked));
  assert.equal(log.steps[1]['work-1-title'], 'Senior Engineer');
});

for (const mode of ['off', 'valid', 'missing', 'no progress']) test(`CCC-style sign-in chooser: ${mode}`, async () => {
  const page = await browser.newPage();
  try {
    await page.route('http://test.local/**', (route) => route.fulfill({ contentType: 'text/html', body: `
      <div data-automation-id="progressBarActiveStep"><label>step 1 of 6</label><label>Create Account/Sign In</label></div>
      <h2>Sign In</h2>
      <button onclick="window.provider = 'apple'">Sign in with Apple</button>
      <button onclick="window.provider = 'google'">Sign in with Google</button>
      <button onclick="window.provider = 'email'; ${mode === 'no progress' ? '' : "setTimeout(() => document.querySelector('form').hidden = false, 1200)"}">Sign in with email</button>
      <form hidden><label>Email<input type="email"></label><label>Password<input type="password"></label>
        <button type="button">Sign In</button></form>` }));
    let signInCalls = 0;
    let asked = 0;
    const repair = mode === 'off' ? null : async ({ kind, controls }) => {
      assert.equal(kind, 'navigation');
      asked++;
      const email = controls.find((control) => control.label === 'Sign in with email');
      assert.ok(email.allowed);
      assert.ok(controls.filter((control) => control.allowed).every((control) => control.id === email.id));
      return asked > 1 ? { action: 'stop' } : { action: 'click', target: mode === 'missing' ? 'missing' : email.id };
    };
    const result = await fillApplication(page, { url: 'http://test.local/apply', submit: true, repair, signIn: async (_page, state) => {
      signInCalls++;
      assert.equal(state.passwords.length, 1);
      return { ok: false, reason: 'Reached existing sign-in handler' };
    } });
    assert.equal(result.status, 'needs_human');
    assert.match(result.reason, { off: /no Next button found/i, valid: /Reached existing sign-in handler/,
      missing: /could not use/, 'no progress': /no supported action/ }[mode]);
    assert.equal(signInCalls, mode === 'valid' ? 1 : 0);
    assert.equal(asked, { off: 0, valid: 1, missing: 1, 'no progress': 2 }[mode]);
    assert.equal(await page.evaluate(() => window.provider ?? null), ['valid', 'no progress'].includes(mode) ? 'email' : null);
  } finally { await page.close(); }
});

for (const mode of ['ready', 'stale', 'repeated wait', 'retry search', 'stop once found']) test(`AI recovers an unfamiliar multi-select: ${mode}`, async () => {
  const page = await browser.newPage();
  try {
    await page.route('http://test.local/**', (route) => route.fulfill({ contentType: 'text/html', body: `
      <div data-automation-id="progressBarActiveStep"><label>step 1 of 2</label><label>Candidate workspace</label></div>
      <button type="button" aria-expanded="false" aria-controls="outer" onclick="this.setAttribute('aria-expanded','true'); outer.hidden=false">Candidate workspace</button>
      <div id="outer" hidden>
        <button type="button" aria-expanded="false" aria-controls="inner" onclick="this.setAttribute('aria-expanded','true'); inner.hidden=false">Draft routing</button>
        <div id="inner" hidden>
          <label for="regions">Eligible regions</label>
          <input id="regions" role="combobox" aria-controls="choices" required oninput="searchRegions(this.value)" onclick="choices.hidden=false">
          <button onclick="advance(this)">Next</button>
        </div>
      </div>
      <div id="choices" role="listbox" aria-multiselectable="true" hidden>
        <div role="option" aria-selected="false" onclick="this.setAttribute('aria-selected','true')">West</div>
        <div role="option" aria-selected="false" onclick="this.setAttribute('aria-selected','true')">East</div>
        <div role="option">Stale result</div>
      </div>
      <button id="submitControl" type="submit" hidden onclick="window.unexpected=true">Submit</button>
      <button type="submit" onclick="window.unexpected=true">Send now</button>
      <script>
        let eastSearches = 0;
        function searchRegions(value) {
          if (value === 'East') eastSearches++;
          const options = [...choices.children];
          options.forEach(option => option.hidden = option.textContent !== 'Stale result');
          if ('${mode}' === 'retry search' && value === 'East' && eastSearches === 1) return;
          setTimeout(() => {
            if (regions.value === value) options.forEach(option => option.hidden = option.textContent !== value);
          }, value === 'East' ? ${mode === 'repeated wait' ? 30000 : mode === 'retry search' ? 500 : 3700} : 500);
        }
        function advance(button) {
          if (choices.querySelectorAll('[aria-selected=true]').length !== 2) return;
          document.querySelectorAll('label')[0].textContent='step 2 of 2';
          document.querySelectorAll('label')[1].textContent='Review';
          inner.hidden=true; choices.hidden=true; submitControl.hidden=false;
        }
      </script>` }));
    const asked = [];
    const question = 'Eligible regions';
    const bank = { regions: { q: question, aliases: [M.normalize(question)], answer: 'West; East' } };
    const result = await fillApplication(page, { url: 'http://test.local/apply', bank, repair: async ({ question, controls, history, searchTarget }) => {
      const available = controls.filter((control) => control.allowed);
      if (question === 'Eligible regions') {
        asked.push(question);
        if (mode === 'stale' && available.length) {
          await page.evaluate(() => {
            const east = [...document.querySelectorAll('[role=option]')].find((option) => option.textContent === 'East');
            east.replaceWith(east.cloneNode(true));
            document.querySelector('[role=option]:last-child').dataset.sf = east.dataset.sf;
            document.querySelectorAll('[role=option]')[1].removeAttribute('data-sf');
          });
        }
        if (mode === 'retry search' && !available.length) return { action: 'search', target: searchTarget, value: 'Not a saved answer' };
        // The wait brought East onto the list; a stop now must not throw that match away.
        if (mode === 'stop once found' && available.length) return { action: 'stop', target: '', value: '', reason: 'done' };
        return available.length ? { action: 'click', target: available[0].id } : { action: 'wait' };
      }
      assert.deepEqual(available.map((control) => control.label), [asked.length ? 'Draft routing' : 'Candidate workspace']);
      if (asked.length) assert.equal(history[0].outcome, 'visible controls changed');
      asked.push(available[0].label);
      return { action: 'click', target: available[0].id };
    } });
    assert.equal(result.status, ['ready', 'retry search', 'stop once found'].includes(mode) ? 'ready' : 'needs_human', result.reason);
    if (mode === 'stale') assert.match(result.reason, /changed before it could be selected/i);
    if (mode === 'repeated wait') assert.match(result.reason, /East/i);
    assert.deepEqual(asked, ['Candidate workspace', 'Draft routing', question, question]);
    assert.equal(await page.evaluate(() => window.unexpected), undefined);
  } finally { await page.close(); }
});

// WellSky, ServiceTitan (Nov 13): after Create Account, Workday showed its sign-in chooser on a page with no step bar.
test('a sign-in chooser outside the step bar opens the email form, never Google or LinkedIn', async () => {
  const page = await browser.newPage();
  try {
    await page.route('http://test.local/**', (route) => route.fulfill({ contentType: 'text/html', body: `
      <h2>Sign In</h2>
      <button onclick="window.provider = 'google'">Sign in with Google</button>
      <button onclick="window.provider = 'linkedin'">Sign in with LinkedIn</button>
      <button onclick="window.provider = 'email'; document.querySelector('form').hidden = false">Sign in with email</button>
      <form hidden><label>Email<input type="email"></label><label>Password<input type="password"></label>
        <button type="button">Sign In</button></form>` }));
    let signInCalls = 0;
    const repair = async ({ controls }) => {
      const email = controls.find((control) => control.label === 'Sign in with email');
      assert.ok(controls.filter((control) => control.allowed).every((control) => control.id === email.id));
      return { action: 'click', target: email.id };
    };
    const result = await fillApplication(page, { url: 'http://test.local/apply', repair, signIn: async () => { signInCalls++; return { ok: false, reason: 'Reached the sign-in handler' }; } });
    assert.match(result.reason, /Reached the sign-in handler/);
    assert.equal(signInCalls, 1);
    assert.equal(await page.evaluate(() => window.provider), 'email');
  } finally { await page.close(); }
});

// Humana, Abbott, Dimensional (Nov 13): Workday's full-page "An error occurred." on opening the job, gone on reload.
test("Workday's 'An error occurred' page is reloaded instead of ending the job", async () => {
  const page = await browser.newPage();
  try {
    let loads = 0;
    await page.route('http://test.local/**', (route) => route.fulfill({ contentType: 'text/html', body: ++loads === 1
      ? '<h1>An error occurred.</h1><p>Please contact Workday Support if the problem persists.</p><p>Support ID: x</p>'
      : '<div data-automation-id="progressBarActiveStep"><label>step 1 of 1</label><label>Review</label></div><button onclick="window.sent=1">Submit</button>' }));
    const result = await fillApplication(page, { url: 'http://test.local/apply' });
    assert.equal(result.status, 'ready', result.reason);
    assert.equal(loads, 2);
    assert.equal(await page.evaluate(() => window.sent ?? 0), 0);
  } finally { await page.close(); }
});

// Nov 17: Workday's Apply menu never opened (hidden Chrome window), so 14 jobs in a row clicked Apply for 6 minutes.
test("Workday's Apply Manually address comes from the posting's address", () => {
  const job = 'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/Remote-USA/Senior-Engineer_R123';
  assert.equal(applyManuallyUrl(job), `${job}/apply/applyManually`);
  assert.equal(applyManuallyUrl(`${job}/?source=LinkedIn`), `${job}/apply/applyManually?source=LinkedIn`);
  assert.equal(applyManuallyUrl(`${job}/apply/applyManually`), null);
  assert.equal(applyManuallyUrl('https://acme.wd5.myworkdayjobs.com/en-US/careers'), null);
  assert.equal(applyManuallyUrl('https://boards.greenhouse.io/acme/jobs/123'), null);
});

test("a Workday posting opens Apply Manually directly when the Apply menu doesn't open", async () => {
  const page = await browser.newPage();
  const job = 'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/Remote-USA/Senior-Engineer_R123';
  const seen = [];
  try {
    await page.route('https://acme.wd5.myworkdayjobs.com/**', (route) => {
      const url = route.request().url();
      seen.push(new URL(url).pathname);
      if (url.endsWith('/apply/applyManually')) {
        return route.fulfill({ contentType: 'text/html', body: `
          <div data-automation-id="progressBarActiveStep"><label>step 1 of 1</label><label>Review</label></div>
          <button type="button" onclick="window.sent=1">Submit</button>` });
      }
      // The posting: its Apply does nothing, like the menu that never opened.
      return route.fulfill({ contentType: 'text/html', body: `<h2>Senior Engineer</h2><p>Remote</p>
        <a role="button" data-automation-id="adventureButton" href="#" onclick="event.preventDefault()">Apply</a>` });
    });
    const result = await fillApplication(page, { url: job, bank: testBank() });
    assert.equal(result.status, 'ready', result.reason);
    assert.ok(seen.includes('/en-US/careers/job/Remote-USA/Senior-Engineer_R123/apply/applyManually'));
    assert.equal(await page.evaluate(() => window.sent ?? 0), 0);
  } finally { await page.close(); }
});

test('an Apply button that does nothing stops after two clicks, not after every page turn', async () => {
  const page = await browser.newPage();
  try {
    await page.route('http://test.local/**', (route) => route.fulfill({ contentType: 'text/html', body: `<h2>Senior Engineer</h2>
      <a role="button" href="#" onclick="event.preventDefault(); window.clicks = (window.clicks || 0) + 1">Apply</a>` }));
    const started = Date.now();
    const result = await fillApplication(page, { url: 'http://test.local/job', bank: testBank() });
    assert.equal(result.status, 'needs_human');
    assert.match(result.reason, /clicked twice/);
    assert.equal(await page.evaluate(() => window.clicks), 2);
    assert.ok(Date.now() - started < 90000, 'gave up quickly');
  } finally { await page.close(); }
});
