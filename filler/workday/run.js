// Fills one Workday application in the person's own tab with the page-by-page filler's engine (docs/phase-3-workday.md).
// Runs in Smart Filler's side panel. On a sign-in or Create Account page: when the person turned job-site accounts on
// (docs/site-accounts.md), it signs in with their saved account or makes one with the account creator, asking them
// for a code or link the site emails; otherwise, or when that can't work, it waits for them to sign in themselves.
// It stops at Review unless an Auto batch may submit.
import { attachTab, createCdpPage } from './cdp-page.js';
import { MAX_AI_CALLS, VERIFY_FIRST, fillApplication, signInAgain, signInWith } from './engine/engine.js';
import { serverApi } from './engine/answers.js';
import { createAccount } from './accounts/signup.js';

export const WORKDAY = /\.(myworkdayjobs|myworkdaysite)\.com$/i;
export const isWorkday = (url) => { try { return WORKDAY.test(new URL(url).hostname); } catch { return false; } };
export const SIGN_IN_WAIT_MS = 10 * 60 * 1000;
// What goes to the server's record (filler_record.py reads these event types only).
const RECORDED = new Set(['ai.request', 'ai.response', 'repair.outcome']);

// What the tab showed when a run got stuck: a screenshot and the page's HTML, kept on the server for working out why
// (Nov 17: 14 jobs stopped on Apply and nothing showed what the page looked like). Never on a page with a password
// box. On a form page the screenshot (and sometimes the markup) shows the person's own answers; it goes only to
// their own server, like the rest of the record.
async function stuckEvidence(page) {
  try {
    if (page.isClosed()) return null;
    if (await page.evaluate(() => !!document.querySelector('input[type="password"]'))) return null;
    const html = String((await page.content()) || '').slice(0, 2000000);
    const image = page.captureJpeg ? await page.captureJpeg() : null;
    return html || image ? { html, image } : null;
  } catch {
    return null;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanName = (s) => String(s || '').trim().replace(/[^\p{L}\p{N}-]+/gu, '');

// One fill. Returns the engine's result plus { recorded }.
// base, headers(): where the website's server is and the headers each call carries (key, Chrome, version).
// bank: answer bank entries (id -> entry). getResume(jd, techStack, page, stackError) -> { name, type, b64, source }.
// getCoverLetter() -> file or null. fallbackResume: a file to upload when no tailored one could be made.
// transport: a CDP transport (tests); otherwise Chrome's debugger is attached to tabId.
// stop: an object whose .stopped turns true when the person presses Stop or Skip.
// onSubmit(): asked just before Submit; false means don't send (the panel's time limit ran out).
// ask({ kind: 'code' | 'done' | 'password', text, confirmLabel?, signal? }): a question in the panel; resolves to { code } | { done: true } |
// { password } | null (skipped, or no answer in time). Without it, job-site accounts aren't used.
// waitMinutes: "Wait for me" (docs/no-stop-filler.md). Above 0, a stop that would end the job as needs_human asks the
// person in the panel (ask kind 'wait') and waits up to that many minutes, fresh for each stop. focus(): brings the
// tab and its window to the front.
export async function fillWorkday({ tabId, transport = null, url, base, headers, bank = {}, getResume = null, getCoverLetter = null,
  fallbackResume = null, submit = false, applicationId = null, jobRegion = '', useAi = true, say = () => {}, stop = { stopped: false },
  signInWait = SIGN_IN_WAIT_MS, ask = null, company = '', onSubmit = () => true, waitMinutes = 0, focus = null }) {
  const api = async (path, body, { raw = false, timeout = 60000 } = {}) => {
    const res = await fetch(base + path, body === undefined
      ? { headers: await headers(), signal: AbortSignal.timeout(timeout) }
      : { method: 'POST', headers: await headers({ 'Content-Type': 'application/json' }), body: JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
    return raw ? res : res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` }));
  };

  // Files the engine may upload, by the name it is given.
  const files = {};
  const register = (file, name = file.name) => { files[name] = { name, type: file.type, base64: file.b64 || file.base64 }; return name; };
  const first = cleanName(bank.first_name?.answer);
  const last = cleanName(bank.last_name?.answer);
  const named = (file) => {
    const ext = (/\.[a-z0-9]+$/i.exec(file.name || '') || ['.pdf'])[0];
    return first && last ? `${first}_${last}_Resume${ext}` : (file.name || `Resume${ext}`);
  };

  let resume = fallbackResume ? register(fallbackResume, named(fallbackResume)) : null;
  let coverLetter = null;
  if (getCoverLetter) {
    const letter = await getCoverLetter().catch(() => null);
    if (letter) coverLetter = register(letter);
  }
  let experience = null;
  const exp = await api('/experience').catch(() => null);
  if (exp && exp.experience && typeof exp.experience === 'object') experience = exp.experience;
  else say('No work and school history saved: Work Experience and Education are left for you.');

  const link = transport || await attachTab(tabId);
  const page = createCdpPage(link, { files });
  const stopper = setInterval(() => { if (stop.stopped) link.detach?.(); }, 300);
  const events = [];
  let resumeSource = resume ? 'fixed' : 'none';
  try {
    await page.start();
    page.setDefaultTimeout(5000);
    page.setDefaultNavigationTimeout(30000);

    // On the job posting: the tailored resume, made by the server from the posting.
    const onJobPage = async (state) => {
      if (!getResume) return null;
      const jd = await page.evaluate(() => document.body.innerText).catch(() => state.body);
      const stack = await api('/tech-stack', { url, jd }).catch(() => ({ ok: false, message: 'The website is not reachable.' }));
      const techStack = stack.ok ? stack.tools || [] : [];
      say(stack.ok ? 'Making your resume for this job…' : `Making your resume (${stack.message || 'no tech stack'})…`);
      const made = await getResume(jd, techStack, { url, title: state.title }, stack.ok ? '' : (stack.message || '')).catch((e) => { say(`Resume: ${e.message}`); return null; });
      if (!made) return { resume: null, techStack };
      resumeSource = made.source || 'tailored';
      say(`Resume: ${resumeSource}${made.note ? ` (${made.note})` : ''}`);
      return { resume: register(made, named(made)), techStack };
    };

    const ai = useAi ? serverApi(base, { budget: { calls: MAX_AI_CALLS }, headers, onUsage: (e) => events.push({ at: new Date().toISOString(), ...e }) }) : null;
    const audit = (e) => events.push({ at: new Date().toISOString(), ...e });

    // The person signs in themselves, in this tab: Smart Filler goes on once the password boxes are gone.
    const waitForPerson = async (text) => {
      say(text);
      const end = Date.now() + signInWait;
      while (Date.now() < end) {
        if (stop.stopped || page.isClosed()) return { ok: false, status: 'stopped', reason: 'Stopped while waiting for you to sign in.' };
        await sleep(2000);
        const left = await page.evaluate(() => [...document.querySelectorAll('input[type="password"]')]
          .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(e).visibility !== 'hidden'; }).length).catch(() => 1);
        if (!left) { say('Signed in: filling…'); return { ok: true }; }
      }
      return { ok: false, status: 'needs_human', reason: 'Sign in to this site, then press Fill again.' };
    };
    // A copy linked to a website talks to <site>/ext. One that isn't can't reach job-site accounts, so it says where to get the one that can.
    const linked = /\/ext\/?$/.test(String(base));
    const BY_HAND = 'Sign in or create your account on this site in this tab. Smart Filler goes on by itself once you\'re in.'
      + (linked ? '' : ' Smart Filler can sign in for you once it\'s the copy from your Job Apply\'s download page: '
        + 'http://localhost:8470/gateway/extension. Load that one in Chrome and remove this one.');

    // Job-site accounts (docs/site-accounts.md): this person's account on one site, from the website.
    const siteOf = () => { try { return new URL(page.url()).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };
    const accountOf = (site) => api(`/accounts/site?site=${encodeURIComponent(site)}`, undefined, { timeout: 20000 }).catch(() => null);
    // Saved as it happens. The password goes only to the website's own server, never to the record or the panel.
    const saveAccount = (site, data) => api('/accounts/save', { site, company: company || undefined, ...data }, { timeout: 20000 }).catch(() => null);
    // After a sign-in they did themselves: an optional box in the panel to save that site's password for next time.
    const offerSave = (site) => {
      if (!ask) return;
      ask({ kind: 'password', text: `Save the password you use on ${site}, so Smart Filler signs in by itself next time? (Optional)` })
        .then((a) => a?.password && saveAccount(site, { password: a.password, status: 'verified', reason: 'Password saved by you.' }))
        .catch(() => {});
    };
    const triedVerify = new Set();
    const triedCreate = new Set();
    const profile = { firstName: String(bank.first_name?.answer || ''), lastName: String(bank.last_name?.answer || ''), phone: String(bank.phone?.answer || '') };

    const waitForVerification = async (site, email, password, signInUrl = null) => {
      triedVerify.add(site);
      const signInOrigin = new URL(signInUrl || page.url()).origin;
      let answer = null;
      const prompt = new AbortController();
      ask({ kind: 'done', signal: prompt.signal, confirmLabel: 'Retry now',
        text: `Open the verification link ${site} emailed to ${email}. Smart Filler will retry sign-in automatically.` })
        .then((a) => { answer = a?.done ? 'done' : 'skip'; }, () => { answer = 'skip'; });
      const end = Date.now() + signInWait;
      const pending = { ok: false, status: 'needs_human', reason: `Confirm the account with the link ${site} emailed to ${email}, then press Fill again.` };
      try {
        while (Date.now() < end) {
          const retryAt = Math.min(end, Date.now() + 20000);
          while (!answer && Date.now() < retryAt) {
            if (stop.stopped || page.isClosed()) return { ok: false, status: 'stopped', reason: 'Stopped while waiting for the account to be confirmed.' };
            await sleep(Math.min(2000, retryAt - Date.now()));
          }
          if (stop.stopped || page.isClosed()) return { ok: false, status: 'stopped', reason: 'Stopped while waiting for the account to be confirmed.' };
          if (answer === 'skip') return pending;
          // Right after sign-up the tab shows "check your email": the first try (timed, or Retry now) reopens the
          // sign-in page, so it isn't made on that page.
          if (signInUrl) {
            const reopened = await page.goto(signInUrl).then(() => true, () => false);
            if (!reopened) {
              if (answer) return pending;
              continue;
            }
            signInUrl = null;
          }
          say(`Trying to sign in to ${site} again…`);
          const again = await signInAgain(page, email, password, audit, signInOrigin).catch((e) => ({ ok: false, reason: e.message }));
          if (again.ok) {
            await saveAccount(site, { status: 'verified', reason: 'Signed in after the account was confirmed.' });
            say('Signed in: filling…');
            return { ok: true };
          }
          if (answer === 'done' || !(again.verify || VERIFY_FIRST.test(again.reason || ''))) {
            const reopened = await page.goto(url).then(() => true, () => false);
            if (!reopened) return { ok: false, status: 'needs_human', reason: 'Could not reopen the application after account verification.' };
            return { resume: true };
          }
        }
        return pending;
      } finally {
        prompt.abort();
      }
    };

    const signIn = async (_page, state) => {
      const site = siteOf();
      const account = ask && site ? await accountOf(site) : null;
      // Switched off: say where to switch it on, so the person knows Smart Filler can make the account.
      if (account && account.enabled === false) {
        const where = `${String(base).replace(/\/ext\/?$/, '')}/#smart-filler`;
        return waitForPerson(`${BY_HAND} Or let Smart Filler make and sign in to accounts for you: open ${where}, in the `
          + 'Smart Filler section tick "Let Smart Filler create and sign in to job-site accounts for me", press Save, then press Fill again.');
      }
      if (!account?.enabled || !account.email) return waitForPerson(BY_HAND);
      const byHand = async (text) => {
        const r = await waitForPerson(text);
        if (r.ok) offerSave(site);
        return r;
      };

      if (account.password) {
        say(`Signing in to ${site} as ${account.email}…`);
        const r = await signInWith(page, state, account.email, account.password, audit).catch((e) => ({ ok: false, reason: e.message }));
        if (r.ok) { await saveAccount(site, { status: 'verified', reason: 'Signed in.' }); return { ok: true }; }
        // Not confirmed yet: they open the link in the site's email (any tab, any device). Pressing Done isn't needed:
        // every 20 seconds the sign-in is tried again on this form, and the first one that works goes on.
        if ((r.verify || VERIFY_FIRST.test(r.reason || '') || ['created', 'verification_pending'].includes(account.status)) && !triedVerify.has(site)) {
          return waitForVerification(site, account.email, account.password);
        }
        // Waited once already and the site still wants the email link: the password is right, so the account keeps
        // its status, and the person is told what is really missing.
        if ((r.verify || VERIFY_FIRST.test(r.reason || '')) && triedVerify.has(site)) {
          return { ok: false, status: 'needs_human', reason: `Confirm the account with the link ${site} emailed to ${account.email}, then press Fill again.` };
        }
        await saveAccount(site, { status: 'needs_human', reason: String(r.reason || 'Sign-in was refused.').slice(0, 300) });
        return byHand(`The saved password for ${site} didn't work (${r.reason || 'refused'}). Sign in yourself in this tab; Smart Filler goes on once you're in.`);
      }

      if (account.status === 'exists' || triedCreate.has(site)) {
        return byHand(`${account.email} already has an account on ${site}. Sign in yourself in this tab; Smart Filler goes on once you're in.`);
      }
      triedCreate.add(site);
      say(`No account on ${site} yet: making one with ${account.email}…`);
      const readEmail = async () => {
        const a = await ask({ kind: 'code', text: `${site} emailed a code to ${account.email}. Type it here.` });
        if (a?.code) return { code: String(a.code).trim(), subject: 'the email you read' };
        return null;
      };
      const signInUrl = page.url();
      const r = await createAccount(page, { url: signInUrl, stay: true, email: account.email, profile, acceptTerms: true, deferVerificationLink: true,
        repair: ai ? (field) => ai.repair(field) : null, readEmail, log: say }).catch((e) => ({ status: 'failed', reason: e.message, password: null }));
      await saveAccount(site, { password: r.password || undefined, status: r.status, reason: String(r.reason || '').slice(0, 300), signupUrl: page.url() });
      say(`Account: ${r.status}. ${r.reason || ''}`);
      if (r.status === 'closed') return { ok: false, status: 'closed', reason: r.reason };
      if (r.status === 'exists') return byHand(`${site} says ${account.email} already has an account. Sign in yourself in this tab; Smart Filler goes on once you're in.`);
      if (r.status === 'verification_pending' && r.password) return waitForVerification(site, account.email, r.password, signInUrl);
      // Made, but the password wasn't kept: only the person can sign in once the account is confirmed.
      if (r.status === 'verification_pending') {
        return byHand(`${site} emailed a verification link to ${account.email}. Open it, then sign in yourself in this tab; Smart Filler goes on once you're in.`);
      }
      // The form was sent with the saved password: the page goes on, or comes back here to sign in with it.
      if (r.password || ['verified', 'created', 'not_needed'].includes(r.status)) {
        return { ok: true };
      }
      return byHand(`Smart Filler couldn't make the account (${r.reason || r.status}). Sign in or create it yourself in this tab; Smart Filler goes on once you're in.`);
    };
    // "Wait for me": the person fixes the page in the window, then presses "I fixed it, continue" or "Skip now".
    const waitForHuman = ask && waitMinutes > 0 ? async (reason) => {
      const deadline = Date.now() + waitMinutes * 60000;
      await Promise.resolve().then(() => focus?.()).catch(() => {});
      say(`Waiting for you (${waitMinutes} min): ${reason}`);
      let answer;
      const prompt = new AbortController();
      ask({ kind: 'wait', text: reason, deadline, signal: prompt.signal }).then((a) => { answer = a; }, () => { answer = null; });
      try {
        while (answer === undefined) {
          if (stop.stopped || page.isClosed()) return { outcome: 'closed' };
          if (Date.now() >= deadline) break;
          await sleep(500);
        }
      } finally {
        prompt.abort();
      }
      if (answer?.done) { say('Going on…'); return { outcome: 'continued' }; }
      if (answer === null && Date.now() < deadline - 1000) { say('Skipped: this job is left for you.'); return { outcome: 'skipped' }; }
      say(`Nobody answered in ${waitMinutes} minutes: this job is left for you.`);
      return { outcome: 'timed_out', note: `(nobody answered in ${waitMinutes} minutes)` };
    } : null;
    const beforeSubmit = submit && Number.isInteger(applicationId) ? async () => {
      // Stopped, or out of time, just before Submit: not sent. Past this, the panel's clock never stops it (step 6).
      if (stop.stopped || onSubmit() === false) return false;
      const r = await api(`/applications/${applicationId}/submitting`, {}, { timeout: 10000 }).catch(() => null);
      return !!(r && r.ok === true);
    } : null;

    const r = await fillApplication(page, { url, bank, resume, coverLetter, jobRegion, experience, onJobPage, signIn, submit: !!beforeSubmit, beforeSubmit, waitForHuman,
      trace: (label) => say(label),
      auditEvent: (e) => events.push({ at: new Date().toISOString(), ...e }),
      repair: ai ? (field) => ai.repair(field) : null,
      choose: ai ? (choice) => ai.choose(choice) : null,
      agent: ai ? (packet) => ai.agentStep(packet) : null,
      diagnose: ai ? (evidence) => ai.repair(evidence) : null,
      ai: ai ? (questions) => ai.aiAnswer(questions, url) : null,
      jobCheck: (questions) => serverApi(base, { headers }).jobCheck(questions),
      log: say });
    if (stop.stopped && !['submitted'].includes(r.status)) Object.assign(r, { status: 'stopped', reason: 'Stopped.' });
    r.resumeSource = resumeSource;
    r.aiUsage = ai ? ai.usage() : null;

    // The record of what was filled and asked, for the person (filler_fields, ai_calls).
    const report = { url, status: r.status, reason: r.reason, pages: r.pages, blockers: r.blockers, waits: r.waits || [] };
    const evidence = ['needs_human', 'failed'].includes(r.status) ? await stuckEvidence(page) : null;
    const rec = await api('/smart-fill/record', { report, events: events.filter((e) => RECORDED.has(e.type)), applicationId: Number.isInteger(applicationId) ? applicationId : null,
      ...(evidence ? { evidence } : {}) })
      .catch(() => null);
    r.recorded = !!(rec && rec.ok);
    return r;
  } finally {
    clearInterval(stopper);
    if (!transport) await link.detach().catch(() => {});
  }
}
