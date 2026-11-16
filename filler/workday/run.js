// Fills one Workday application in the person's own tab with the page-by-page filler's engine (docs/phase-3-workday.md).
// Runs in Smart Filler's side panel. The person's account is their own: on a sign-in or Create Account page it waits
// for them to sign in, and never types or keeps a password. It stops at Review unless an Auto batch may submit.
import { attachTab, createCdpPage } from './cdp-page.js';
import { MAX_AI_CALLS, fillApplication } from './engine/engine.js';
import { serverApi } from './engine/answers.js';

export const WORKDAY = /\.(myworkdayjobs|myworkdaysite)\.com$/i;
export const isWorkday = (url) => { try { return WORKDAY.test(new URL(url).hostname); } catch { return false; } };
export const SIGN_IN_WAIT_MS = 10 * 60 * 1000;
// What goes to the server's record (filler_record.py reads these event types only).
const RECORDED = new Set(['ai.request', 'ai.response', 'repair.outcome']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanName = (s) => String(s || '').trim().replace(/[^\p{L}\p{N}-]+/gu, '');

// One fill. Returns the engine's result plus { recorded }.
// base, headers(): where the website's server is and the headers each call carries (key, Chrome, version).
// bank: answer bank entries (id -> entry). getResume(jd, techStack, page, stackError) -> { name, type, b64, source }.
// getCoverLetter() -> file or null. fallbackResume: a file to upload when no tailored one could be made.
// transport: a CDP transport (tests); otherwise Chrome's debugger is attached to tabId.
// stop: an object whose .stopped turns true when the person presses Stop or Skip.
export async function fillWorkday({ tabId, transport = null, url, base, headers, bank = {}, getResume = null, getCoverLetter = null,
  fallbackResume = null, submit = false, applicationId = null, jobRegion = '', useAi = true, say = () => {}, stop = { stopped: false },
  signInWait = SIGN_IN_WAIT_MS }) {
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

    // A sign-in or Create Account page: the person signs in themselves, in this tab.
    const signIn = async () => {
      say('Sign in or create your account on this site in this tab. Smart Filler goes on by itself once you\'re in.');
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

    const ai = useAi ? serverApi(base, { budget: { calls: MAX_AI_CALLS }, headers, onUsage: (e) => events.push({ at: new Date().toISOString(), ...e }) }) : null;
    const beforeSubmit = submit && Number.isInteger(applicationId) ? async () => {
      const r = await api(`/applications/${applicationId}/submitting`, {}, { timeout: 10000 }).catch(() => null);
      return !!(r && r.ok === true);
    } : null;

    const r = await fillApplication(page, { url, bank, resume, coverLetter, jobRegion, experience, onJobPage, signIn, submit: !!beforeSubmit, beforeSubmit,
      trace: (label) => say(label),
      auditEvent: (e) => events.push({ at: new Date().toISOString(), ...e }),
      repair: ai ? (field) => ai.repair(field) : null,
      choose: ai ? (choice) => ai.choose(choice) : null,
      diagnose: ai ? (evidence) => ai.repair(evidence) : null,
      ai: ai ? (questions) => ai.aiAnswer(questions, url) : null,
      jobCheck: (questions) => serverApi(base, { headers }).jobCheck(questions),
      log: say });
    if (stop.stopped && !['submitted'].includes(r.status)) Object.assign(r, { status: 'stopped', reason: 'Stopped.' });
    r.resumeSource = resumeSource;
    r.aiUsage = ai ? ai.usage() : null;

    // The record of what was filled and asked, for the person (filler_fields, ai_calls).
    const report = { url, status: r.status, reason: r.reason, pages: r.pages, blockers: r.blockers };
    const rec = await api('/smart-fill/record', { report, events: events.filter((e) => RECORDED.has(e.type)), applicationId: Number.isInteger(applicationId) ? applicationId : null })
      .catch(() => null);
    r.recorded = !!(rec && rec.ok);
    return r;
  } finally {
    clearInterval(stopper);
    if (!transport) await link.detach().catch(() => {});
  }
}
