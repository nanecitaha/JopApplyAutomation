import { classifyQuestion, resolveChoice, SOURCE_Q } from './recovery.js';
import { AiCallError, refusal } from './audit.js';

// This file also runs inside Smart Filler (a copy in filler/workday/engine/, docs/phase-3-workday.md), where the
// extension has loaded match.js already and the server's key travels in headers the extension gives. Only under Node
// does it load the Node-only parts: the key file, the person's id, and match.js. (Tests of the extension's copy run
// under Node and set globalThis.SFExtension, as the extension does.)
const NODE = typeof process !== 'undefined' && !!process.versions?.node && !globalThis.SFExtension;
let keyHeaders = (headers = {}) => headers;
let uidOf = () => { throw new Error('loadBank runs only under Node.'); };
if (NODE) {
  ({ keyHeaders } = await import('../../finder/src/shared/accessKey.js'));
  ({ uidOf } = await import('../../finder/src/shared/scoped.js'));
  // The same matching rules as the extension filler, so an answer means the same thing in both.
  const { createRequire } = await import('node:module');
  createRequire(import.meta.url)('../../filler/lib/match.js');
}
export const M = globalThis.JAFMatch;

const THRESHOLD = 0.6;
const today = () => { const d = new Date(); return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`; };
// "Date" alone, beside a signature or a self-identification form, is today's date.
const TODAY = /^(today'?s date|date( signed)?|signature date)$/i;
const ENTER_TODAY = /\b(?:enter|entering|provide|providing|write|writing)\s+(?:today['’]?s date)\b/i;
const CHOICE = new Set(['listbox', 'select', 'radio', 'checkgroup', 'multiselect']);

// The person's answer bank, read straight from the database (read-only).
export function loadBank(db) {
  const entries = {};
  for (const row of db.prepare('SELECT id, data FROM answer_bank WHERE user_id = ?').all(uidOf(db))) {
    try { entries[row.id] = JSON.parse(row.data); } catch { /* a broken row is skipped */ }
  }
  return entries;
}

// The bank's answer for one field, or why there is none: { answer, source, kind } | { skip } | null (ask the AI).
export function bankAnswer(field, entries) {
  const q = field.question;
  if (!q) return { skip: 'The field has no label.' };
  if (isPrivateId(field)) return { skip: 'Private ID field: never filled automatically.' };
  if ((field.kind === 'text' || field.kind === 'date') && (TODAY.test(q.trim()) || ENTER_TODAY.test(q))) return { answer: today(), source: 'today', kind: 'exact' };
  if (M.isDatePart(q)) return { skip: 'A date part with no context.' };
  const options = field.options || [];
  // "How did you hear about us?": we found the job on a job site, so any job-site answer is true. Your saved answer
  // comes first, then the usual list entries, so a list that lacks it still gets an answer.
  if (SOURCE_Q.test(q)) {
    const saved = Object.values(entries).find((e) => e.id === 'how_heard')?.answer || M.matchQuestion(q, entries, THRESHOLD)?.entry.answer || '';
    const alternates = [...new Set([saved, ...SOURCES].filter(Boolean))];
    // listed: in a list of sources, an option naming several ("Indeed/Glassdoor") says each of them.
    return { answer: alternates[0], alternates, listed: true, source: saved ? 'bank' : 'ai-guess', kind: 'exact', matched: 'How did you hear about us?' };
  }
  let m = M.matchQuestion(q, entries, THRESHOLD, { options });
  // A non-exact match whose answer is nothing like any of the choices is most likely a different question. This loose
  // look (words in common, a hint) only says whether it is the same question; which option is chosen, if any, is
  // decided by resolveChoice.
  // An identity question keeps its saved answer: the same-meaning choice is found later (engine.js aiPick).
  if (m && m.kind !== 'exact' && CHOICE.has(field.kind) && options.length && m.entry.answer && classifyQuestion(field) !== 'identity' &&
    !String(m.entry.answer).split(/\s*;\s*/).every((part) => M.bestOption(options, part, m.entry.hints) >= 0 || resolveChoice(options, part, field).ok) &&
    // The owner's saved second choice counts too ("Decline", else "No"): a Yes/No list is still the same question.
    !(m.entry.fallback && resolveChoice(options, String(m.entry.fallback), field).ok)) m = null;
  // Some fields look like a better-known one but must never take its answer: a phone extension isn't the phone number.
  if (m && m.kind !== 'exact' && EXACT_ONLY.test(q)) m = null;
  // A date field takes only a whole date. A saved date piece ("Start Date - Date Day" = 31) never fills one.
  if (m && field.kind === 'date' && (M.isDatePart(m.entry.q) || !WHOLE_DATE.test(String(m.entry.answer).trim()))) m = null;
  if (m && m.entry.answer) return { answer: m.entry.answer, hints: m.entry.hints || [], ...(m.entry.fallback ? { fallback: String(m.entry.fallback) } : {}), source: 'bank', kind: m.kind, matched: m.entry.q };
  return null;
}
const WHOLE_DATE = /^\d{1,2}[/.-]\d{1,2}[/.-]\d{4}$|^\d{4}-\d{2}-\d{2}$|^\d{1,2}[/.-]\d{4}$|^\d{4}$/;
const EXACT_ONLY = /\bextension\b|\bext\.?$|middle name|address line 2|suffix|alternate (phone|email)|secondary (phone|email)/i;

const AI_KIND = { listbox: 'select', multiselect: 'combo', checkgroup: 'checkbox', textarea: 'textarea', text: 'text', select: 'select', radio: 'radio', checkbox: 'checkbox' };

// The local app's server: AI answers (from the resume, with its own safety checks and spend limit) and the skip rules.
// headers: the extension's own (its key, Chrome and version); under Node, the server's key file.
export function serverApi(base, { budget = null, onUsage = () => {}, headers = null } = {}) {
  const usage = { requests: 0, modelCalls: 0, inputTokens: 0, outputTokens: 0, estimatedUsd: 0, unmeteredRequests: 0, blockedRequests: 0 };
  const byPurpose = Object.create(null);

  const post = async (path, body) => {
    const metered = ['/ai/answer', '/ai/repair', '/ai/choose', '/ai/workday-step'].includes(path);
    // The field agent has its own limits (rounds per field, fields per page, and the server's per-application cap).
    if (metered && path !== '/ai/workday-step' && budget && (usage.requests >= budget.calls || (budget.tokens != null && usage.inputTokens + usage.outputTokens >= budget.tokens))) {
      usage.blockedRequests++;
      onUsage({ type: 'ai.budget_exhausted', path });
      throw new AiCallError('limit', 'call_limit', false);
    }
    if (metered && path !== '/ai/workday-step') usage.requests++;
    let r;
    try {
      r = await fetch(base + path, { method: 'POST', headers: await (headers || keyHeaders)({ 'Content-Type': 'application/json' }), body: JSON.stringify(body), ...(metered ? { signal: AbortSignal.timeout(45000) } : {}) });
    } catch (e) {
      if (!metered) throw e;
      throw /TimeoutError|AbortError/.test(e?.name || '') ? new AiCallError('timeout', 'timeout', true) : new AiCallError('network', 'network', true);
    }
    if (metered) {
      const header = r.headers.get('X-Filler-AI-Usage');
      let rows;
      try { rows = header ? JSON.parse(header) : null; } catch { rows = null; }
      if (!Array.isArray(rows)) usage.unmeteredRequests++;
      else for (const row of rows) {
        if (!row || !['inputTokens', 'outputTokens', 'estimatedUsd'].every((key) => Number.isFinite(row[key]) && row[key] >= 0)) continue;
        const purpose = String(row.purpose || 'unknown');
        const stats = byPurpose[purpose] ||= { modelCalls: 0, inputTokens: 0, outputTokens: 0, estimatedUsd: 0 };
        stats.modelCalls++;
        usage.modelCalls++;
        for (const key of ['inputTokens', 'outputTokens', 'estimatedUsd']) {
          stats[key] += row[key];
          usage[key] += row[key];
        }
        onUsage({ type: 'ai.usage', purpose, model: row.model, inputTokens: row.inputTokens, outputTokens: row.outputTokens, estimatedUsd: row.estimatedUsd });
      }
    }
    if (!metered) return r.json();
    if (!r.ok) throw new AiCallError('http', `http_${r.status}`, r.status >= 500 || r.status === 429, `the server answered with an error (${r.status})`);
    try { return await r.json(); } catch { throw new AiCallError('invalid', 'unreadable_reply', false); }
  };
  return {
    usage: () => ({ ...usage, byPurpose }),
    async aiAnswer(questions, url) {
      const r = await post('/ai/answer', { url, questions: questions.map((q) => ({ ...q, kind: AI_KIND[q.kind] || q.kind })) });
      if (r.ok === false) throw refusal(r.message);
      return r.answers || {};
    },
    async repair(field) {
      const r = await post('/ai/repair', { field });
      if (!r.ok) throw refusal(r.message);
      return r.repair;
    },
    // The Workday field agent: up to four actions for one dropdown (agent.js, server /ai/workday-step).
    async agentStep(packet) {
      const r = await post('/ai/workday-step', packet);
      if (!r.ok) throw refusal(r.message);
      return r.step;
    },
    // What each option of a work-authorization or sponsorship question claims (the filler checks the claims itself).
    async choose(choice) {
      const r = await post('/ai/choose', { choice });
      if (!r.ok) throw refusal(r.message);
      return r.choice;
    },
    async jobCheck(questions) {
      return (await post('/job-check', { questions })).skipReason || null;
    },
  };
}

// The names of one degree, for a school's Degree list: the saved name first, then its other spellings, then the plain
// level it belongs to (a list that only has levels: "Bachelor's Degree"). A level alone ("Bachelor's") gets only the
// level's names: it doesn't say which bachelor's degree, so it never picks "Bachelor of Science".
const DEGREES = [
  ['associate', 'Associate of Arts', 'A.A.'], ['associate', 'Associate of Science', 'A.S.'], ['associate', 'Associate of Applied Science', 'A.A.S.'],
  ['bachelor', 'Bachelor of Science', 'B.S.', 'B.Sc.'], ['bachelor', 'Bachelor of Arts', 'B.A.'], ['bachelor', 'Bachelor of Engineering', 'B.Eng.', 'B.E.'],
  ['bachelor', 'Bachelor of Business Administration', 'B.B.A.'], ['bachelor', 'Bachelor of Fine Arts', 'B.F.A.'], ['bachelor', 'Bachelor of Technology', 'B.Tech.'],
  ['master', 'Master of Science', 'M.S.', 'M.Sc.'], ['master', 'Master of Arts', 'M.A.'], ['master', 'Master of Business Administration', 'M.B.A.'],
  ['master', 'Master of Engineering', 'M.Eng.'], ['master', 'Master of Fine Arts', 'M.F.A.'],
  ['doctorate', 'Doctor of Philosophy', 'Ph.D.'], ['doctorate', 'Juris Doctor', 'J.D.'], ['doctorate', 'Doctor of Medicine', 'M.D.'],
];
const LEVELS = {
  associate: ["Associate's Degree", "Associate's", 'Associates Degree', 'Associates', 'Associate Degree', 'Associate'],
  bachelor: ["Bachelor's Degree", "Bachelor's", 'Bachelors Degree', 'Bachelors', 'Bachelor Degree', 'Bachelor'],
  master: ["Master's Degree", "Master's", 'Masters Degree', 'Masters', 'Master Degree', 'Master'],
  doctorate: ['Doctorate', 'Doctorate Degree', 'Doctoral Degree', 'Doctoral'],
};
const degreeKey = (s) => String(s || '').toLowerCase().replace(/[.\u2018\u2019']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
export function degreeNames(saved) {
  const key = degreeKey(saved);
  if (!key) return [];
  for (const [level, full, ...short] of DEGREES) {
    // Each name as sites write it: in full, short with and without dots, and both together.
    const names = [full, ...short.flatMap((x) => [x, x.replace(/\./g, '')])];
    const both = short.flatMap((x) => [`${full} (${x})`, `${full} (${x.replace(/\./g, '')})`]);
    if ([...names, ...both].some((n) => degreeKey(n) === key)) return [...names, ...both, ...LEVELS[level]];
  }
  for (const names of Object.values(LEVELS)) if (names.some((n) => degreeKey(n) === key)) return names;
  return [];
}

// Job sites first (that's where the jobs come from), then the company's own site, then Other.
const SOURCES = ['Indeed', 'LinkedIn', 'Job Board', 'Job Boards', 'Job Sites', 'Job Site', 'Online Job Board', 'Internet Job Board', 'Job Posting',
  'Career Site', 'Careers Site', 'Company Career Site', 'Careers Page', 'Company Website', 'Website', 'Internet', 'Online', 'Other'];

// Required consent questions ("I have read and agree to the terms", "I acknowledge the privacy notice", "I certify
// this is true") are accepted: not accepting ends the application. Only consents, never facts about you: a question
// that asks what you have done ("Have you ever been convicted...") is not a consent, whatever words it uses.
const CONSENT = /\b(agree|accept|acknowledge|consent|certify|attest|i understand|i have read|read and understand|terms (and|&) conditions|terms of (use|service)|privacy (notice|policy|statement)|allow us to process your personal information)\b/i;
const FACT = /\b(have you|were you|are you|do you have|did you|convicted|terminated|fired|violat|felony|years of)\b/i;
const COMMUNICATION_PREFERENCE = /\bsms\b|text (messages?|communications?|messaging)|marketing|newsletter|subscribe/i;
const AFFIRM = /^(yes\b|i (agree|accept|acknowledge|consent|understand|certify|attest|confirm)|agree|accept|acknowledge|consent|confirm|i have read)/i;
const DENY = /\b(not|no|decline|disagree|don.?t|do not|refuse|reject)\b/i;
// A private ID field asks for the number. An agreement on a choice field only mentions one: "I agree to submit the I-9
// ... a valid social security number is required" (Pennant, Nov 18) has "I Acknowledge" to pick, not an SSN box.
const CHOICE_KINDS = new Set(['listbox', 'multiselect', 'radio', 'select', 'checkbox', 'checkgroup']);
export const isPrivateId = (field) => {
  const q = String(field?.question || '');
  return M.SENSITIVE.test(q) && !(CHOICE_KINDS.has(field?.kind) && CONSENT.test(q) && !FACT.test(q));
};
export const isSourceQuestion = (q) => SOURCE_Q.test(String(q || ''));
// A text-message or marketing opt-in is a preference, not a consent the application needs: it takes the saved answer.
export const isConsent = (field) => !isPrivateId(field) && CONSENT.test(field.question) && !FACT.test(field.question) && !COMMUNICATION_PREFERENCE.test(field.question);
// The option that accepts, or -1. For a box with no options, accepting is ticking it.
export const acceptOption = (options = []) => options.findIndex((o) => AFFIRM.test(String(o).trim()) && !DENY.test(String(o)));
