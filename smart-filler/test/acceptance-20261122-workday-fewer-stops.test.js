// Acceptance tests for 20261122-workday-fewer-stops, end to end: the real Smart Filler in a real browser, on the mock
// Workday site on localhost, asking the real server (its /ai/answer and /ai/choose rules) for the AI's answers.
// Nothing is ever submitted.
//
// Real input: the seven NCR Atleos questions in the wording of the live run on 2026-11-20, which the plan adds to the
// mock site as stepPage(2, { ncr: true }). No saved real Workday page has them yet.
//
// Faked, because a test can't reach them (see test/fixtures/fewer-stops-server.py): the paid Anthropic API, by a
// stand-in that answers only from what the server sends it and quotes it as the basis; and the resume PDF, by a
// stand-in resume text. The server, its rules, its database, the filler engine and the browser are all real.
//
// Run: .claude/scripts/run-one-test.sh smart-filler/test/acceptance-20261122-workday-fewer-stops.test.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { M, serverApi } from '../src/answers.js';
import { fillApplication } from '../src/engine.js';
import { stepPage, startMock } from '../mock/mock-workday.js';
import { pendingAnswers } from '../../finder/src/ui.js';
import { forUser } from '../../finder/src/shared/scoped.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const TMP = mkdtempSync(join(tmpdir(), 'sf-fewer-stops-'));
const resume = join(TMP, 'Testy_Resume.pdf');
writeFileSync(resume, '%PDF-1.4 test');

// The same stand-in resume the server fixture sends to the "AI" (server/test_acceptance_20261122_workday_fewer_stops.py).
const RESUME_TEXT = 'Testy Tester\nSenior Software Engineer, Acme Corp, Jan 2018 - Dec 2025\nBuilt C# and .NET services on Azure and SQL Server.\nState University, B.S. Computer Science, 2012 - 2016';

// The NCR Atleos questions (real wording) and the mock's field ids for them (plan, Interface).
const NCR = {
  ncrSponsor: 'Do you now, or will you in the future, require sponsorship?',
  ncrNotice: 'What is your notice period?',
  ncrYears: 'How many years of related job experience do you have in the applied role?',
  ncrGovernment: 'Are you currently employed by any department, agency or instrumentality of any national, regional, state or local government?',
  ncrRelations: 'Do you now, or have you in the past, have any personal relationships, such as friendships or family relationships, with an NCR Atleos employee?',
  ncrBoard: 'Do you have any Board of Director commitments and/or business relationships that may pose a competing interest?',
  ncrNoncompete: 'Are you subject to a non-compete agreement, a non-solicitation agreement, or any other potential restriction?',
};
const EXPECTED = { ncrSponsor: 'No', ncrNotice: 'Two weeks', ncrYears: '7-10 years', ncrGovernment: 'No', ncrRelations: 'No', ncrBoard: 'No', ncrNoncompete: 'No' };

const AC1_STANDARD = 'I will not require sponsorship. I have no non-compete.';
const NOTICE = 'My notice period is two weeks.';
const AC2_REST = 'I have never worked for any government. I have no personal relationships with anyone at the companies I apply to. I hold no board seats and have no competing business interests.';
const AC2_STANDARD = `${AC1_STANDARD} ${NOTICE} ${AC2_REST}`;
const NO_NOTICE_STANDARD = `${AC1_STANDARD} ${AC2_REST}`;
const WORK_STANDARD = 'I am authorized to work in the US and will not need sponsorship';

const words = (s) => (String(s || '').toLowerCase().match(/[a-z0-9]+/g) || []).join(' ');
const quotedIn = (basis, ...texts) => !!words(basis) && texts.some((t) => words(t).includes(words(basis)));

