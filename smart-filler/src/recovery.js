// Compact, generic validation evidence. Never send enclosing HTML or the whole page.
export function fieldEvidence(el) {
  const ids = (el.getAttribute('aria-describedby') || '').split(/\s+/);
  const wrapper = el.closest('[data-automation-id^="formField-"], fieldset') || el.parentElement;
  const errors = [...ids.map(id => document.getElementById(id)?.innerText || ''),
    ...[...(wrapper?.querySelectorAll('[role="alert"], [data-automation-id="inputAlert"]') || [])].map(e => e.innerText),
    el.validationMessage || ''].filter(Boolean).join(' ').slice(0, 700);
  const attrs = {};
  for (const name of ['type', 'inputmode', 'pattern', 'min', 'max', 'minlength', 'maxlength', 'aria-invalid']) {
    if (el.hasAttribute(name)) attrs[name] = el.getAttribute(name).slice(0, 150);
  }
  return { error: errors, constraints: attrs };
}

// No arbitrary selectors, browser scripts, navigation, or submission from model output.
export function validRepair(result, field) {
  return result && result.action === 'set' && typeof result.value === 'string' &&
    result.value.length > 0 && result.value.length <= 2000 &&
    !['file', 'checkbox', 'checkgroup'].includes(field.kind);
}

// ---- Explicit repair actions (step 4) ----------------------------------------------------------------------------
// The AI proposes one action for one field the page reader found: fill (text), select (a choice), or check (a box).
// The filler checks the proposal against the field as the page shows it right now, its current options, and the
// owner's saved answer, and only then acts; the result is verified afterwards like every fill. Nothing the AI says can
// pick a selector, run a script, navigate, or submit.

// Which action each kind of field takes.
export const ACTION_FOR = { text: 'fill', textarea: 'fill', date: 'fill', select: 'select', listbox: 'select', radio: 'select', multiselect: 'select', checkbox: 'check', checkgroup: 'check' };

// Questions where only the owner's own saved answer may be chosen: identity (EEO), legal status, and consent. The AI
// can help read the control, but its judgment alone never picks the answer.
export const PROTECTED = /\b(race|racial|ethnic|hispanic|latin[oax]|gender|sex|sexual orientation|transgender|pronouns?|disabilit|disabled|veteran|military service|armed forces|work authori[sz]ation|authori[sz]ed to work|legally (authori[sz]ed|eligible|permitted)|eligible to work|right to work|sponsor|visa|consent|i agree|i acknowledge|terms (and|&) conditions|terms of (use|service)|privacy (policy|notice))/i;
export const isProtected = (field) => PROTECTED.test(`${field.question || ''} ${(field.options || []).join(' ')}`);

const RYES = /^(yes|y|true|on|checked)$/i;
const RNO = /^(no|n|false|off|unchecked)$/i;
// "I prefer not to answer", "Decline to self-identify", "I do not wish to answer" … are one answer.
export const DECLINE = /\b(decline|prefer not|not wish|don.?t wish|do not wish|choose not|rather not|not to (answer|disclose|say|self))/i;

// Words as an answer: case and punctuation don't matter; every word, qualifier and number does.
const plain = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// Endings that are only how a site labels its options, never part of the answer, and only on questions where that's
// so: Workday's "(United States of America)" after EEO identity answers. On a location or work-authorization question
// a country in parentheses changes the answer, so it stays.
const IDENTITY = /\b(race|racial|ethnic|hispanic|latin[oax]|gender|sex|veteran|disabilit|disabled)/i;
const DISPLAY = /\s*\((united states of america|usa|us)\)\s*$/i;
const shown = (option, field) => (IDENTITY.test(`${field?.question || ''}`) || IDENTITY.test(option) ? String(option).replace(DISPLAY, '') : String(option));

