#!/usr/bin/env node
// npm run test:workday-live [-- --list | --submit] [--server URL]
//
// The live Workday tests (owner's rule, 2026-11-24). Each posting in postings.json is filled by the real filler command
// (src/cli.js fill), the same one Job Apply runs, with the owner's real account, answers, resume and the real AI
// through the running Job Apply server. It stops on Review and leaves that Chrome window open. Nothing is sent unless
// the owner runs this with --submit and types "submit" at that posting's question, once per posting (the ledger) and at
// most 3 per run. Agents never pass --submit. Then the live tests (test/live/*.test.js) check what each run recorded.
// After the postings it looks once, signed out and read only, at Accenture's sign-in page (signin-chooser.js).
// --list prints the live postings' accounts and the ledger, never a password, with the email masked.
//
// From a worktree it uses the owner's real folder (the main checkout), through JOB_APPLY_HOME and JOB_APPLY_CONFIG.
// The filler's output goes to a log with the email, passwords and answers hidden; the console shows one line per posting.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { confirmSubmission, hasSubmitted, ledgerPath, listSubmissions, openLedger, recordSubmission } from './ledger.js';
import { assertAllowed, loadPostings } from './postings.js';
import { preflight } from './preflight.js';
import { lookAtSignInChooser } from './signin-chooser.js';

const HERE = dirname(fileURLToPath(import.meta.url)); // smart-filler/test/live
const SF = resolve(HERE, '..', '..');                  // smart-filler
const REPO = resolve(SF, '..');
export const MAX_SUBMITS = 3;
const FILL_CAP_MS = 20 * 60_000;
const POLL_MS = 2000;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// ---- Pure helpers (the offline acceptance tests call these) ------------------------------------------------------------

export function shouldSubmit({ submitMode, alreadySubmitted, submittedThisRun }) {
  return Boolean(submitMode) && !alreadySubmitted && submittedThisRun < MAX_SUBMITS;
}

export function maskEmail(email) {
  const text = String(email ?? '');
  const at = text.lastIndexOf('@');
  if (at < 1) return text ? '…' : '';
  return `${text[0]}…${text.slice(at)}`;
}

const EMAILS = /[^\s@"'<>()[\]]+@[^\s@"'<>()[\]]+\.[A-Za-z]{2,}/g;
const hideEmails = (text) => String(text ?? '').replace(EMAILS, (found) => maskEmail(found));
const VERIFICATION = /verification link|emailed to|No verification email arrived/i;
const CAPTCHA = /captcha|human verification/i;

// What a posting's last status-file entry (written by src/cli.js) means for the run record.
export function outcomeOf(stop, { site, submitMode = false, submitThis = false } = {}) {
  const status = stop?.status || null;
  const said = String(stop?.reason || stop?.message || '');
  if (status === 'ready' || status === 'submitted') return { status, message: hideEmails(said) };
  if (CAPTCHA.test(said) || CAPTCHA.test(String(stop?.message || ''))) return { status: 'captcha', message: `CAPTCHA at ${site} — not solved by design` };
  if (VERIFICATION.test(said)) return { status: 'failed', message: `No verification email from ${site} to your job-site email after 3 minutes` };
  if (!status) return { status: 'needs_human', message: hideEmails(said) || 'The filler stopped to wait for a person.' };
  // The engine's words when the question before Submit (--confirm-submit) did not get "submit".
  if (submitMode && submitThis && status === 'needs_human' && /could not record the submit/i.test(said)) {
    return { status: 'skipped', message: `Not sent: "submit" was not typed for ${site}. It is left on Review.` };
  }
  return { status, message: hideEmails(said) };
}

// The owner's own folder: JOB_APPLY_HOME, else the main checkout (from a worktree too).
export function ownerHome(env = process.env) {
  if (env.JOB_APPLY_HOME) return resolve(env.JOB_APPLY_HOME);
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return dirname(common);
  } catch {
    return REPO;
  }
}

// ---- The command -------------------------------------------------------------------------------------------------------

