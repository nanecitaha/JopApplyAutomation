#!/usr/bin/env node
// node smart-filler/src/cli.js fill <job or apply URL> [--submit] [--no-ai] [--resume file] [--headless] [--server URL]
//
// Fills the application page by page in your Chrome (its own profile, shared with the account creator) and stops at
// Review. Nothing is submitted unless you pass --submit. With --application-id (an Auto batch), the app is told right
// before Submit is clicked, and nothing is sent if it can't be told. With job-site accounts on (the dashboard's Smart
// Filler section, on by default), a site that wants an account is signed in to with the account saved for it, or gets
// one from the account creator; while the site waits for you to verify it by email, the run waits too
// (--sign-in-wait-ms, 10 minutes). Off, you sign in yourself in the window.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { CONFIG_PATH, HOME, loadConfig } from '../../accounts/src/config.js';
import { createGmail, loadCredentials, waitForVerification } from '../../accounts/src/gmail.js';
import { NO_EMAIL, codeAsked, createAccount } from '../../accounts/src/signup.js';
import { findAccount, openDb, profileFromBank, saveAccount, siteKeyOf } from '../../accounts/src/store.js';
import { readFillerSettings } from '../../finder/src/extCrawl.js';
import { keyHeaders } from '../../finder/src/shared/accessKey.js';
import { classifyUrl } from '../../finder/src/shared/ats.js';
import { adminId, uidOf } from '../../finder/src/shared/scoped.js';
import { accountSettings, loadAccountsKey, saveSiteAccount, siteAccount } from '../../finder/src/siteAccounts.js';
import { loadBank, serverApi } from './answers.js';
import { LIKELY_EXISTS, VERIFY_EMAIL_WAIT_MS, likelyExisting, needsEmailVerification, plainUrl } from './auth-recovery.js';
import { DONE, MAX_AI_CALLS, VERIFY_FIRST, fillApplication, signInAgain, signInWith } from './engine.js';
import { readPage } from './page.js';
import { offlineReview } from './review-export.js';
import { startRunObserver } from './run-observer.js';

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  submit: { type: 'boolean', default: false }, 'no-ai': { type: 'boolean', default: false }, headless: { type: 'boolean', default: false },
  resume: { type: 'string' }, 'job-region': { type: 'string' }, 'status-file': { type: 'string' }, server: { type: 'string', default: 'http://127.0.0.1:5070' }, company: { type: 'string' },
  'application-id': { type: 'string' }, observe: { type: 'boolean', default: false }, 'sign-in-wait-ms': { type: 'string' },
  'confirm-submit': { type: 'boolean', default: false },
} });
// How long a run waits for you (to sign in yourself, open the verification link, or type the code), and how often it
// tries to sign in while you open the link: the same as Smart Filler in your tab (filler/workday/run.js).
const SIGN_IN_WAIT_MS = 10 * 60_000;
const RETRY_MS = 20_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const [command, inputUrl] = positionals;
const url = plainUrl(inputUrl);
values.server = plainUrl(values.server);

const post = async (base, path, body) => {
  try {
    const r = await fetch(`${base}${path}`, { method: 'POST', headers: keyHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(body) });
    return await r.json();
  } catch (e) {
    return { ok: false, message: `the server at ${base} is not answering` };
  }
};

// Progress for the extension (through the server): { state: running | waiting | done, message, status, reason, ... }.
const progress = (fields) => {
  if (!values['status-file']) return;
  try { writeFileSync(values['status-file'], JSON.stringify({ ...fields, at: new Date().toISOString() })); } catch { /* the run goes on */ }
};
const say = (t) => { console.log(`  ${t}`); progress({ state: 'running', message: t.trim() }); };
// Waiting for you in the window: the panel shows this until the run goes on.
const waitingFor = (t) => { console.log(`  ${t}`); progress({ state: 'waiting', message: t }); };