// Approved equal forms: whole answers that mean the same, nothing partial.
const US = new Set(['us', 'u s', 'usa', 'u s a', 'united states', 'united states of america']);
const STATES = { al: 'alabama', ak: 'alaska', az: 'arizona', ar: 'arkansas', ca: 'california', co: 'colorado', ct: 'connecticut', de: 'delaware', fl: 'florida', ga: 'georgia', hi: 'hawaii', id: 'idaho', il: 'illinois', in: 'indiana', ia: 'iowa', ks: 'kansas', ky: 'kentucky', la: 'louisiana', me: 'maine', md: 'maryland', ma: 'massachusetts', mi: 'michigan', mn: 'minnesota', ms: 'mississippi', mo: 'missouri', mt: 'montana', ne: 'nebraska', nv: 'nevada', nh: 'new hampshire', nj: 'new jersey', nm: 'new mexico', ny: 'new york', nc: 'north carolina', nd: 'north dakota', oh: 'ohio', ok: 'oklahoma', or: 'oregon', pa: 'pennsylvania', ri: 'rhode island', sc: 'south carolina', sd: 'south dakota', tn: 'tennessee', tx: 'texas', ut: 'utah', vt: 'vermont', va: 'virginia', wa: 'washington', wv: 'west virginia', wi: 'wisconsin', wy: 'wyoming', dc: 'district of columbia' };
const canon = (s) => {
  const p = plain(s);
  if (RYES.test(p)) return 'yes';
  if (RNO.test(p)) return 'no';
  if (US.has(p)) return 'united states';
  if (STATES[p]) return STATES[p];
  return p;
};
// Does this option say the saved answer? The same words, an approved equal form, or both a decline. Containing the
// answer's words is not enough ("Remote" is in "No remote work").
export function sameAnswer(option, answer, field = null) {
  if (!option || !answer) return false;
  const o = shown(option, field), a = shown(answer, field);
  if (canon(o) === canon(a)) return true;
  return DECLINE.test(o) && DECLINE.test(a);
}

// The one offered option the saved answer means (sameAnswer). null when none or several do.
export function savedOption(options, answer, field = null) {
  if (!answer) return null;
  const hits = options.filter((o) => sameAnswer(o, answer, field));
  return hits.length === 1 ? hits[0] : null;
}

// Numbers as written, thousands separators joined: "$101,000 - $120,000" -> ["101000", "120000"]; "100k" -> "100000".
const tokens = (s) => [...String(s).replace(/(\d),(?=\d{3}\b)/g, '$1').matchAll(/(\d+(?:\.\d+)?)\s*(k\b)?/gi)].map((m) => String(m[2] ? Number(m[1]) * 1000 : m[1]));
const RANGE = /\d\s*k?\s*(-|–|—|\bto\b)\s*\$?\s*\d/i;
const ONE_NUMBER = /^\s*\$?\s*\d[\d,]*(\.\d+)?\s*$/;
const PHONE_Q = /\b(phone|mobile|cell|telephone|tel)\b/i;