async function main() {
  const { values } = parseArgs({ options: {
    list: { type: 'boolean', default: false }, submit: { type: 'boolean', default: false },
    server: { type: 'string', default: 'http://127.0.0.1:5070' },
  } });
  const home = ownerHome();
  process.env.JOB_APPLY_HOME = home;
  process.env.JOB_APPLY_CONFIG ||= join(home, 'private', 'config.json');
  delete process.env.JOB_APPLY_USER; // the admin, as Job Apply runs it
  delete process.env.JOB_APPLY_PROFILE_DIR;
  const { loadConfig } = await import('../../../accounts/src/config.js');
  const config = loadConfig();
  const postings = loadPostings(join(HERE, 'postings.json'));
  if (values.list) return list(config, postings);
  const missing = await preflight({ config, server: values.server, needsGmail: await needsEmail(config, postings) });
  if (missing.length) {
    console.error(`The live Workday tests can't start:\n${missing.map((m) => `  - ${m}`).join('\n')}\nNo site was opened.`);
    return 1;
  }
  return run(config, postings, { submitMode: values.submit, server: values.server });
}

// Gmail is needed when a posting's site has no verified account of the job-site email yet (a new account, or one still
// waiting for its email). Opening the database reaches no site.
async function needsEmail(config, postings) {
  if (!config.email || !existsSync(config.dbPath)) return true;
  try {
    const { listAccounts, openDb, siteKeyOf } = await import('../../../accounts/src/store.js');
    const db = await openDb(config.dbPath);
    try {
      const verified = new Set(listAccounts(db).filter((a) => a.email === config.email && a.status === 'verified').map((a) => a.site_key));
      return postings.some((p) => !verified.has(siteKeyOf(p.url)));
    } finally { db.close(); }
  } catch {
    return true;
  }
}

