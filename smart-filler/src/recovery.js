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
// An option's label as an answer: case, punctuation and a trailing "(United States of America)" don't matter.
const plain = (s) => String(s || '').replace(/\s*\([^)]*\)\s*$/, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const squash = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// The one offered option the saved answer means: the same words, or both a decline. null when none or several do.
export function savedOption(options, answer) {
  if (!answer) return null;
  const same = options.filter((o) => plain(o) === plain(answer));
  if (same.length === 1) return same[0];
  if (same.length > 1) return null;
  if (!DECLINE.test(answer)) return null;
  const declines = options.filter((o) => DECLINE.test(o));
  return declines.length === 1 ? declines[0] : null;
}

// Numbers in a saved answer, "100k" as 100000: "$101,000 - $120,000" -> [101000, 120000].
const numbers = (s) => [...String(s).replace(/(\d),(?=\d{3})/g, '$1').matchAll(/(\d+(?:\.\d+)?)\s*(k)?\b/gi)].map((m) => Number(m[1]) * (m[2] ? 1000 : 1));
const plainNumber = (s) => /^\s*\$?\s*\d[\d,]*(\.\d+)?\s*$/.test(s) ? Number(String(s).replace(/[$,\s]/g, '')) : null;

// Does a new value say the same as the saved answer? Formatting only (case, spaces, punctuation), the same digits (a
// phone number with or without the US 1), the same numbers in the same order (a date), or one number inside a saved
// range, in the range's own units.
export function preserves(original, value) {
  if (!original || !value) return false;
  if (squash(original) === squash(value)) return true;
  const od = String(original).replace(/\D/g, ''), vd = String(value).replace(/\D/g, '');
  if (od.length >= 7 && vd.length >= 7 && (od === vd || od === `1${vd}` || vd === `1${od}`) && !/[a-z]/i.test(value)) return true;
  const n = plainNumber(value);
  const range = numbers(original);
  if (n !== null && range.length === 2 && /\d\s*(k\b|,\d{3})?\s*(-|–|—|to)\s*\$?\s*\d/i.test(original)) return n >= Math.min(...range) && n <= Math.max(...range);
  const on = String(original).match(/\d+/g) || [], vn = String(value).match(/\d+/g) || [];
  if (on.length >= 2 && on.join('|') === vn.join('|') && squash(value.replace(/\d+/g, '')) === squash(original.replace(/\d+/g, ''))) return true;
  return false;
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
  if (action.target !== undefined && action.target !== null && String(action.target) !== String(target)) return no('the action names a different field');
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
    const labels = picks.map((p) => offered.find((o) => o === p) || offered.find((o) => plain(o) === plain(p)));
    const missing = picks.find((p, i) => !labels[i]);
    if (missing) return no(`"${missing.slice(0, 60)}" is not offered on the page now`);
    if (guard) {
      if (!guard.label) return no(guard.reason || 'no saved answer for this question');
      if (labels.length !== 1 || labels[0] !== guard.label) return no(`only your saved answer ("${guard.label.slice(0, 60)}") can be chosen here`);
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
    if (!preserves(guard.label, value)) return no('only your saved answer can go here');
    return { ok: true, action: act, value };
  }
  if (!preserves(original, value)) return no(`it changes your saved answer ("${String(original).slice(0, 40)}")`);
  return { ok: true, action: act, value };
}