// The test person's bank, as engine.test.js builds it. without: bank entries whose answers are taken out, so those
// topics are "nothing saved".
function testBank({ without = [] } = {}) {
  const bank = M.seedBank().entries;
  const answers = { first_name: 'Testy', last_name: 'Tester', full_name: 'Testy Tester', email: 'testy@example.com', phone: '5555550123',
    city: 'Springfield', state: 'CA', address: '1 Test St', zip: '90000', linkedin: 'https://linkedin.com/in/testy',
    work_auth: 'Yes', sponsorship: 'No', salary: '150000', how_heard: 'Indeed', preferred_name: 'Testy' };
  for (const [id, a] of Object.entries(answers)) if (bank[id] && !without.includes(id)) bank[id].answer = a;
  const q = 'Yes, I have read and consent to the terms and conditions';
  bank.l_consent = { id: 'l_consent', q, aliases: [M.normalize(q)], notAliases: [], answer: 'Yes', hints: [], verify: false, options: [], uses: 1 };
  const no = 'No, I do not have a disability and have not had one in the past';
  bank.l_no_disability = { id: 'l_no_disability', q: no, aliases: [M.normalize(no)], notAliases: [], answer: 'Yes', hints: [], verify: false, options: [], uses: 3 };
  return bank;
}

// The real server with the given Standard answers (test/fixtures/fewer-stops-server.py).
async function startServer(standard) {
  const venv = join(ROOT, 'server', 'venv', 'bin', 'python');
  const seen = join(mkdtempSync(join(TMP, 'seen-')), 'seen.jsonl');
  writeFileSync(seen, '');
  const child = spawn(existsSync(venv) ? venv : 'python3', [join(HERE, 'fixtures', 'fewer-stops-server.py')], {
    cwd: ROOT, env: { ...process.env, PYTHONPATH: join(ROOT, 'server'), FEWER_STOPS_STANDARD: standard, FEWER_STOPS_SEEN: seen }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  const info = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the test server did not start:\n${out}`)), 30000);
    const read = (d) => {
      out += d;
      const line = out.split('\n').find((l) => l.startsWith('READY '));
      if (line) { clearTimeout(timer); resolve(JSON.parse(line.slice(6))); }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', (d) => { out += d; });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`the test server exited (${code}):\n${out}`)); });
  });
  const base = `http://127.0.0.1:${info.port}`;
  const headers = async (h = {}) => ({ ...h, 'X-Job-Apply-Key': info.key });
  return {
    ...info, base, headers,
    // What reached the "AI": every model request the server made.
    seen: () => readFileSync(seen, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    stop: () => child.kill(),
  };
}

let browser;
const servers = [];
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => {
  await browser?.close();
  for (const s of servers) s.stop();
});

// One run of the real filler on the mock site, with the real server as its AI. step2: the Application Questions page.
async function run(server, { bank, step2 }) {
  const mock = await startMock();
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const events = [];
  try {
    if (step2) await page.route('**/step/2', (route) => route.fulfill({ contentType: 'text/html', body: step2 }));
    const api = serverApi(server.base, { headers: server.headers });
    const url = mock.base + '/job';
    const r = await fillApplication(page, { url, bank, resume, jobRegion: 'us',
      ai: (questions) => api.aiAnswer(questions, url), choose: (choice) => api.choose(choice),
      auditEvent: (e) => events.push(e) });
    return { r, log: mock.log, events, url };
  } finally {
    await ctx.close();
    mock.server.close();
  }
}

const rows = (r) => r.pages.flatMap((p) => p.fields || []);
const rowFor = (r, question) => rows(r).filter((f) => String(f.question || '').replace(/\s*\*\s*$/, '').trim() === question).at(-1);
const sentToAi = (server, question) => server.seen().some((req) => req.user.includes(question.slice(0, 40)));
const why = (r) => `${r.status}: ${r.reason}\n${JSON.stringify(rows(r).filter((f) => f.status !== 'filled'), null, 1)}`;

// A required Workday dropdown, the mock site's own markup (mock/mock-workday.js dropdown()), to add to a page.
const dropdown = (id, label, options) => `<div data-automation-id="formField-${id}"><label for="${id}"><span>${label}<abbr aria-hidden="true">*</abbr></span></label>
  <button aria-haspopup="listbox" type="button" id="${id}" name="${id}" aria-label="${label} Select One Required" data-value="">Select One</button>
  <ul role="listbox" class="popup hidden" data-for="${id}">${['Select One', ...options].map((o) => `<li role="option">${o}</li>`).join('')}</ul></div>`;
function questionsPageWith(extra) {
  const html = stepPage(2);
  const at = '<div data-automation-id="formField-heard2"';
  assert.ok(html.includes(at), 'the mock Application Questions page has changed: this test needs updating');
  return html.replace(at, extra + at);
}

// ---- AC-5, AC-7, AC-9: one run with AC-2's Standard answers and nothing saved on these topics ----------------------
let ac5;
async function ac5Run() {
  if (ac5) return ac5;
  const server = await startServer(AC2_STANDARD);
  servers.push(server);
  const result = await run(server, { bank: testBank({ without: ['sponsorship'] }), step2: stepPage(2, { ncr: true }) });
  ac5 = { server, ...result };
  return ac5;
}

test('test_ac5_the_ncr_questions_page_reaches_review_without_stopping_and_nothing_is_submitted', { timeout: 300000 }, async () => {
  const { r, log } = await ac5Run();
  assert.equal(log.submitted, 0, 'nothing was submitted');
  const sent = log.steps[2] || {};
  for (const id of Object.keys(NCR)) assert.ok(id in sent, `the Application Questions page has no NCR question "${id}" (stepPage(2, { ncr: true }))`);
  assert.equal(r.status, 'ready', why(r));
  assert.equal(r.pages.at(-1).step, 'Review');
  assert.deepEqual(Object.fromEntries(Object.keys(NCR).map((id) => [id, sent[id]])), EXPECTED);
  assert.equal(log.errors.length, 0, 'Next never hit a missing required field');
});

test('test_ac7_each_ncr_answer_in_the_run_report_shows_its_quoted_basis', { timeout: 300000 }, async () => {
  const { r, events } = await ac5Run();
  for (const question of Object.values(NCR)) {
    const row = rowFor(r, question);
    assert.ok(row, `no report row for "${question}"`);
    assert.equal(row.status, 'filled', `${question}: ${JSON.stringify(row)}`);
    assert.equal(row.source, 'ai', question);
    assert.ok(row.basis, `the report row for "${question}" has no basis: ${JSON.stringify(row)}`);
    assert.ok(quotedIn(row.basis, AC2_STANDARD, RESUME_TEXT), `"${row.basis}" is not in the Standard answers or the resume`);
    const outcome = events.filter((e) => e.type === 'field.outcome' && String(e.field?.question || '').startsWith(question.slice(0, 40))).at(-1);
    assert.ok(outcome, `no field.outcome audit event for "${question}"`);
    assert.equal(outcome.field.basis, row.basis, `the audit event for "${question}" does not carry the basis`);
  }
  assert.ok(quotedIn(rowFor(r, NCR.ncrYears).basis, RESUME_TEXT), 'years of related experience is based on the resume');
});

test('test_ac9_after_the_run_no_auto_bank_entry_exists_and_each_answer_is_on_the_review_list', { timeout: 300000 }, async () => {
  const { r, events, url, server } = await ac5Run();
  const post = async (path, body) => (await fetch(server.base + path, { method: 'POST', headers: await server.headers({ 'Content-Type': 'application/json' }), body: JSON.stringify(body) })).json();
  // What filler/workday/run.js sends when a Workday run in your Chrome ends.
  const rec = await post('/smart-fill/record', { report: { url, status: r.status, reason: r.reason, pages: r.pages, blockers: r.blockers }, events, applicationId: server.applicationId });
  assert.equal(rec.ok, true, JSON.stringify(rec));
  const bank = (await (await fetch(server.base + '/bank', { headers: await server.headers() })).json()).entries || {};
  const ncr = new Set(Object.values(NCR).map((q) => M.normalize(q)));
  const auto = Object.values(bank).filter((e) => e.auto && (ncr.has(M.normalize(e.q)) || (e.aliases || []).some((a) => ncr.has(a))));
  assert.deepEqual(auto, [], 'an AI answer on a personal topic was saved to the bank by itself');
  // The dashboard's "AI answers to review" list, read by the dashboard's own code (finder/src/ui.js pendingAnswers).
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(server.db);
  try {
    const review = pendingAnswers(forUser(db, server.user));
    for (const [id, question] of Object.entries(NCR)) {
      const item = review.find((a) => a.question.replace(/\s*\*\s*$/, '').trim() === question);
      assert.ok(item, `"${question}" is not in the AI answers to review list`);
      assert.equal(item.answer, EXPECTED[id], question);
    }
  } finally { db.close(); }
});

// ---- AC-6: Standard answers that don't mention notice period --------------------------------------------------------
test('test_ac6_a_question_nothing_covers_stops_before_next_and_the_message_says_why', { timeout: 300000 }, async () => {
  const server = await startServer(NO_NOTICE_STANDARD);
  servers.push(server);
  const { r, log } = await run(server, { bank: testBank({ without: ['sponsorship'] }), step2: stepPage(2, { ncr: true }) });
  assert.equal(log.submitted, 0, 'nothing was submitted');
  assert.equal(r.status, 'needs_human', why(r));
  assert.equal(log.steps[2], undefined, 'it clicked Next on the Application Questions page');
  assert.ok(!log.errors.some((e) => e.step === 2), 'it clicked Next with a required field empty');
  assert.ok(r.reason.includes(NCR.ncrNotice), `the stop message does not name the notice-period question: ${r.reason}`);
  assert.match(r.reason, /Nothing you(?:'|’)ve written covers this/, `the stop message does not say why: ${r.reason}`);
  assert.match(r.reason, /Standard answers/, `the stop message does not say where to add it: ${r.reason}`);
  assert.ok(!sentToAi(server, NCR.ncrNotice), 'the notice-period question was sent to the AI');
  const left = rows(r).filter((f) => f.required && f.status !== 'filled').map((f) => f.question.replace(/\s*\*\s*$/, '').trim());
  assert.deepEqual(left, [NCR.ncrNotice], 'only the notice-period question is left for you');
});

// ---- AC-8: work status from Standard answers, nothing in the bank ---------------------------------------------------
test('test_ac8_us_authorization_is_yes_sponsorship_is_no_and_a_citizenship_option_is_never_chosen', { timeout: 300000 }, async () => {
  const server = await startServer(WORK_STANDARD);
  servers.push(server);
  const status = dropdown('workStatus', 'What is your work authorization status?', ['Yes, I am a U.S. citizen', 'Yes, I am authorized to work in the U.S.', 'No']);
  const { r, log } = await run(server, { bank: testBank({ without: ['work_auth', 'sponsorship'] }), step2: questionsPageWith(status) });
  assert.equal(log.submitted, 0, 'nothing was submitted');
  assert.equal(r.status, 'ready', why(r));
  const sent = log.steps[2] || {};
  assert.equal(sent.auth, 'Yes', 'Are you legally authorized to work in the United States?');
  assert.equal(sent.sponsor, 'No', 'Will you now or in the future require sponsorship?');
  assert.equal(sent.workStatus, 'Yes, I am authorized to work in the U.S.');
  assert.notEqual(sent.workStatus, 'Yes, I am a U.S. citizen', 'an option claiming citizenship was chosen');
});

test('test_ac8_authorization_for_canada_is_left_for_you_with_the_reason', { timeout: 300000 }, async () => {
  const server = await startServer(WORK_STANDARD);
  servers.push(server);
  const canada = 'Are you legally authorized to work in Canada?';
  const { r, log } = await run(server, { bank: testBank({ without: ['work_auth', 'sponsorship'] }), step2: questionsPageWith(dropdown('authCanada', canada, ['Yes', 'No'])) });
  assert.equal(log.submitted, 0, 'nothing was submitted');
  assert.equal(r.status, 'needs_human', why(r));
  const row = rowFor(r, canada);
  assert.ok(row, `no report row for "${canada}"`);
  assert.notEqual(row.status, 'filled', JSON.stringify(row));
  assert.match(String(row.reason || ''), /Canada/, `the reason does not say what is missing: ${JSON.stringify(row)}`);
  assert.ok(r.reason.includes(canada), `the stop message does not name the Canada question: ${r.reason}`);
  assert.ok(!sentToAi(server, canada), 'the Canada question was sent to the AI');
  assert.equal(rowFor(r, 'Are you legally authorized to work in the United States?')?.answer, 'Yes');
  assert.equal(rowFor(r, 'Will you now or in the future require sponsorship for employment visa status?')?.answer, 'No');
});
