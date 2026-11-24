// End-to-end test of the Workday path, the way the extension uses it: the real server (with a fake AI, a throwaway
// database and its own config) starts the page-by-page filler on a mock Workday site that wants an account. The filler
// creates the account, fills every page from the bank, the AI and experience.json, and stops at Review. Nothing real is
// opened, no paid AI call is made, and the live app (port 5070, data/jobs.db) is never touched.
// Run from the project folder: node smart-filler/e2e/server.mjs
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { M } from '../src/answers.js';
import { startMock } from '../mock/mock-workday.js';

const ROOT = resolve(import.meta.dirname, '../..');
const PORT = 5975;
const BASE = `http://127.0.0.1:${PORT}`;
// A throwaway access key: the server and the filler it starts both get it, and every call below sends it.
process.env.JOB_APPLY_KEY = 'e2e-test-key';
const plainFetch = globalThis.fetch;
globalThis.fetch = (url, opts = {}) => plainFetch(url, String(url).startsWith(BASE) ? { ...opts, headers: { ...opts.headers, 'X-Job-Apply-Key': process.env.JOB_APPLY_KEY } } : opts);
const TMP = mkdtempSync(join(tmpdir(), 'sf-e2e-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${!ok && detail ? `  (${detail})` : ''}`); if (!ok) failed++; };

// A throwaway config: its own database, browser profile, resume and experience, and no Gmail.
// A small, valid one-page PDF (the server reads the resume's text for the AI), with no one's real details in it.
function testPdf(text) {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n';
  const offsets = objs.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  return `${out}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}
const resume = join(TMP, 'resume.pdf');
writeFileSync(resume, testPdf('Testy Tester - Senior Software Engineer at Acme since 2023. C#, .NET, SQL. BS Computer Science, Test University.'));
const experience = join(TMP, 'experience.json');
writeFileSync(experience, JSON.stringify({ jobs: [{ title: 'Senior Software Engineer', company: 'Acme', location: 'Remote', from: '07/2023', current: true, description: 'Built things.' }],
  education: [{ school: 'Test University', degree: "Bachelor's", field: 'Computer Science' }] }));
const config = join(TMP, 'config.json');
writeFileSync(config, JSON.stringify({
  template_path: join(TMP, 'missing.docx'), output_dir: TMP, placeholder: '{{x}}', font_size_pt: 10, font_color_hex: '000000', file_name: 'Testy_Tester_Resume.docx',
  backup_resume_path: resume, db_path: join(TMP, 'jobs.db'), prompt_path: join(TMP, 'prompt.txt'), home_location: 'Irvine, CA', location_placeholder: '{{loc}}',
  experience_path: experience,
  accounts: { email: 'testy@example.com', accept_terms: true, profile_dir: join(TMP, 'profile'), gmail_file: join(TMP, 'no-gmail.json') },
}));
writeFileSync(join(TMP, 'prompt.txt'), 'List the tools.');

const mock = await startMock();
const py = existsSync(join(ROOT, 'server/venv/bin/python')) ? join(ROOT, 'server/venv/bin/python') : 'python3';
const server = spawn(py, ['server/e2e_server.py', String(PORT)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, JOB_APPLY_CONFIG: config, SMART_FILL_HEADLESS: '1', PYTHONPATH: join(ROOT, 'server') } });
let serverOut = '';
server.stdout.on('data', (d) => { serverOut += d; });
server.stderr.on('data', (d) => { serverOut += d; });
const stop = () => { server.kill(); mock.server.close(); };
process.on('exit', stop);

try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/test`)).ok) break; } catch { /* not up yet */ } await sleep(250); }

  // The answer bank the filler reads: the standard entries, answered for a test person.
  const bank = M.seedBank().entries;
  const answers = { first_name: 'Testy', last_name: 'Tester', full_name: 'Testy Tester', email: 'testy@example.com', phone: '5555550123', city: 'Springfield', state: 'CA',
    address: '1 Test St', zip: '90000', linkedin: 'https://linkedin.com/in/testy', work_auth: 'Yes', sponsorship: 'No', salary: '150000', how_heard: 'Indeed', preferred_name: 'Testy' };
  const entries = Object.values(bank).map((e) => ({ ...e, answer: answers[e.id] ?? e.answer }));
  const no = 'No, I do not have a disability and have not had one in the past';
  entries.push({ id: 'l_no_disability', q: no, aliases: [M.normalize(no)], notAliases: [], answer: 'Yes', hints: [], verify: false, options: [], uses: 3 });
  const up = await (await fetch(`${BASE}/bank/upsert`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ entries }) })).json();
  check(up.ok, 'the test bank was saved');

  check((await (await fetch(`${BASE}/filler-for`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'https://acme.wd5.myworkdayjobs.com/x' }) })).json()).filler === 'smart',
    'a Workday address goes to the page-by-page filler');

  // What the extension does for a Workday job: start the filler through the server, then poll it.
  const start = await (await fetch(`${BASE}/smart-fill/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: `${mock.base}/job-wdaccount`, company: 'Acme' }) })).json();
  check(start.ok, 'the server started the filler', start.message);
  let s = {};
  const messages = new Set();
  for (let i = 0; i < 300 && s.state !== 'done'; i++) {
    await sleep(1000);
    s = await (await fetch(`${BASE}/smart-fill/${start.id}`)).json();
    if (s.message) messages.add(s.message);
  }
  check(s.state === 'done', 'the run finished and said so', JSON.stringify(s).slice(0, 300));
  check(s.status === 'ready', 'it stopped at Review without submitting', `${s.status}: ${s.reason}`);
  check([...messages].some((m) => /creating one/i.test(m)), 'it saw there was no account and made one');
  check([...messages].some((m) => /filling/i.test(m)), 'the panel was told which page it was on');
  check(mock.log.signups?.length === 1 && mock.log.signups[0].e === 'testy@example.com', 'the site got one sign-up with the configured email', JSON.stringify(mock.log.signups));
  const pw = mock.log.signups?.[0]?.p || '';
  check(pw.length >= 12 && /[A-Z]/.test(pw) && /[a-z]/.test(pw) && /\d/.test(pw), 'the password is a strong random one');

  const db = new DatabaseSync(join(TMP, 'jobs.db'));
  const testUser = db.prepare("SELECT id FROM users WHERE email = 'testy@example.com'").get().id;
  const acct = db.prepare("SELECT * FROM accounts WHERE email = 'testy@example.com'").get();
  check(acct && acct.password === pw, 'the account and its password were saved in the test database', JSON.stringify(acct));
  check(mock.log.steps.length >= 5, 'every page before Review was filled and moved on from', `${mock.log.steps.length} steps`);
  check(mock.log.submitted === 0, 'nothing was submitted');
  const exp = mock.log.steps[1] || {};
  check(exp['work-1-company'] === 'Acme' && exp['edu-1-school'] === 'Test University', 'Work Experience and Education came from experience.json', JSON.stringify(exp).slice(0, 200));
  check(/Resume/.test(exp.resume || ''), 'a resume was uploaded', exp.resume);
  check(s.resumeSource === 'backup', 'with no template the backup resume was used, and the run says so', s.resumeSource);
  const step2 = mock.log.steps[2] || {};
  check(/\.NET/.test(Object.values(step2).join(' ')), 'a question the bank lacked was answered by the AI');
  // An Auto batch: the job an Auto batch is applying to (the row /batch/next makes) is submitted by the filler, after
  // the app marks it as being sent. This second run signs in with the account the first one made.
  const autoUrl = `${mock.base}/job-wdaccount?auto=1`;
  const stamp = new Date().toISOString();
  db.prepare("INSERT INTO jobs (url, ats, board, company, title, apply_url, first_seen, last_seen) VALUES (?, 'workday', 'acme', 'Acme', 'Engineer', ?, ?, ?)").run(autoUrl, autoUrl, stamp, stamp);
  db.prepare("INSERT INTO user_jobs (user_id, url, status, added_at, updated_at) VALUES (?, ?, 'Applying', ?, ?)").run(testUser, autoUrl, stamp, stamp);
  const runId = db.prepare("INSERT INTO application_runs (user_id, mode, requested, planned, started_at) VALUES (?, 'auto', 1, 1, ?)").run(testUser, stamp).lastInsertRowid;
  const appId = Number(db.prepare("INSERT INTO applications (user_id, run_id, job_url, apply_url, company, title, mode, status, started_at) VALUES (?, ?, ?, ?, 'Acme', 'Engineer', 'auto', 'in_progress', ?)")
    .run(testUser, runId, autoUrl, autoUrl, stamp).lastInsertRowid);
  const autoStart = await (await fetch(`${BASE}/smart-fill/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: autoUrl, company: 'Acme', applicationId: appId }) })).json();
  check(autoStart.ok, 'the server started the filler for an Auto batch job', autoStart.message);
  let a = {};
  for (let i = 0; i < 300 && a.state !== 'done'; i++) { await sleep(1000); a = await (await fetch(`${BASE}/smart-fill/${autoStart.id}`)).json(); }
  check(a.status === 'submitted', 'an Auto batch job was submitted and confirmed', `${a.status}: ${a.reason}`);
  check(mock.log.submitted === 1, 'it was sent exactly once', `${mock.log.submitted} submits`);
  const sent = db.prepare('SELECT status, submitted_at FROM applications WHERE id = ?').get(appId);
  check(sent.status === 'submitting' && !!sent.submitted_at, 'the app recorded it as being sent before Submit', JSON.stringify(sent));
  check(db.prepare('SELECT status FROM user_jobs WHERE user_id = ? AND url = ?').get(testUser, autoUrl).status === 'Unconfirmed', 'the job is never offered again (Unconfirmed until the panel records Applied)');

  // A checkout with no data folder of its own (a fresh worktree) has no live database beside it to check.
  const livePath = resolve(ROOT, 'data/jobs.db');
  if (existsSync(livePath)) check(!new DatabaseSync(livePath, { readOnly: true }).prepare("SELECT 1 FROM accounts WHERE email = 'testy@example.com'").get(), 'the live database was not touched');
  else check(true, 'no live database beside this checkout, so none could be touched');
} catch (e) {
  check(false, 'the test ran', e.stack);
} finally {
  if (failed) console.log(`\n--- server output ---\n${serverOut.slice(-3000)}`);
  console.log(`\n${failed ? `${failed} check(s) failed` : 'All checks passed.'}`);
  stop();
  process.exit(failed ? 1 : 0);
}