// Where a run keeps its person's job-site accounts. The admin's stay as they were: private/config.json's email, the
// plain password column and Gmail. Anyone else's are kept the way Smart Filler in their tab keeps them
// (docs/site-accounts.md): their own job-site email, the password sealed with the site-accounts key, and no Gmail (the
// connected Gmail is the admin's).
function accountStore(db, config, settings) {
  if (uidOf(db) === adminId(db)) {
    return { email: config.email, gmail: true, find: (siteKey) => findAccount(db, siteKey, config.email), save: (fields) => saveAccount(db, { ...fields, email: config.email }) };
  }
  const { enabled, email } = accountSettings(db, settings);
  let key = null;
  const sealKey = () => (key ??= loadAccountsKey(config.keyRoot));
  return {
    email, gmail: false,
    find: (siteKey) => {
      const row = email && findAccount(db, siteKey, email);
      return row && { ...row, password: enabled ? siteAccount(db, sealKey(), settings, siteKey).password : null };
    },
    save: ({ siteKey, company = null, password = null, status, reason = null, signupUrl = null }) =>
      saveSiteAccount(db, sealKey(), settings, { site: siteKey, company, password, status, reason, signupUrl }),
  };
}

let observer;

// --submit --confirm-submit (the live Workday tests' --submit): at Review, ask in the terminal and send only when you
// type exactly "submit". Anything else, or no answer, leaves it on Review.
async function confirmInTerminal() {
  // The live command never stops a filler in this state, so the answer always belongs to this posting.
  progress({ state: 'confirm', message: 'At Review: waiting for you to type submit in the terminal.' });
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await new Promise((done) => {
      rl.once('close', () => done(''));
      rl.question(`\n${values.company || siteKeyOf(url)} (${url}) is on Review. Type submit to send it, anything else to leave it: `).then(done, () => done(''));
    });
    return answer.trim() === 'submit';
  } finally {
    rl.close();
  }
}