async function list(config, postings) {
  const { listAccounts, openDb, siteKeyOf } = await import('../../../accounts/src/store.js');
  let submissions = [];
  if (existsSync(ledgerPath(config))) {
    const ledger = openLedger(ledgerPath(config));
    try { submissions = listSubmissions(ledger); } finally { ledger.close(); }
  }
  const sites = new Set([...postings, ...submissions].map((p) => siteKeyOf(p.url)));
  const sent = new Set(submissions.map((s) => siteKeyOf(s.url)));
  const db = await openDb(config.dbPath);
  let accounts;
  try { accounts = listAccounts(db).filter((a) => sites.has(a.site_key)); } finally { db.close(); }
  console.log('Workday accounts on the live postings\' sites (company | site | email | made | status | submitted):');
  if (!accounts.length) console.log('  none yet');
  for (const a of accounts) {
    console.log(`  ${a.company || '-'} | ${a.site_key} | ${maskEmail(a.email)} | made ${String(a.created_at).slice(0, 10)} | ${a.status} | submitted ${sent.has(a.site_key) ? 'yes' : 'no'}`);
  }
  console.log('Submitted by the live tests (company | posting | date | submitted):');
  if (!submissions.length) console.log('  none');
  for (const s of submissions) console.log(`  ${s.company || '-'} | ${s.url} | ${String(s.submitted_at).slice(0, 10)} | yes`);
  return 0;
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const isFiller = (pid) => {
  const r = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
  return /src\/cli\.js fill /.test(r.stdout || '');
};
function stop(pid, group) {
  try { process.kill(group ? -pid : pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
}

// The windows an earlier live run left open hold their sites' Chrome profiles: close them first.
async function closeEarlierWindows(file) {
  let earlier = [];
  try { earlier = JSON.parse(readFileSync(file, 'utf8')); } catch { return; }
  const open = earlier.filter((w) => Number.isInteger(w.pid) && alive(w.pid) && isFiller(w.pid));
  for (const w of open) stop(w.pid, w.group);
  for (let i = 0; i < 20 && open.some((w) => alive(w.pid)); i++) await sleep(500);
  if (open.length) await sleep(1500);
}

// The filler's output, line by line, as it goes into the log: from its closing summary (the per-field answers) only the
// file names and the final status are kept, and the email, passwords and saved answers never reach the file.
// onSubmitting runs once, the moment the filler says it is clicking Submit.
function logWriter(file, secrets, onSubmitting = () => {}) {
  let summary = false;
  let submitting = false;
  const clean = (line) => {
    if (!submitting && /Submitting…/.test(line)) { submitting = true; onSubmitting(); }
    if (!summary && (line === '' || line.startsWith('Audit timeline:'))) summary = true;
    if (summary && !/^(Audit timeline|Report|Screenshot): |^(ready|submitted|needs_human|failed|dry_run|account_issue): |^The window stays open/.test(line)) return null;
    let text = line.replace(/(it showed )"[^"]*"/g, '$1"[hidden]"');
    for (const s of secrets()) text = text.split(s).join('[hidden]');
    return hideEmails(text);
  };
  return {
    add: (stream) => createInterface({ input: stream }).on('line', (line) => {
      const text = clean(line);
      if (text !== null) appendFileSync(file, `${text}\n`, { mode: 0o600 });
    }),
    submitting: () => submitting,
  };
}

async function run(config, postings, { submitMode, server }) {
  const { listAccounts, openDb, siteKeyOf } = await import('../../../accounts/src/store.js');
  const { loadBank } = await import('../../src/answers.js');
  const data = dirname(config.dbPath);
  const liveDir = join(data, 'smart-filler', 'live');
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = join(liveDir, runId);
  mkdirSync(dir, { recursive: true });
  const windowsFile = join(liveDir, 'windows.json');
  await closeEarlierWindows(windowsFile);

  const db = await openDb(config.dbPath);
  const ledger = openLedger(ledgerPath(config));
  const accountsAt = (site) => listAccounts(db).filter((a) => a.site_key === site);
  const statusAt = (site) => accountsAt(site).find((a) => a.email === config.email)?.status ?? null;
  const answers = Object.values(loadBank(db)).map((e) => String(e?.answer ?? '').trim()).filter((a) => a.length >= 12);
  // Re-read every few seconds: an account made during the run has a password only from then on.
  let secrets = null;
  let secretsAt = 0;
  const secretsNow = () => {
    if (!secrets || Date.now() - secretsAt > 5000) {
      secrets = [config.email, ...answers, ...postings.flatMap((p) => accountsAt(siteKeyOf(p.url)).map((a) => a.password))]
        .filter((s) => typeof s === 'string' && s.length >= 4);
      secretsAt = Date.now();
    }
    return secrets;
  };
  const scrub = (text) => { let t = String(text ?? ''); for (const s of secretsNow()) t = t.split(s).join('[hidden]'); return hideEmails(t); };

  const record = { runId, startedAt: new Date().toISOString(), submitMode, postings: [] };
  const windows = [];
  let submittedThisRun = 0;
  try {
    for (const [i, posting] of postings.entries()) {
      assertAllowed(posting.url, postings);
      const site = siteKeyOf(posting.url);
      const submitThis = shouldSubmit({ submitMode, alreadySubmitted: hasSubmitted(ledger, posting.url), submittedThisRun });
      console.log(`${posting.company} (${i + 1} of ${postings.length}): filling${submitThis ? ', you will be asked before Submit' : ''}…`);
      const accountBefore = statusAt(site);
      const statusFile = join(dir, `${site}.status.json`);
      const logFile = join(dir, `${site}.log`);
      writeFileSync(statusFile, '', { mode: 0o600 }); // it holds saved answers: readable by the owner only
      const args = ['src/cli.js', 'fill', posting.url, '--company', posting.company, '--status-file', statusFile, '--server', server];
      if (submitThis) args.push('--submit', '--confirm-submit');
      // In submit mode the filler asks in this terminal (stdin, and its question on stderr); otherwise it runs on its own
      // (detached), so its window stays open on Review after this command ends.
      const child = spawn(process.execPath, args, {
        cwd: SF, detached: !submitThis,
        env: { ...process.env, JOB_APPLY_PROFILE_DIR: join(data, 'live-profiles', site) },
        stdio: [submitThis ? 'inherit' : 'ignore', 'pipe', submitThis ? 'inherit' : 'pipe'],
      });
      // Submit was clicked: in the ledger at once, so this posting is never sent again, even if this command is stopped.
      const log = logWriter(logFile, secretsNow, () => {
        recordSubmission(ledger, { url: posting.url, company: posting.company, email: config.email,
          confirmation: 'Submit clicked', submittedAt: new Date().toISOString() });
        submittedThisRun++;
      });
      log.add(child.stdout);
      if (child.stderr) log.add(child.stderr);
      let exited = false;
      child.on('exit', () => { exited = true; });

      let last = null;
      let outcome = null;
      let stopped = false;
      let end = Date.now() + FILL_CAP_MS;
      while (!outcome) {
        await sleep(POLL_MS);
        try { last = JSON.parse(readFileSync(statusFile, 'utf8')); } catch { /* not written yet, or mid-write */ }
        // At Review, asking you to type submit: never timed out or stopped, so your answer can only reach this posting.
        if (last?.state === 'confirm' && !exited) { end = Date.now() + FILL_CAP_MS; continue; }
        if (last?.state === 'done' || last?.state === 'waiting') {
          outcome = outcomeOf(last, { site, submitMode, submitThis });
          stopped = last.state === 'waiting' && !last.status; // waiting for a person, with no final status
        }
        else if (exited) outcome = { status: 'failed', message: scrub(`The filler ended before Review: ${last?.message || 'no status'}`) };
        else if (Date.now() > end) { outcome = { status: 'failed', message: `${site} did not reach Review in 20 minutes.` }; stopped = true; }
      }
      // A filler waiting for a person (or past the time limit) is closed, window and all.
      if (stopped) {
        stop(child.pid, !submitThis);
        for (let t = 0; t < 20 && !exited && alive(child.pid); t++) await sleep(500);
      }
      await sleep(500);
      let audit = null;
      if (last?.report && existsSync(last.report)) {
        try { audit = JSON.parse(readFileSync(last.report, 'utf8')).auditPath ?? null; } catch { /* no report */ }
      }
      const typedSubmit = submitThis && log.submitting();
      if (typedSubmit) confirmSubmission(ledger, posting.url, scrub(last?.reason || 'Submit clicked'));
      const windowOpen = !exited && alive(child.pid);
      if (windowOpen) windows.push({ pid: child.pid, group: !submitThis, site });
      child.unref();
      const entry = {
        company: posting.company, url: posting.url, site, accountBefore, accountAfter: statusAt(site),
        accountsForSite: accountsAt(site).length, status: outcome.status, reason: scrub(last?.reason || ''),
        message: scrub(outcome.message), report: last?.report ?? null, audit, log: logFile, pid: child.pid, windowOpen,
        submitted: outcome.status === 'submitted', typedSubmit,
      };
      record.postings.push(entry);
      console.log(`  ${entry.status}${entry.message ? `: ${entry.message}` : ''}${windowOpen ? ' (its window stays open)' : ''}`);
    }
  } finally {
    ledger.close();
    db.close();
    writeFileSync(windowsFile, JSON.stringify(windows));
  }
  console.log('Accenture: looking at its sign-in page, signed out (nothing typed or clicked)…');
  record.signInChooser = await lookAtSignInChooser();
  const runFile = join(dir, 'run.json');
  writeFileSync(runFile, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  console.log(`Run record: ${runFile}`);
  // Not spawnSync: the open fillers' output keeps flowing to their logs while the tests run.
  const tests = spawn(process.execPath, ['--test', '--test-force-exit', '--test-concurrency=1', 'test/live/*.test.js'],
    { cwd: SF, stdio: 'inherit', env: { ...process.env, WORKDAY_LIVE_RUN: runFile } });
  return new Promise((done) => tests.on('exit', (code) => done(code ?? 1)));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code ?? 0), (e) => {
    console.error(`The live Workday tests stopped: ${hideEmails(e?.message ?? e)}`);
    process.exit(1);
  });
}
