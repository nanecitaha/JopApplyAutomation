import { createRequire } from 'node:module';

// The same matching rules as the extension filler, so an answer means the same thing in both.
const require = createRequire(import.meta.url);
require('../../filler/lib/match.js');
export const M = globalThis.JAFMatch;

const THRESHOLD = 0.6;
const today = () => { const d = new Date(); return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`; };
// "Date" alone, beside a signature or a self-identification form, is today's date.
const TODAY = /^(today'?s date|date( signed)?|signature date)$/i;
const CHOICE = new Set(['listbox', 'select', 'radio', 'checkgroup', 'multiselect']);

// The answer bank, read straight from the database (read-only).
export function loadBank(db) {
  const entries = {};
  for (const row of db.prepare('SELECT id, data FROM answer_bank').all()) {
    try { entries[row.id] = JSON.parse(row.data); } catch { /* a broken row is skipped */ }
  }
  return entries;
}

// The bank's answer for one field, or why there is none: { answer, source, kind } | { skip } | null (ask the AI).
export function bankAnswer(field, entries) {
  const q = field.question;
  if (!q) return { skip: 'The field has no label.' };
  if (M.SENSITIVE.test(q)) return { skip: 'Private ID field: never filled automatically.' };
  if (field.kind === 'text' && TODAY.test(q.trim())) return { answer: today(), source: 'today', kind: 'exact' };
  if (M.isDatePart(q)) return { skip: 'A date part with no context.' };
  const options = field.options || [];
  let m = M.matchQuestion(q, entries, THRESHOLD, { options });
  // A non-exact match whose answer isn't one of the choices is most likely a different question.
  if (m && m.kind !== 'exact' && CHOICE.has(field.kind) && options.length && m.entry.answer &&
    !String(m.entry.answer).split(/\s*;\s*/).every((part) => M.bestOption(options, part, m.entry.hints) >= 0)) m = null;
  if (m && m.entry.answer) return { answer: m.entry.answer, hints: m.entry.hints || [], source: 'bank', kind: m.kind, matched: m.entry.q };
  return null;
}

const AI_KIND = { listbox: 'select', multiselect: 'combo', checkgroup: 'checkbox', textarea: 'textarea', text: 'text', select: 'select', radio: 'radio', checkbox: 'checkbox' };

// The local app's server: AI answers (from the resume, with its own safety checks and spend limit) and the skip rules.
export function serverApi(base) {
  const post = async (path, body) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return r.json();
  };
  return {
    async aiAnswer(questions, url) {
      const r = await post('/ai/answer', { url, questions: questions.map((q) => ({ ...q, kind: AI_KIND[q.kind] || q.kind })) });
      if (r.ok === false) throw new Error(r.message || 'The AI could not be asked.');
      return r.answers || {};
    },
    async jobCheck(questions) {
      return (await post('/job-check', { questions })).skipReason || null;
    },
  };
}