async function fill() {
  progress({ state: 'running', message: 'Starting…' });
  if (!url) throw new Error('Give the job or apply page address.');
  if (values.observe && !URL.canParse(url)) throw new Error('--observe requires an absolute job URL.');
  if (values.observe && (values.submit || values.headless || values['application-id'])) {
    throw new Error('--observe requires visible Chrome and cannot be used with --submit or --application-id.');
  }
  const config = loadConfig();
  const app = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
  let resume = resolve(values.resume || resolve(HOME, app.backup_resume_path || 'private/resume-backup.pdf'));
  if (!existsSync(resume)) throw new Error(`No resume at ${resume}. Pass --resume <file>.`);
  // Reports, page copies and uploads sit next to the database (data/smart-filler for the app, a temp folder in tests).
  const reportsDir = resolve(dirname(config.dbPath), 'smart-filler');
  const db = await openDb(config.dbPath);
  const bank = loadBank(db);
  // The person's switch on the dashboard ("Let Smart Filler create and sign in to job-site accounts for me"), the same
  // one Smart Filler in their tab obeys.
  const settings = readFillerSettings(db);
  const accountsOn = accountSettings(db, settings).enabled;
  const accounts = accountStore(db, config, settings);
  const held = accounts.email && accounts.find(siteKeyOf(url));
  if (held?.status === 'account_issue') {
    const reason = held.reason || 'This Workday account is on hold.';
    console.log(`account_issue: ${reason}`);
    progress({ state: 'done', status: 'account_issue', reason, message: reason });
    return;
  }
  // Sites show the uploaded file's name to recruiters: send it as First_Last_Resume.pdf, not resume-backup.pdf.
  const nameOf = (id) => String(bank[id]?.answer || '').trim().replace(/[^\p{L}\p{N}-]+/gu, '');
  if (nameOf('first_name') && nameOf('last_name')) {
    const dir = resolve(reportsDir, 'upload');
    mkdirSync(dir, { recursive: true });
    const named = resolve(dir, `${nameOf('first_name')}_${nameOf('last_name')}_Resume${extname(resume) || '.pdf'}`);
    copyFileSync(resume, named);
    resume = named;
  }
  // The same cover letter for every job, from the app; none set up just means none is attached.
  let coverLetter = null;
  try {
    const res = await fetch(`${values.server}/cover-letter`, { headers: keyHeaders(), signal: AbortSignal.timeout(150000) });
    if (res.ok) {
      const name = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(res.headers.get('content-disposition') || '')?.[1] || 'Cover_Letter.pdf';
      const dir = resolve(reportsDir, 'upload');
      mkdirSync(dir, { recursive: true });
      coverLetter = resolve(dir, basename(decodeURIComponent(name)));
      writeFileSync(coverLetter, Buffer.from(await res.arrayBuffer()));
    }
  } catch { /* the app is unreachable: the run goes on without a cover letter */ }
  const usageEvents = [];
  let writeUsage = (event) => usageEvents.push(event);
  const api = serverApi(values.server, { budget: { calls: MAX_AI_CALLS }, onUsage: (event) => writeUsage(event) });
  // Jobs and schools for Work Experience / Education: private/experience.json (see smart-filler/experience.example.json).
  const expFile = config.experiencePath;
  const experience = existsSync(expFile) ? JSON.parse(readFileSync(expFile, 'utf8')) : null;
  if (!experience) console.log('  No private/experience.json: Work Experience and Education will be left for you.');
  let gmail = null;
  if (accounts.gmail) try { gmail = createGmail(loadCredentials(config.gmailFile)); } catch { /* the run waits for you to verify instead */ }

  const signInWait = Number(values['sign-in-wait-ms']) || SIGN_IN_WAIT_MS;
  const audit = (event) => auditEvent({ at: new Date().toISOString(), ...event });
  const verificationAttempts = new Set(); // sites Gmail was searched for, once per run
  const waited = new Set(); // sites the run waited on for verification, once per run
  // Sites whose account this run made (and the site took) or signed in to: a sign-in there that fails later stops for
  // you with its reason, and is never put on hold as someone else's existing account.
  const ours = new Set();

  // Switched off: Smart Filler doesn't make or use accounts. You sign in in the window, and it goes on once you're in.
  const waitForPerson = async (page) => {
    waitingFor('Sign in or create your account on this site in the Job Apply Chrome window. Smart Filler goes on by itself once you\'re in. '
      + 'Or let Smart Filler do it: in the dashboard\'s Smart Filler section tick "Let Smart Filler create and sign in to job-site accounts for me" and press Save.');
    const end = Date.now() + signInWait;
    while (Date.now() < end && !page.isClosed()) {
      await sleep(Math.min(2000, Math.max(0, end - Date.now())));
      const left = await page.evaluate(() => [...document.querySelectorAll('input[type="password"]')]
        .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(e).visibility !== 'hidden'; }).length).catch(() => 1);
      if (!left) { say('Signed in: filling…'); return { ok: true }; }
    }
    return { ok: false, status: 'needs_human', reason: 'Sign in to this site in the Job Apply Chrome window, then fill this job again.' };
  };

  // The site wants the account verified with the link it emailed: you open it (any device), and every 20 seconds the run
  // signs in with the saved password. After a sign-up the window shows "check your email", so the first try reopens the
  // sign-in page (signInUrl).
  const waitForLink = async (page, siteKey, email, password, signInUrl = null) => {
    waited.add(siteKey);
    const origin = new URL(signInUrl || page.url()).origin;
    waitingFor(`Open the verification link ${siteKey} emailed to ${email}. Smart Filler signs in by itself once it's verified.`);
    const end = Date.now() + signInWait;
    while (Date.now() < end) {
      const next = Math.min(end, Date.now() + RETRY_MS);
      while (Date.now() < next) {
        if (page.isClosed()) return { ok: false, status: 'needs_human', reason: 'The window was closed while waiting for the account to be verified.' };
        await sleep(Math.min(2000, next - Date.now()));
      }
      if (signInUrl) {
        if (!await page.goto(signInUrl, { waitUntil: 'domcontentloaded' }).then(() => true, () => false)) continue;
        signInUrl = null;
      }
      console.log(`  Trying to sign in to ${siteKey} again…`);
      const again = await signInAgain(page, email, password, audit, origin).catch((e) => ({ ok: false, reason: e.message }));
      if (again.ok) {
        accounts.save({ siteKey, status: 'verified', reason: 'Signed in after the account was verified.' });
        ours.add(siteKey);
        say('Signed in: filling…');
        return { ok: true };
      }
      // Refused for another reason: back to the application, where the usual sign-in handling takes over.
      if (!(again.verify || VERIFY_FIRST.test(again.reason || ''))) {
        const back = await page.goto(url, { waitUntil: 'domcontentloaded' }).then(() => true, () => false);
        return back ? { resume: true } : { ok: false, status: 'needs_human', reason: 'Could not reopen the application after the account was verified.' };
      }
    }
    return { ok: false, status: 'needs_human', reason: `Nobody verified the account in time: open the verification link ${siteKey} emailed to ${email}, then fill this job again. The account and its password are saved.` };
  };

  // The site emailed a code and Gmail didn't read it: you type it into the page in the window and press its button.
  const waitForCode = async (page, siteKey, email) => {
    waitingFor(`Type the code ${siteKey} emailed to ${email} into the Workday page in the Job Apply Chrome window, then press its button. Smart Filler goes on by itself.`);
    const end = Date.now() + signInWait;
    while (Date.now() < end && !page.isClosed()) {
      await sleep(Math.min(2000, Math.max(0, end - Date.now())));
      if (!await codeAsked(page)) { say('Code entered: filling…'); return { ok: true }; }
    }
    return { ok: false, status: 'needs_human', reason: `Nobody typed the code ${siteKey} emailed to ${email} in time: sign in to ${siteKey} and enter the code it emails, then fill this job again. The account and its password are saved.` };
  };

  const signInKnown = async (page, state) => {
    const siteKey = siteKeyOf(page.url());
    const email = accounts.email;
    const saved = email && accounts.find(siteKey);
    if (saved?.password) {
      const r = await signInWith(page, state, email, saved.password, audit);
      if (r.ok) { accounts.save({ siteKey, status: 'verified', reason: 'Signed in successfully.' }); ours.add(siteKey); say(`Signed in to ${siteKey}: filling…`); return r; }
      const exists = () => {
        accounts.save({ siteKey, status: 'exists', reason: LIKELY_EXISTS });
        return { ok: false, status: 'needs_human', reason: LIKELY_EXISTS };
      };
      if (saved.status === 'exists' && likelyExisting(saved, r)) return exists();
      if (!await needsEmailVerification(saved, r, values['no-ai'] ? null : field => api.repair(field)).catch(() => false)) return likelyExisting(saved, r) ? exists() : r;
      // Verify first. Gmail, when the admin connected it: open the link from the site's email, then sign in again.
      const where = { siteKey, site: saved.site, company: saved.company, signupUrl: saved.signup_url };
      if (gmail && !verificationAttempts.has(siteKey)) {
        verificationAttempts.add(siteKey);
        say('The site wants the account verified: looking in Gmail for its email (up to 3 minutes)…');
        const since = new Date(new Date(saved.created_at).getTime() - 10 * 60_000);
        let mail = null;
        try {
          mail = await waitForVerification(gmail, { since, hostHint: siteKey, company: values.company || saved.company || '', want: 'link', timeoutMs: VERIFY_EMAIL_WAIT_MS, expectedHost: siteKey });
        } catch {
          auditEvent({ type: 'account.verification_unavailable', at: new Date().toISOString() });
        }
        if (mail?.link) {
          say(`Opening the link in "${mail.subject}"`);
          await page.goto(mail.link, { waitUntil: 'domcontentloaded' });
          await sleep(4000);
          accounts.save({ ...where, status: 'verification_pending', reason: `Opened verification link in "${mail.subject}".` });
          await page.goto(url, { waitUntil: 'domcontentloaded' });
          return { ok: true };
        }
        if (likelyExisting(saved, r)) return exists();
      }
      // No Gmail, or nothing in it: you open the link, and the run signs in once it works.
      if (!waited.has(siteKey)) {
        accounts.save({ ...where, status: 'verification_pending', reason: 'Waiting for the account to be verified with the link in its email.' });
        return waitForLink(page, siteKey, email, saved.password);
      }
      return { ok: false, status: 'needs_human', reason: `Confirm the account with the link ${siteKey} emailed to ${email}, then fill this job again.` };
    }
    if (!email) return { ok: false, reason: 'The site wants an account. Set "accounts": { "email": ... } in private/config.json.' };
    say(`No account on ${siteKey} yet: creating one.`);
    const signInUrl = page.url();
    const r = await createAccount(page, { url: signInUrl, stay: true, email, profile: profileFromBank(db), acceptTerms: config.acceptTerms, deferVerificationLink: !gmail,
      repair: values['no-ai'] ? null : field => api.repair(field), recordDir: resolve(reportsDir, 'signup'),
      readEmail: gmail && ((o) => waitForVerification(gmail, { ...o, company: values.company || '' })), log: say });
    accounts.save({ siteKey, site: classifyUrl(url)?.ats ?? null, company: values.company ?? null, password: r.status === 'exists' ? null : r.password, status: r.status, reason: r.reason, signupUrl: page.url() });
    say(`Account: ${r.status}. ${r.reason}`);
    if (r.password && ['verified', 'created'].includes(r.status)) ours.add(siteKey);
    // The site emailed a code, and Gmail didn't read it: you type it into the page.
    if (r.password && await codeAsked(page)) {
      ours.add(siteKey);
      accounts.save({ siteKey, status: 'verification_pending', reason: 'Waiting for the code the site emailed to be typed in.' });
      return waitForCode(page, siteKey, email);
    }
    // The site said to check your email (or Gmail found nothing): you open the link, and the run signs in once it works.
    // A sign-up that only went back to Sign In isn't known to be new: the saved password's first sign-in decides.
    if (r.password && ((r.status === 'verification_pending' && !/^Signup (returned|ended)/.test(r.reason || '')) || r.reason === NO_EMAIL)) {
      ours.add(siteKey);
      if (r.reason === NO_EMAIL) accounts.save({ siteKey, status: 'verification_pending', reason: 'Waiting for the account to be verified with the link in its email.' });
      return waitForLink(page, siteKey, email, r.password, signInUrl);
    }
    return ['verified', 'created', 'verification_pending', 'not_needed'].includes(r.status) ? { ok: true } : { ok: false, status: r.status === 'closed' ? 'closed' : 'needs_human', reason: `Account: ${r.reason}` };
  };

  const signIn = async (page, state) => {
    if (!accountsOn) return waitForPerson(page);
    const siteKey = siteKeyOf(page.url());
    const result = await signInKnown(page, state);
    if (result.ok || ours.has(siteKey) || !accounts.email || !/already (?:has an account|exists|registered)|sign-in (?:was )?refused|account.{0,25}locked/i.test(result.reason || '')) return result;

    let outcome = 'AI off';
    if (!values['no-ai']) {
      let stage = 'read_controls';
      try {
        const current = await page.evaluate(readPage);
        const allowed = (button) => button.auto === 'signInLink' || /^sign in with email$/i.test(button.label.trim());
        const controls = current.buttons.slice(0, 30).map((button) => ({ id: button.id, label: button.label.slice(0, 100), allowed: allowed(button) }));
        const request = { kind: 'navigation', question: 'Existing account sign-in', error: result.reason.slice(0, 400),
          controls, history: [{ action: 'sign-in', outcome: 'account blocked' }] };
        auditEvent({ type: 'account.ai_request', at: new Date().toISOString(), request });
        stage = 'model_request';
        const reply = await api.repair(request);
        auditEvent({ type: 'account.ai_response', at: new Date().toISOString(),
          action: ['click', 'wait', 'stop'].includes(reply?.action) ? reply.action : 'unsupported',
          target: controls.find((control) => control.id === reply?.target)?.id });
        stage = 'validate_action';
        const fresh = await page.evaluate(readPage);
        const target = reply?.action === 'click' && controls.find((control) => control.allowed && control.id === reply.target)
          && fresh.buttons.find((button) => button.id === reply.target && allowed(button));
        outcome = 'AI gave no safe action';
        if (siteKeyOf(page.url()) === siteKey && target) {
          stage = 'click_sign_in';
          await page.locator('[data-sf="' + target.id + '"]').click({ timeout: 3000 });
          outcome = 'opened a sign-in control';
        } else if (reply?.action === 'wait') {
          await new Promise((resolve) => setTimeout(resolve, 600));
          outcome = 'waited';
        }
        stage = 'verify_progress';
        const after = await page.evaluate(readPage);
        const advanced = siteKeyOf(page.url()) === siteKey && after.step.n > current.step.n && !after.passwords.length;
        auditEvent({ type: 'account.ai_outcome', at: new Date().toISOString(), action: target ? 'click' : reply?.action === 'wait' ? 'wait' : 'stop', outcome, advanced });
        if (advanced) return { ok: true };
      } catch {
        outcome = `Account recovery failed at ${stage}`;
        auditEvent({ type: 'account.ai_outcome', at: new Date().toISOString(), outcome });
      }
    }
    const reason = `${result.reason} Recover access to the existing Workday account, then clear its account hold before retrying.`;
    accounts.save({ siteKey, status: 'account_issue', reason });
    auditEvent({ type: 'account.hold', at: new Date().toISOString(), siteKey, reason, outcome });
    return { ok: false, status: 'account_issue', reason };
  };

  const { chromium } = await import('playwright-core');
  const ctx = await chromium.launchPersistentContext(config.profileDir, { channel: 'chrome', headless: values.headless, viewport: { width: 1280, height: 900 } });
  const page = ctx.pages()[0] || (await ctx.newPage());
  if (values.observe) {
    observer = await startRunObserver(reportsDir, page, url, console.warn);
    console.log(`Browser session: ${observer.id} (${observer.browser})`);
    console.log(`Run monitor: ${observer.url}`);
    console.log(`Browser diagnostics: ${observer.folder}`);
  }
  // A field that doesn't respond (Workday redraws them) is given up on after 5 seconds, not Playwright's 30: it's
  // marked failed and the run moves on. Page loads keep their longer limit.
  page.setDefaultTimeout(5000);
  page.setDefaultNavigationTimeout(30000);
  // The field being filled goes to the progress file; the terminal names it only if it takes more than 3 seconds.
  let onField = null;
  let fieldSince = 0;
  const trace = (label) => { onField = label; fieldSince = Date.now(); progress({ state: 'running', message: label }); };
  setInterval(() => { if (onField && Date.now() - fieldSince > 3000) { console.log(`  … slow: ${onField}`); onField = null; } }, 1000).unref();
  // A copy of every page as filled, for checking what the site kept: data/smart-filler/pages/<run>/<n>-<step>.html
  const run = `${new Date().toISOString().replace(/[:.]/g, '-')}-${siteKeyOf(url)}`;
  const pagesDir = resolve(reportsDir, 'pages', run);
  let pageNo = 0;
  const snapshot = async (label) => {
    mkdirSync(pagesDir, { recursive: true });
    const stem = `${String(++pageNo).padStart(2, '0')}-${label.replace(/[^\w]+/g, '-')}`;
    writeFileSync(join(pagesDir, `${stem}.html`), await page.content().catch(() => ''));
    await observer?.screenshot();
    if (/^review$/i.test(label.trim())) {
      const offline = await page.evaluate(offlineReview).catch(() => null);
      if (offline) writeFileSync(join(pagesDir, `${stem}-Offline.html`), offline, { mode: 0o600 });
    }
  };
  // The resume tailored to this job, made by the server from the posting (as the extension does); the backup otherwise.
  let resumeSource = 'backup';
  const onJobPage = async (state) => {
    const jd = await page.evaluate(() => document.body.innerText).catch(() => state.body);
    const stack = await post(values.server, '/tech-stack', { url, jd });
    if (!stack.ok) { say(`Resume: backup (${stack.message || 'no tech stack'})`); return null; }
    const techStack = stack.tools || [];
    const res = await fetch(`${values.server}/tailor`, { method: 'POST', headers: keyHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ jobUrl: url, techStack: stack.tools, jd, pageTitle: state.title }) });
    if (!res.ok) { say(`Resume: backup (the server could not make one, HTTP ${res.status})`); return { resume: null, techStack }; }
    const source = res.headers.get('X-Resume-Source') || 'tailored';
    const dir = resolve(reportsDir, 'upload', run);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, basename(resume));
    writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    const note = res.headers.get('X-Resume-Note') || res.headers.get('X-Resume-Location') || '';
    resumeSource = source;
    say(`Resume: ${source}${source === 'tailored' ? ` for ${stack.tools.slice(0, 8).join(', ')}` : ''}${note ? ` (${note})` : ''}`);
    return { resume: file, techStack };
  };
  mkdirSync(reportsDir, { recursive: true });
  const auditPath = join(reportsDir, `${run}-audit.jsonl`);
  let auditWriteFailed = false;
  const auditEvent = (event) => {
    observer?.audit(event);
    try { appendFileSync(auditPath, JSON.stringify(event) + '\n', { mode: 0o600 }); }
    catch { if (!auditWriteFailed) say('Could not write the audit timeline.'); auditWriteFailed = true; }
  };
  writeUsage = (event) => auditEvent({ at: new Date().toISOString(), ...event });
  for (const event of usageEvents) writeUsage(event);
  const applicationId = values['application-id'];
  const beforeSubmit = values.submit && applicationId ? async () => {
    if (!/^\d+$/.test(applicationId)) return false;
    const r = await fetch(`${values.server}/applications/${applicationId}/submitting`, { method: 'POST', headers: keyHeaders({ 'Content-Type': 'application/json' }), body: '{}', signal: AbortSignal.timeout(10000) });
    return r.ok && (await r.json()).ok === true;
  } : values.submit && values['confirm-submit'] ? confirmInTerminal : null;
  const r = await fillApplication(page, { url, bank, resume, coverLetter, jobRegion: values['job-region'] || '', experience, snapshot, onJobPage, trace, auditEvent, submit: values.submit, signIn, beforeSubmit,
    repair: values['no-ai'] ? null : field => api.repair(field),
    choose: values['no-ai'] ? null : choice => api.choose(choice),
    agent: values['no-ai'] ? null : packet => api.agentStep(packet),
    diagnose: values['no-ai'] ? null : evidence => api.repair(evidence),
    ai: values['no-ai'] ? null : (questions) => api.aiAnswer(questions, url),
    jobCheck: (questions) => api.jobCheck(questions),
    log: say });

  observer?.stop(r.status, r.blockers, r.pages.at(-1)?.step);
  await observer?.screenshot();

  if (!auditWriteFailed) console.log(`Audit timeline: ${auditPath}`);
  for (const p of r.pages) {
    console.log(`\n${p.step}`);
    for (const f of p.fields) console.log(`  ${f.status.padEnd(8)} ${(f.source || '').padEnd(6)} ${f.question.slice(0, 70)}${f.answer ? ` = ${String(f.answer).slice(0, 50)}` : ''}${f.reason ? `  (${f.reason})` : ''}${(f.status === 'unknown' || f.review) && f.options?.length ? `\n           choices: ${f.options.join(' | ')}` : ''}`);
  }
  console.log(`\n${r.status}: ${r.reason}`);
  const aiUsage = api.usage();
  if (aiUsage.blockedRequests) console.log(`The AI call limit for one job (${MAX_AI_CALLS}) was reached. The report lists which calls were blocked.`);
  if (aiUsage.modelCalls) console.log(`AI usage: ${aiUsage.modelCalls} calls, ${aiUsage.inputTokens} input and ${aiUsage.outputTokens} output tokens, estimated $${aiUsage.estimatedUsd.toFixed(4)}`);
  if (r.diagnosis) console.log(`AI diagnosis: ${r.diagnosis}`);
  // The recovery report, short: what the AI repaired, and what is left for you.
  for (const e of r.recovery || []) {
    const tries = e.attempts.map((a) => `${a.action || '?'}${a.value !== undefined ? ` "${a.value}"` : ''} ${a.verdict}${a.verdict === 'accepted' ? (a.verified ? ', kept' : ', not kept') : a.reason ? ` (${a.reason})` : ''}`).join('; ');
    console.log(`  recovery ${e.status.padEnd(9)} ${e.page}${e.entry ? ` / ${e.entry}` : ''}: ${e.question.slice(0, 60)}${e.of > 1 ? ` (${e.position} of ${e.of})` : ''} [${e.blocker?.code || '?'}]${tries ? ` — ${tries}` : e.eligible === false ? ` — not sent to the AI: ${e.ineligible}` : ''}`);
  }
  if (r.review?.length) {
    console.log('\nLeft unchosen: no choice said your saved answer. A more specific saved answer fills these next time.');
    for (const v of r.review) console.log(`  - ${v.page}: "${v.question.slice(0, 70)}" (saved: "${v.saved}"; ${v.required ? 'required, the run stopped here' : 'optional, left blank: check it on Review'}). ${v.reason}`);
  }
  // Work-authorization and sponsorship answers the AI's reading chose: always shown, so they are checked on Review.
  const status = (r.aiChoices || []).filter((c) => c.protected);
  if (status.length) {
    console.log('\nChosen from your saved work-authorization and sponsorship answers. Check these on Review:');
    for (const c of status) console.log(`  - ${c.page}: "${c.question.slice(0, 70)}" = "${c.chose}" (saved: "${c.saved}")`);
  }
  if (r.missingFacts?.length) {
    console.log('\nA fact you have not saved was needed:');
    for (const m of r.missingFacts) console.log(`  - ${m.page}: "${m.question.slice(0, 70)}" needs: ${m.facts.join('; ')}`);
  }
  if (r.needsYou?.length) {
    console.log('\nWhat you need to do:');
    for (const n of r.needsYou) console.log(`  - ${n.page}: ${n.todo}`);
  }
  const dir = reportsDir;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${siteKeyOf(url)}.json`);
  writeFileSync(file, JSON.stringify({ url, ...r, auditPath, auditWriteFailed, aiUsage: api.usage() }, null, 2));
  console.log(`Report: ${file}`);
  if (r.status === 'needs_human' || r.status === 'failed') {
    await page.screenshot({ path: file.replace(/\.json$/, '.png'), fullPage: true }).catch(() => {});
    console.log(`Screenshot: ${file.replace(/\.json$/, '.png')}`);
    writeFileSync(file.replace(/\.json$/, '.html'), await page.content().catch(() => ''));
  }
  const final = { status: r.status, reason: r.reason, report: file, resumeSource, pages: r.pages.map((p) => p.step), needsYou: r.needsYou || [], review: r.review || [], aiChoices: r.aiChoices || [], missingFacts: r.missingFacts || [] };
  // An Auto batch moves on by itself: a job that needs you is recorded as such and its window closed (Workday keeps the
  // draft). Manual, and the Fill button, leave the window open so you can finish it there.
  const autoBatch = values.submit && !!values['application-id'];
  if (autoBatch && r.status !== 'submitted') say(`Needs you: ${r.reason} The window is closed; Workday keeps the draft.`);
  if (values.observe || (!values.headless && !autoBatch && !['submitted', 'account_issue'].includes(r.status))) {
    console.log(values.observe ? 'Diagnostic paused. Close the filler window when finished inspecting.' :
      'The window stays open so you can look it over or finish it. Close it when you are done.');
    // Optional choices left blank (no option said the saved answer) are named, so they're looked at before Submit.
    const blank = (r.review || []).filter((v) => !v.required).map((v) => v.question.slice(0, 50));
    const look = blank.length ? ` Left blank for you to choose: ${blank.slice(0, 4).join('; ')}${blank.length > 4 ? `; and ${blank.length - 4} more` : ''}.` : '';
    const checkThese = status.length ? ` Check these answers the AI worded for you: ${status.slice(0, 3).map((c) => `${c.question.slice(0, 40)} = ${c.chose.slice(0, 40)}`).join('; ')}.` : '';
    const message = values.observe
      ? `Diagnostic stopped (${r.status}). Close the filler window when finished inspecting.`
      : r.status === 'ready'
        ? `Filled to Review.${look}${checkThese} Check it and click Submit in the filler window, or close the window to leave it.`
        : `Needs you: ${r.reason}`;
    progress({ state: 'waiting', ...final, message });
    // Watch the window: a confirmation page means you submitted it; a closed window means you left it.
    // Every way out clears both timers: a timer left running keeps this process alive, and the server then refuses
    // every later job as "already filling a job".
    const submitted = await new Promise((done) => {
      let watch = null;
      const finish = (sent) => { clearInterval(watch); clearTimeout(end); done(sent); };
      const end = setTimeout(() => finish(false), 30 * 60_000);
      ctx.on('close', () => finish(false));
      watch = setInterval(async () => {
        const body = await page.evaluate(() => document.body.innerText).catch(() => '');
        if (DONE.test(body)) finish(true);
      }, 2000);
    });
    if (submitted) Object.assign(final, { status: 'submitted', reason: 'You submitted it in the filler window.' });
    else if (!values.observe && r.status === 'ready') Object.assign(final, { status: 'needs_human', reason: 'Filled to Review; the window was closed without submitting.' });
  }
  progress({ state: 'done', ...final, message: final.reason });
  await ctx.close().catch(() => {});
}

async function main() {
  if (command === 'fill') {
    try { return await fill(); }
    catch (error) {
      observer?.stop('failed');
      await observer?.screenshot();
      throw error;
    } finally {
      await observer?.close();
    }
  }
  console.log('Usage: node smart-filler/src/cli.js fill <url> [--submit] [--no-ai] [--resume file] [--headless] [--server URL] [--company X] [--application-id N] [--observe] [--sign-in-wait-ms N]');
}

// Once the run has said it's done, the process ends, whatever handles are still open (Gmail, timers).
main().then(() => process.exit(0), (e) => { console.error(e.message); progress({ state: 'done', status: 'failed', reason: e.message, message: e.message }); process.exit(1); });