// Does a new value say the same as the saved answer?
//  - A saved range: only one number inside it, or the same range written another way (its two numbers kept apart).
//  - A phone field with one saved number: the same digits, with or without the US 1.
//  - Anything else: only formatting (case, spaces, punctuation), with every number kept as the same number; two
//    numbers never join into one ("12 34" is not "1234").
export function preserves(original, value, field = null) {
  if (!original || !value) return false;
  const on = tokens(original), vn = tokens(value);
  if (RANGE.test(original) && on.length === 2) {
    const [lo, hi] = on.map(Number).sort((a, b) => a - b);
    if (ONE_NUMBER.test(value)) { const n = Number(String(value).replace(/[$,\s]/g, '')); return n >= lo && n <= hi; }
    return RANGE.test(value) && vn.length === 2 && vn.map(Number).sort((a, b) => a - b).join('|') === `${lo}|${hi}`;
  }
  const phoneField = field && (field.type === 'tel' || PHONE_Q.test(field.question || ''));
  if (phoneField && /^[\d\s()+.\-]+$/.test(original) && /^[\d\s()+.\-]+$/.test(value)) {
    const od = original.replace(/\D/g, ''), vd = value.replace(/\D/g, '');
    if (od.length >= 7 && (od === vd || od === `1${vd}` || vd === `1${od}`)) return true;
  }
  if (on.join('|') !== vn.join('|')) return false;
  const words = (s) => String(s).replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/\d+(?:\.\d+)?/g, ' # ').toLowerCase().replace(/[^\p{L}#]+/gu, '');
  return words(original) === words(value);
}

// The verdict on one proposed action, before anything is touched.
//   action  what the AI returned: { action: fill|select|check (set = the field's own action), target, value, reason }
//   field   the field as the page shows it now (re-read just before this check), with its current options
//   target  the field id the AI was asked about
//   original the saved answer (or the answer the AI already gave through its own checks) to adapt
//   guard   for a protected question: { label } the one choice the saved answer allows, or { reason } why there is none
// Returns { ok: true, action, value } or { ok: false, reason }.
export function vetRepair(action, field, { target, original = '', guard = null } = {}) {
  const no = (reason) => ({ ok: false, reason });
  if (!action || typeof action !== 'object') return no('no action came back');
  if (action.action === 'stop') return no(`the AI stopped: ${String(action.reason || '').slice(0, 80)}`);
  if (!field) return no('the field is no longer on the page');
  const want = ACTION_FOR[field.kind];
  if (!want) return no(`a ${field.kind} field is never repaired`);
  const act = action.action === 'set' ? want : action.action;
  if (!['fill', 'select', 'check'].includes(act)) return no(`"${String(act).slice(0, 20)}" is not an action`);
  // Every application repair names its field (the account creator's old targetless "set" never comes through here).
  if (action.target === undefined || action.target === null || action.target === '') return no('the action names no field');
  if (String(action.target) !== String(target)) return no('the action names a different field');
  if (act !== want) return no(`${act} doesn't fit a ${field.kind} field`);
  const value = typeof action.value === 'string' ? action.value.trim() : '';
  if (!value || value.length > 2000) return no('no usable value');
  // Outside protected questions the AI adapts an answer that already exists (saved, or given by the AI through its own
  // checks when the page was filled); it never starts one here.
  if (!guard && !original) return no('no saved answer to adapt');

  if (act === 'select' || field.kind === 'checkgroup') {
    const many = field.kind === 'multiselect' || field.kind === 'checkgroup';
    const picks = many ? value.split(/\s*;\s*/).filter(Boolean) : [value];
    const offered = field.options || [];
    // Which offered option the AI means: its label as written (or the same words).
    const labels = picks.map((p) => offered.find((o) => o === p) || offered.find((o) => plain(o) === plain(p)));
    const missing = picks.find((p, i) => !labels[i]);
    if (missing) return no(`"${missing.slice(0, 60)}" is not offered on the page now`);
    if (guard) {
      if (!guard.label) return no(guard.reason || 'no saved answer for this question');
      if (labels.length !== 1 || labels[0] !== guard.label) return no(`only your saved answer ("${guard.label.slice(0, 60)}") can be chosen here`);
      return { ok: true, action: act, value: labels.join('; ') };
    }
    // An option being on the page only says it can be chosen. It must also say the saved answer: the same words or an
    // approved equal form (sameAnswer), and for a single choice the only option that does.
    if (!many) {
      if (savedOption(offered, original, field) !== labels[0]) return no(`"${labels[0].slice(0, 60)}" isn't your saved answer ("${String(original).slice(0, 40)}")`);
    } else {
      const parts = [original, ...String(original).split(/\s*[;,]\s*|\s+and\s+/)].filter(Boolean);
      const stray = labels.find((l) => !parts.some((part) => sameAnswer(l, part, field)));
      if (stray) return no(`"${stray.slice(0, 60)}" isn't in your saved answer ("${String(original).slice(0, 40)}")`);
    }
    return { ok: true, action: act, value: labels.join('; ') };
  }
  if (act === 'check') {
    const yes = RYES.test(value);
    if (!yes && !RNO.test(value)) return no('a checkbox takes Yes or No');
    const allowed = guard ? guard.label : (RYES.test(String(original).trim()) ? 'Yes' : RNO.test(String(original).trim()) ? 'No' : null);
    if (!allowed) return no(guard ? (guard.reason || 'no saved answer for this box') : 'no saved yes or no for this box');
    if ((allowed === 'Yes') !== yes) return no(`your saved answer is ${allowed}`);
    return { ok: true, action: act, value: yes ? 'Yes' : 'No' };
  }
  // fill
  if (guard) {
    if (!guard.label) return no(guard.reason || 'no saved answer for this question');
    if (!preserves(guard.label, value, field)) return no('only your saved answer can go here');
    return { ok: true, action: act, value };
  }
  if (!preserves(original, value, field)) return no(`it changes your saved answer ("${String(original).slice(0, 40)}")`);
  return { ok: true, action: act, value };
}
