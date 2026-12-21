// Fills a multi-page application one page at a time, with no per-site code: look at the page, decide each answer
// (answer bank first, then the AI from the resume), fill it, check, and move on with Next. It stops at Review unless
// it was told to submit, and hands the job to you whenever it can't be sure.
//
// Outcomes: ready (filled to the Review page, not submitted), submitted, needs_human, closed, skipped, failed.
import { ACTION_FOR, STATUS_FACTS, canonicalProfile, calendarParts, STATUS_Q, disclosureOptOutOptions, fieldEvidence, isOptOut, classifyQuestion, isProtected, resolveChoice, sameAnswer, savedOption, statusFacts, statusScope, isWorkStatus, vetChoiceClaims, vetRepair } from './recovery.js';
import { readOpenOptions, readPage } from './page.js';
import { aiErrorOf, runAudit } from './audit.js';
import { agentPolicy, fieldAgent, selectLabel, shows } from './agent.js';
import { M, acceptOption, bankAnswer, degreeNames, isConsent, isPrivateId } from './answers.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NEXT = /^(next|continue|continue to application|save (and|&) continue|save and next)$/i;
const SUBMIT = /^(submit( application)?|send application)$/i;
// "Continue Application": Workday's button once a draft of this application is saved.
const APPLY = /^(apply( now| for (this )?job)?|continue (my |your )?application)$/i;
const GUEST = /^(apply manually|continue as (a )?guest|apply as (a )?guest|apply without (an )?account)\b/i;
const CLOSED = /no longer (available|accepting|open)|position has been filled|job (posting )?(has been |is )?(closed|filled|removed|expired)|page you are looking for (doesn.t|does not) exist|job (was )?not found|posting (has )?expired/i;
// AI limits for one job: each field gets at most REPAIR_TRIES AI tries; MAX_AI_CALLS is only a brake for a bug or a
// page that keeps changing (a real form never needs that many). Cost is capped separately by the app's spending limit.
export const REPAIR_TRIES = 3;
export const MAX_AI_CALLS = 40;
export const DONE = /application (was |has been )?(submitted|received)|thank you for (applying|your application)|we.ve received your application/i;
// After the Submit click on Workday: a confirmation counts as Applied; otherwise Workday's own error text means it was
// not taken; anything else counts as Applied too (owner's decision, 2026-11-27). No CAPTCHA or email-code check after
// the click. This engine is shared, but only Workday addresses reach it (server/server.py, filler/workday/run.js); a
// non-Workday use would need its own rule here.
export function afterSubmit({ body = '', errors = '' } = {}) {
  if (DONE.test(body)) return { status: 'submitted', reason: 'The site confirmed the application.' };
  if (errors) return { status: 'needs_human', reason: `The site did not take it: ${errors}` };
  return { status: 'submitted', reason: 'Clicked Submit; Workday showed no error.' };
}
// After the click, Workday's error text can show up a moment late: keep reading the page until a confirmation or an
// error shows, or ERROR_WAIT_MS has passed since the click (owner, 2026-11-27: "2.5 seconds"). `read` returns the page.
export const ERROR_WAIT_MS = 2500;
export async function watchAfterSubmit(read, clickedAt, { now = Date.now, wait = sleep } = {}) {
  let state = await read();
  while (!state.errors && !DONE.test(state.body || '') && now() - clickedAt < ERROR_WAIT_MS) {
    await wait(300);
    state = (await read()) || state;
  }
  return state;
}
// Workday's "Something went wrong. Please refresh the page and then try again. Error Code: VPS|…", and its full-page
// "An error occurred. Please contact Workday Support if the problem persists." (Humana, Abbott, Dimensional, Nov 13).
const OOPS = /something went wrong[\s\S]{0,120}refresh the page|error code:\s*vps\||an error occurred\.?\s*please contact workday support/i;
const YES = /^(yes|y|true|on|i agree|agree|checked)$/i;

const look = (page) => page.evaluate(readPage);
const at = (page, id) => page.locator(`[data-sf="${id}"]`).first();

// Waits after a click until the page shows something new (address, step, fields or an error), or a few seconds pass.
async function settle(page, before, ms = 10000) {
  const sig = (s) => `${s.url}|${s.step.n}|${s.step.name}|${s.fields.map((f) => f.question).join(',')}|${s.errors}|${(s.passwords || []).length}|${(s.buttons || []).map((b) => [b.label, b.disclosure]).join(',')}`;
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await sleep(300);
    const now = await look(page).catch(() => null);
    if (now && sig(now) !== sig(before)) { await sleep(700); return look(page); }
  }
  return look(page);
}

async function closePopup(page) {
  await page.keyboard.press('Escape').catch(() => {});
  await sleep(150);
}

async function fillAriaMultiselect(page, field, answer, choose, ctx) {
  const input = at(page, field.id);
  const readOptions = () => page.evaluate(readOpenOptions, field.controlledList);
  const selected = async () => (await chosenIn(page, field)).split(/\s*;\s*/).filter(Boolean);
  const picked = [];
  try {
    for (const value of String(answer).split(/\s*;\s*/).filter(Boolean)) {
      const existing = choose(await selected(), value);
      if (existing.ok) { picked.push(existing.label); continue; }
      await input.click();
      await input.fill(value);
      const match = (options) => choose(options.filter((option) => !option.parent).map((option) => option.label), value);
      let options = await observeUntil(readOptions, (items) => match(items).ok);
      let choice = match(options);
      let proposedId = null;
      if (!choice.ok && ctx?.repair && !isPrivateId(field) && !isProtected(field) && !isConsent(field)) {
        const history = [{ action: 'search', outcome: 'the saved answer did not appear in the list' }];
        for (let attempt = 0; attempt < 2 && ctx.repairCalls < MAX_AI_CALLS; attempt++) {
          const before = await look(page);
          if (before.captcha || aimedAtAi(field)) break;
          const controls = options.filter((option) => !M_SENSITIVE(option.label) && !AI_CHECK.test(option.label)).slice(0, 30).map((option) => ({
            id: option.id, label: option.label.slice(0, 100), allowed: !option.parent && choice.ok && option.label === choice.label,
          }));
          ctx.repairCalls++;
          const action = await ctx.repair({ kind: 'navigation', question: field.question.slice(0, 400),
            error: 'The application field is open. Wait for options, retry the saved search, or click the allowed option.',
            searchTarget: field.id, controls, history });
          // The saved answer is already on the list (an earlier wait or search found it): anything but a click on it
          // leaves it to be selected below, rather than dropping a match that is on screen.
          if (choice.ok && action?.action !== 'click') break;
          if (action?.action === 'wait' || action?.action === 'search') {
            if (action.action === 'search') {
              const fresh = await look(page);
              if (action.target !== field.id || fresh.url !== before.url || fresh.captcha
                || !fresh.fields.some((item) => item.id === field.id && item.controlledList === field.controlledList)) {
                return { incomplete: 'The proposed search target was unavailable.' };
              }
              await input.fill('');
              await input.fill(value);
            }
            options = await observeUntil(readOptions, (items) => match(items).ok);
            choice = match(options);
            history.push({ action: action.action, outcome: choice.ok ? 'a matching option appeared' : 'the matching option is still missing' });
            continue;
          }
          const target = controls.find((control) => control.allowed && control.id === action?.target);
          if (action?.action !== 'click' || !target) return { incomplete: 'AI could not select a supported option.' };
          const fresh = await readOptions();
          const current = match(fresh);
          if (!current.ok || !fresh.some((option) => option.id === target.id && option.label === current.label && option.label === choice.label && !option.parent)) {
            return { incomplete: 'The proposed option changed before it could be selected.' };
          }
          proposedId = target.id;
          break;
        }
      }
      if (!choice.ok) return { incomplete: choice.reason };
      const state = await look(page);
      if (state.captcha || !state.fields.some((item) => item.id === field.id && item.controlledList === field.controlledList)) {
        return { incomplete: 'The application field changed before selection.' };
      }
      const live = (await readOptions()).find((option) => !option.parent && option.label === choice.label
        && (!proposedId || proposedId === option.id));
      if (!live) return { incomplete: 'The matching option disappeared.' };
      await at(page, live.id).click();
      const kept = await observeUntil(selected, (items) => items.includes(choice.label));
      if (!kept.includes(choice.label)) return { incomplete: 'The control did not retain the selected option.' };
      picked.push(choice.label);
    }
    return picked.length ? { picked } : { incomplete: 'No saved selections were supplied.' };
  } finally {
    await closePopup(page);
  }
}

async function observeUntil(read, ready, timeout = 3000) {
  const end = Date.now() + timeout;
  let current = await read();
  while (!ready(current) && Date.now() < end) {
    await sleep(150);
    current = await read();
  }
  return current;
}

async function openOptions(page, field) {
  await at(page, field.id).click();
  return observeUntil(() => page.evaluate(readOpenOptions, field.controlledList), (options) => options.length > 0);
}

const chosenIn = (page, field) => at(page, field.id).evaluate((el) => {
  const list = el.getAttribute('role') === 'combobox' && document.getElementById(el.getAttribute('aria-controls'));
  if (list?.matches && list.matches('[role="listbox"][aria-multiselectable="true"]')) {
    return [...list.querySelectorAll('[role="option"][aria-selected="true"]')].map((option) => option.textContent.trim()).join('; ');
  }
  const box = el.closest('[data-automation-id="multiSelectContainer"]') || el.closest('[data-automation-id^="formField-"]') || el.parentElement;
  return [...box.querySelectorAll('[data-automation-id="selectedItem"]')].map((x) => x.textContent.trim()).filter(Boolean).join('; ');
});

// What a list field shows once chosen: the picked item(s), or the dropdown's text.
async function shownValue(page, field) {
  if (field.kind === 'multiselect') {
    const value = await chosenIn(page, field);
    return field.controlledList ? value : value.split(/\s*;\s*/)[0];
  }
  if (field.searchable) return (await current(page, field))?.value || '';
  return at(page, field.id).evaluate((e) => (e.tagName === 'SELECT' ? e.options[e.selectedIndex]?.textContent : e.innerText || '').trim());
}

// Ticks a radio button or check box, and says whether it took. Styled ones hide the real input, so the click goes to
// its label if the box didn't take it. Some pages (Workday's Self Identify grid) draw their boxes again all the time,
// so the box is found anew by its own id, or by its label, rather than by the mark the page reader left on it; and
// React sets the tick a moment after the click, so it is checked after a short wait, never clicked twice in a row.
async function tick(page, id, label = '', on = true) {
  const identity = await page.evaluate(({ sf, label }) => {
    let el = document.querySelector(`[data-sf="${sf}"]`);
    const clean = (t) => String(t || '').replace(/\s+/g, ' ').replace(/\s*\*\s*$/, '').trim();
    if (!el && label) {
      const l = [...document.querySelectorAll('label[for]')].find((x) => clean(x.textContent) === label);
      el = l && document.getElementById(l.htmlFor);
    }
    if (!el) return null;
    if (el.type === 'radio' && el.name) {
      const selector = 'input[type="radio"][name="' + CSS.escape(el.name) + '"]';
      const peers = [...document.querySelectorAll(selector)];
      return { selector, index: peers.indexOf(el), count: peers.length };
    }
    return { domId: el.id || '' };
  }, { sf: id, label }).catch(() => null);
  const domId = identity?.domId;
  // A radio is found again by its group name and place (a redraw gives it a new id), checked to be the same choice by
  // its label, and marked so the click goes to it. Marking, rather than Playwright's nth(), also works in the
  // extension's page wrapper (filler/workday/cdp-page.js).
  const mark = `sf-radio-${id}`;
  const el = identity?.selector ? page.locator(`[data-sf-radio="${mark}"]`).first() : domId ? page.locator(`[id="${domId}"]`).first() : at(page, id);
  const sameTarget = async () => !identity?.selector || page.evaluate(({ selector, index, count, label, mark }) => {
    const peers = [...document.querySelectorAll(selector)];
    const input = peers[index];
    if (peers.length !== count || !input) return false;
    const clean = value => String(value || '').replace(/\s+/g, ' ').replace(/\s*[*✱]\s*$/, '').trim();
    const labels = [...(input.labels || [])].map(node => clean(node.textContent));
    const named = (input.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => document.getElementById(id)?.textContent).filter(Boolean).join(' ');
    if (label && ![...labels, clean(named), clean(input.getAttribute('aria-label'))].includes(clean(label))) return false;
    document.querySelectorAll(`[data-sf-radio="${mark}"]`).forEach(node => { if (node !== input) node.removeAttribute('data-sf-radio'); });
    input.setAttribute('data-sf-radio', mark);
    return true;
  }, { ...identity, label, mark }).catch(() => false);
  if (!await sameTarget()) return false;
  const right = async () => await sameTarget() && (await el.isChecked({ timeout: 2000 }).catch(() => !on)) === on;
  if (await right()) return true;
  await el.setChecked(on, { force: true, timeout: 2000 }).catch(() => {});
  await sleep(400);
  if (await right()) return true;
  if (!await sameTarget()) return false;
  await el.evaluate((e) => { const l = e.id && document.querySelector(`label[for="${CSS.escape(e.id)}"]`); (l || e).click(); }, null, { timeout: 2000 }).catch(() => {});
  await sleep(400);
  return right();
}

// Puts one answer into one field. Returns true when the field now holds it.
// Told which field is being filled, so a slow one can be named (the CLI shows it after a few seconds).
let tracer = () => {};

// Puts one answer into one field and checks the page kept it. Pages redraw fields and some take a value a moment
// late or throw it away (a date wiped by a redraw, a tick React undoes, a country switched back), so a fill that ran
// without an error isn't proof: the field is found again on the page as it is now, and what it holds is compared with
// what was put in (the option clicked, the box state, the text typed). If it didn't stay, it is filled once more; if it
// still didn't, the fill counts as failed, and a wrong value left in it is remembered so Next and Submit stop on it.
// A field that can't be told apart from others after a redraw, or a page that can't be read, is not verified: failed.
// refind: how the caller finds this field again (a job box knows its own heading), when it has a better way.
// Every fill that failed, kept until a later fill of the same field checks out: Next and Submit look at this list,
// not only at the page, because a failed upload or a field lost in a redraw can look fine on the page.
// key -> { question, kind, required, locate: how to find the field now, reason, code, choice, saved }
// code 'no_match': a choice the filler never made, because no offered option says the saved answer (resolveChoice). The
// field was left as it was. Required, it stops Next like any failure; optional and empty, it is only reported.
const unresolved = new Map();
// Why a field was left empty for you (by its question), for the stop message and the to-do. Cleared with unresolved.
const leftWhy = new Map();
// Fields a repair fixed on this page: in-page id -> { value: the verified value, signal: the flag the repair was
// answering } (see waiting in blockersOf).
const repaired = new Map();
// Questions with text aimed at an AI (owner's rule, 2026-11-24): left blank and never sent to the AI, and the run goes
// on. Kept by question, because the server or the AI may read one as aimed at an AI when the word list doesn't.
// Never a blocker. Cleared with unresolved.
const skipped = new Set();
const SKIPPED = 'Skipped: text aimed at an AI. Left blank; the run goes on.';
const aimedAtAi = (field) => skipped.has(field.question) || AI_CHECK.test([field.question, ...(field.options || [])].join(' '));
// choice: for a choice field, what else may be chosen for this question (resolveChoice: alternates, hints, listed).
async function put(page, field, answer, choice = {}, { refind = null, key = null, ctx = null } = {}) {
  tracer(field.question);
  const k = key || `${field.kind}|${field.question}`;
  const locate = refind || (() => current(page, field));
  const fail = (reason, code = '', seen = []) => { unresolved.set(k, { question: field.question, kind: field.kind, required: !!field.required, locate, reason, code, choice, saved: String(answer), seen }); return false; };
  let target = field;
  for (let attempt = 0; attempt < 2; attempt++) {
    const audit = (outcome, reason) => tracer(field.question, { question: field.question, kind: field.kind,
      attempt: attempt + 1, answer: String(answer), outcome, reason });
    audit('started');
    const expect = await operate(page, target, answer, choice, ctx).catch(() => false);
    if (expect?.incomplete) {
      audit('failed', expect.incomplete);
      return fail(expect.incomplete, 'incomplete_selection');
    }
    // No option says the answer: nothing was chosen, and trying again would find the same options.
    if (expect && expect.unresolved) {
      audit('failed', expect.unresolved);
      return fail(expect.unresolved, 'no_match', expect.seen || []);
    }
    if (!expect) {
      audit('failed', 'the answer could not be put in');
      return fail('the answer could not be put in');
    }
    await sleep(attempt ? 700 : 120);
    const now = await locate().catch(() => null);
    if (now && expect.phoneValue && samePhoneDigits(now.value, expect.phoneValue) && now.invalid) {
      // Retention is not validation. Leave the actual validation error to blockersOf.
      unresolved.delete(k);
      audit('failed', 'the page retained the national number but marked it invalid');
      return false;
    }
    const kept = now && (expect.textValue ? squash1(now.value) === squash1(expect.textValue) : expect.phoneValue ? samePhoneDigits(now.value, expect.phoneValue) :
      holds(field.kind, now.value, answer, { hints: choice.hints, alts: choice.alternates, listed: choice.listed, fallback: choice.fallback, expect, question: field.question, type: field.type, maxLength: now.maxLength }));
    if (kept) {
      unresolved.delete(k);
      audit('verified');
      return true;
    }
    audit('failed', now ? 'the page did not keep the answer' : 'the field could not be found again to check it');
    if (!now) return fail('the field could not be found again to check it');
    target = now;
  }
  return fail('the page did not keep the answer');
}

// Why the last put of this field chose nothing, when that is the reason it failed (see 'no_match' above).
const unchosen = (key) => { const u = unresolved.get(key); return u && u.code === 'no_match' ? u : null; };
// The report row for such a field: left as it was, with the saved answer and the reason, for the review list.
const leftUnchosen = (question, field, source, u) => ({ question, saved: u.saved.slice(0, 80), source: field.required ? source : 'left-blank', status: 'left', reason: `Not chosen: ${u.reason}.`, required: field.required, review: true,
  kind: field.kind, options: (field.options || []).slice(0, 30) });

const NOT_COVERED = "Nothing you've written covers this: add your position on it to Standard answers on the dashboard.";
// An AI answer to a work-authorization or sponsorship question, from your Standard answers: the claim check a saved
// answer gets. The AI reads what each option claims; the answer is kept only when the one option your stated position
// fully supports (vetChoiceClaims, with statusFacts(bank, the server's reading of your Standard answers)) is the AI's
// own answer. Returns { ok } or { ok: false, why, missing }.
async function statusClaimCheck(ctx, field, a) {
  const options = (field.options || []).slice(0, 12);
  if (!ctx.choose) return { ok: false, why: 'its options could not be checked against your stated work status' };
  let reply;
  try { reply = await ctx.choose({ question: field.question.slice(0, 600), options, facts: STATUS_FACTS.map(({ topic, question }) => ({ topic, question })) }); }
  catch { return { ok: false, why: 'the AI could not be asked what each option claims' }; }
  const verdict = vetChoiceClaims(reply, options, statusFacts(ctx.bank, a.stated), field.question);
  if (!verdict.ok) return { ok: false, why: verdict.reason, missing: verdict.missing };
  if (verdict.label !== a.answer) return { ok: false, why: `the AI's answer "${String(a.answer).slice(0, 40)}" is not the option your stated position supports ("${verdict.label.slice(0, 40)}")` };
  return { ok: true };
}

// When no option says the saved answer, the AI helps before the field is left for the person. It can interpret an
// answer; it can't override a known fact. What it may do depends on the question:
//   work authorization, sponsorship   the AI reads what each option claims (ctx.choose); the filler checks every claim
//                                     against the saved facts and selects only when exactly one option is fully
//                                     supported (vetChoiceClaims). A contradiction or a fact not saved stops.
//   other protected questions         no AI: voluntary disclosures take the saved answer or a complete opt-out phrase
//                                     (resolveChoice already decided), and consent has its own rule.
//   ordinary questions                the repair model picks the option that means the same as the saved answer; failing
//                                     that the answer model picks from the resume and the bank.
// Only a label the page offers is ever used. Every pick is in the report (source 'ai-choice', aiChoices). With the AI
// off, the field is left as before.
// Returns { label, how, protected } or { why, missing } (nothing chosen).
const AI_PICKS = 12; // per run
async function aiPick(ctx, field, u, options) {
  const none = (why = '', missing = []) => ({ why, missing });
  if (!options.length || isPrivateId(field) || (ctx.picks || 0) >= AI_PICKS) return none();
  const offered = (label) => { const x = String(label ?? '').trim(); return options.find((o) => o === x) || options.find((o) => o.trim().toLowerCase() === x.toLowerCase()) || null; };
  const kind = field.kind === 'multiselect' ? 'listbox' : field.kind;
  const declines = disclosureOptOutOptions(field, u.saved, options).slice(0, 60);
  if (declines.length && ctx.repair) {
    ctx.picks = (ctx.picks || 0) + 1;
    const action = field.kind === 'checkgroup' ? 'check' : 'select';
    try {
      const reply = await ctx.repair({ target: field.id, action, question: field.question.slice(0, 400), kind,
        original: u.saved.slice(0, 2000), options: declines, error: 'Choose one option that expresses the saved decision to decline disclosure.' });
      const label = reply && [action, 'set'].includes(reply.action) && String(reply.target) === String(field.id)
        && declines.find((option) => option === reply.value);
      if (label) return { label, how: 'expresses your saved decision to decline disclosure', protected: true, disclosure: true };
      return none('the AI did not identify an offered opt-out');
    } catch { return none('the AI could not be asked'); }
  }
  if (field.kind === 'checkgroup') return none();
  if (isProtected({ question: field.question, options })) {
    // Identity with a saved answer: the AI may offer the one choice that means the same; the server says so with match "closest".
    if (classifyQuestion({ question: field.question, options }) === 'identity' && ctx.repair && u.saved) {
      ctx.picks = (ctx.picks || 0) + 1;
      try {
        const r = await ctx.repair({ target: field.id, action: 'select', question: field.question.slice(0, 400), kind, value: '', original: u.saved.slice(0, 2000), options: options.slice(0, 60),
          error: 'No offered option has the same words as the saved answer. Choose the one offered option that means the same; if none does, return stop.', constraints: {}, history: [] });
        const label = r && r.match === 'closest' && ['select', 'set'].includes(r.action) && String(r.target) === String(field.id) ? offered(r.value) : null;
        if (label) return { label, how: 'it means the same as your saved answer', protected: true, closest: true };
      } catch { /* nothing chosen */ }
      return none('no offered choice means your saved answer');
    }
    if (!STATUS_Q.test(field.question) || !ctx.choose) return none();
    ctx.picks = (ctx.picks || 0) + 1;
    try {
      ctx.log(`Asking the AI what each option claims: ${field.question.slice(0, 60)}`);
      // The AI gets the question, the options and which facts exist. Not the saved answers: it reads, the filler decides.
      const reply = await ctx.choose({ question: field.question.slice(0, 600), options: options.slice(0, 12), facts: STATUS_FACTS.map(({ topic, question }) => ({ topic, question })) });
      const verdict = vetChoiceClaims(reply, options.slice(0, 12), statusFacts(ctx.bank), field.question);
      if (verdict.ok) return { label: verdict.label, how: 'every claim in it is one of your saved work-authorization and sponsorship answers', protected: true };
      ctx.log(`No option chosen: ${field.question.slice(0, 60)}: ${verdict.reason}`);
      return none(verdict.reason, verdict.missing);
    } catch { return none('the AI could not be asked'); }
  }
  ctx.picks = (ctx.picks || 0) + 1;
  if (ctx.repair) {
    try {
      ctx.log(`Asking the AI to choose: ${field.question.slice(0, 60)}`);
      // A school's Degree or Field of Study goes with the whole saved education entry (school, degree, field, years), so
      // a saved "Bachelor's" in Computer Science can be read as the site's "Bachelor of Science" (Taha, Nov 18). The
      // choice is the AI's inference: it is in the run's AI choices, for review before Submit.
      const original = field.education ? `${u.saved} (saved education: ${field.education})` : u.saved;
      const r = await ctx.repair({ target: field.id, action: 'select', question: field.question.slice(0, 400), kind, value: '', original: original.slice(0, 2000), options: options.slice(0, 60),
        error: field.education
          ? 'No offered option has the same words as the saved answer. Using the whole saved education entry, choose the one offered option it supports; if none fits, return stop.'
          : 'No offered option has the same words as the saved answer. Choose the one offered option that means the same.', constraints: {}, history: [] });
      const label = r && ['select', 'set'].includes(r.action) && String(r.target) === String(field.id) ? offered(r.value) : null;
      if (label) return { label, how: 'the option that means the same as your saved answer' };
    } catch { /* the next try */ }
  }
  if (ctx.ai) {
    try {
      const a = (await ctx.ai([{ id: field.id, question: field.question, kind, options: options.slice(0, 60), section: field.section }]))[field.id];
      const label = a && a.status === 'answered' ? offered(a.answer) : null;
      if (label) return { label, how: 'worked out from your resume and saved answers' };
    } catch { /* nothing chosen */ }
  }
  return none();
}
// The report row for a choice no option matched: the AI's pick when it made one and the page kept it, else the field
// left as it was (leftUnchosen).
async function pickOrLeave(page, ctx, field, key, question, source, refind = null) {
  const u = unchosen(key);
  const options = u.seen?.length ? u.seen : (field.options || []);
  const pick = ['select', 'listbox', 'radio', 'multiselect', 'checkgroup'].includes(field.kind) ? await aiPick(ctx, field, u, options) : { why: '' };
  if (!pick.label) {
    // Why the AI's reading chose nothing goes with the field's own reason, into its row, the blocker and the to-do.
    if (pick.why) u.reason = `${u.reason}; ${pick.why}`;
    return { ...leftUnchosen(question, field, source, u), ...(pick.missing?.length ? { missing: pick.missing } : {}) };
  }
  let now = await (refind ? refind() : current(page, field)).catch(() => null);
  if (pick.disclosure) {
    const offeredNow = now && (['listbox', 'multiselect'].includes(now.kind) ? await optionsOf(page, now).catch(() => []) : now.options);
    if (!now || now.value || !offeredNow?.includes(pick.label)) {
      u.reason = 'the disclosure field or its options changed while the AI was answering';
      return leftUnchosen(question, field, source, u);
    }
    now.options = offeredNow;
  }
  now ||= field;
  const ok = await put(page, { ...now, options: now.options || field.options }, pick.label, {}, { refind, key }).catch(() => false);
  if (!ok && unchosen(key)) return leftUnchosen(question, field, source, u);
  return { question, answer: pick.label, saved: u.saved.slice(0, 80), source: pick.closest || pick.disclosure ? 'closest-match' : 'ai-choice', status: ok ? 'filled' : 'failed', required: field.required, ...(pick.protected ? { protected: true } : {}),
    reason: `No choice had the words of your saved answer "${u.saved.slice(0, 40)}"; this one was chosen (${pick.how}).` };
}

// Error text on the page, sorted by owner. A field owns an alert its aria-describedby points at, and any alert inside its
// own Workday form field box. What no field owns is a page error (a banner). Runs inside the page.
function errorsOnPage(ids) {
  // The page reader's own rule (page.js): hidden, see-through or zero-size text is not on the page.
  const visible = (el) => {
    if (!el) return false;
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0.05 && r.width > 2 && r.height > 2;
  };
  const text = (e) => (e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim();
  const ALERT = '[data-automation-id="errorMessage"], [role="alert"], [data-automation-id="errorBanner"], [data-automation-id="inputAlert"]';
  const alerts = [...document.querySelectorAll(ALERT)].filter((a) => visible(a) && text(a));
  const owned = new Set();
  const fields = {};
  for (const id of ids) {
    const el = document.querySelector(`[data-sf="${id}"]`);
    if (!el) continue;
    const described = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean).map((x) => document.getElementById(x))
      .filter((d) => d && visible(d) && text(d) && (d.matches(ALERT) || /^error/i.test(d.id)));
    const box = el.closest('[data-automation-id^="formField-"], fieldset, .application-question, [role="group"]');
    const mine = [...new Set([...described, ...alerts.filter((a) => box && box.contains(a))])];
    mine.forEach((a) => owned.add(a));
    if (mine.length) fields[id] = [...new Set(mine.map(text))].join(' ').slice(0, 300);
  }
  // An alert inside another one (Workday's banner lists its messages) is part of it, not a second error.
  const loose = alerts.filter((a) => !owned.has(a) && ![...owned].some((o) => o.contains(a) || a.contains(o)) && !alerts.some((b) => b !== a && b.contains(a)));
  return { fields, page: [...new Set(loose.map(text))].join(' | ').slice(0, 600) };
}

// Every reason the page can't be sent on, one list for recovery, Next and Submit. Each entry has a stable code:
//   required_empty  a required field with nothing in it
//   not_kept        a fill the page didn't keep, and the field shows something (or is required)
//   no_match        a choice left unmade because no offered option says the saved answer, and the field is required (or shows something)
//   conflict        a protected choice the page already held that is not the saved answer; left as it was
//   not_found       a failed field that can't be found again after a redraw
//   upload_failed   the resume never showed as uploaded
//   invalid         the page marks the field invalid (aria-invalid)
//   field_error     the field has its own error message
//   page_error      an error on the page that no field owns (a banner)
//   unreadable      the page couldn't be read
// A failed optional field left empty sends nothing wrong, so it isn't on the list. page_error stops Submit; on Next it
// is only context (the site decides whether to move on, and a stall reports it).
// waiting: an invalid or field_error flag on a field a repair just fixed, still showing that verified value, and still
// the same flag the repair was answering (same code, same message). Many sites check a field again only when Next is
// clicked, so the flag outlives the fix. It stays on the list and stops Submit, but doesn't stop Next: the site gets to
// check it (and if it still refuses, the stall path reports it). A new or changed message is the site's answer to the
// repair, and stops Next.
// Returns { list, state } (the state it read, so callers don't read the page twice).
async function blockersOf(page, state = null) {
  state = state || await look(page).catch(() => null);
  if (!state) return { list: [{ code: 'unreadable', question: '', kind: '', shows: '', why: 'the page could not be read' }], state: null };
  const errs = await page.evaluate(errorsOnPage, state.fields.map((f) => f.id)).catch(() => ({ fields: {}, page: '' }));
  const list = [];
  const seen = new Set();
  // entry: the numbered job or school box the field is in ("Work Experience 2"), so repeated fields stay apart.
  const boxes = await boxLabels(page).catch(() => ({}));
  placeFields(state.fields, boxes);
  const placed = (f) => state.fields.find((x) => x.id === f.id) || f;
  const add = (code, f, why) => { const p = placed(f); seen.add(f.id); list.push({ code, id: f.id, entry: p.entry || '', position: p.position || 1, of: p.of || 1, question: f.question || '', kind: f.kind || '', shows: String(f.value || '').slice(0, 80), why }); };
  for (const u of unresolved.values()) {
    const now = await u.locate().catch(() => null);
    if (u.kind === 'file') { list.push({ code: 'upload_failed', id: now?.id, question: u.question, kind: 'file', shows: '', why: u.reason }); if (now) seen.add(now.id); continue; }
    if (!now) { list.push({ code: 'not_found', question: u.question, kind: u.kind, shows: '', why: u.reason }); continue; }
    if (u.required || now.value) add(u.code || 'not_kept', { ...now, question: u.question }, u.reason);
  }
  for (const f of state.fields) {
    if (seen.has(f.id) || aimedAtAi(f)) continue; // left blank on purpose: text aimed at an AI
    const error = errs.fields[f.id] || '';
    const code = f.invalid ? 'invalid' : error ? 'field_error' : '';
    if (code) {
      add(code, f, error || 'the page marks it invalid');
      const fix = repaired.get(f.id);
      if (fix && fix.value === String(f.value || '') && fix.signal === signalOf(list[list.length - 1])) {
        const last = list[list.length - 1];
        last.waiting = true;
        last.why += ' (repaired; waiting for the site to check it again)';
      }
    }
    else if (f.required && !f.value) { add('required_empty', f, 'required, and nothing is in it'); if (leftWhy.has(f.question)) list[list.length - 1].left = leftWhy.get(f.question); }
  }
  if (errs.page) list.push({ code: 'page_error', question: '', kind: '', shows: '', why: errs.page });
  return { list, state };
}
// What a flag says, to tell the flag a repair answered from a new one.
const signalOf = (b) => (b && ['invalid', 'field_error'].includes(b.code) ? `${b.code}|${b.why}` : '');
const stopsNext = (list) => list.filter((b) => b.code !== 'page_error' && !b.waiting);
const pageErrors = (list) => list.filter((b) => b.code === 'page_error').map((b) => b.why).join(' | ');

// The stop message, built from the list the same way every time.
function describe(label, list) {
  const q = (b) => b.question.slice(0, 60);
  const parts = [];
  const of = (...codes) => list.filter((b) => codes.includes(b.code));
  if (of('unreadable').length) parts.push('the page could not be read');
  if (of('required_empty').length) parts.push(`required field(s) left for you: ${of('required_empty').map((b) => `${q(b)}${b.left ? ` (${b.left.replace(/\.$/, '')})` : ''}`).join('; ')}`);
  if (of('conflict').length) parts.push(`already on the page and not your saved answer: ${of('conflict').map((b) => `${q(b)}: ${b.why}`).join('; ')}`);
  if (of('no_match').length) parts.push(`left for you to choose: ${of('no_match').map((b) => `${q(b)}: ${b.why}`).join('; ')}`);
  const bad = of('not_kept', 'not_found', 'upload_failed', 'incomplete_selection');
  if (bad.length) parts.push(`these didn't take the answer given: ${bad.map((b) => `${q(b)}${b.shows ? ` (shows "${b.shows.slice(0, 40)}")` : ''}: ${b.why}`).join('; ')}`);
  const flagged = of('invalid', 'field_error');
  if (flagged.length) parts.push(`the site flags: ${flagged.map((b) => `${q(b)}: ${b.why}`).join('; ')}`);
  if (of('page_error').length) parts.push(`the page shows: ${pageErrors(list)}`);
  return `${label}: ${parts.join('. ')}`;
}
// For the run report: the list without the in-page ids.
const reportOf = (list) => list.map(({ id, ...b }) => b);

// The field as the page shows it now: by the page reader's mark if it's still there, else the one field of the same
// kind and question. null when it's gone, when several fields could be it, or when the page can't be read.
async function current(page, field) {
  const state = await look(page).catch(() => null);
  if (!state) return null;
  const same = state.fields.find((f) => f.id === field.id && f.kind === field.kind);
  if (same) return same;
  const alike = state.fields.filter((f) => f.kind === field.kind && f.question === field.question);
  return alike.length === 1 ? alike[0] : null;
}

// The field with this page-reader mark and kind, or null: for fields whose label others share.
async function byId(page, field) {
  const state = await look(page).catch(() => null);
  return state ? state.fields.find((f) => f.id === field.id && f.kind === field.kind) || null : null;
}

const PHONE_Q = /\b(phone|mobile|cell|telephone|tel)\b/i;

// Workday and others keep the country code in a box of its own ("Country / Territory Phone Code": "United States of
// America (+1)"). The number box then takes the number without it: "+1 224-509-2130" there is "an invalid format".
// Only a leading +code (or 00code) that is the same code that box shows is taken off; anything else is left as it is.
const DIAL_BOX = /\b(country|territory)\b.*\b(phone|dial(ing)?|calling)\b.*\bcode\b|\b(dial(ing)?|calling|country) code\b/i;
export function withoutDialCode(answer, field, fields = []) {
  const s = String(answer ?? '').trim();
  const q = field?.question || '';
  if (!field || field.kind !== 'text' || !(field.type === 'tel' || PHONE_Q.test(q)) || DIAL_BOX.test(q) || /\bext(ension)?\b/i.test(q)) return s;
  const box = fields.find((f) => f && f.id !== field.id && DIAL_BOX.test(f.question || '') && /\+\s*\d/.test(String(f.value || '')));
  if (!box) return s;
  const code = /\+\s*(\d{1,4})/.exec(String(box.value))[1];
  const m = new RegExp(`^(?:\\+|00)\\s*${code}[\\s.\\-]*(?=[\\d(])`).exec(s);
  return m ? s.slice(m[0].length).trim() : s;
}

const PHONE_TEXT = /^[+\d().\s-]+$/;
const phoneDigits = (value) => String(value).replace(/\D/g, '');
const samePhoneDigits = (value, expected) => PHONE_TEXT.test(value) && phoneDigits(value) === expected;
const squash1 = (x) => String(x ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

// Pair a phone input with its selected calling code by the widget's shared ID prefix or its own field group. Next to
// such a box the number goes in as national digits only: the saved "+44 7700 900123", or what withoutDialCode left of
// it ("7700 900123"), becomes "7700900123". A number with another country's code is left alone ('').
async function nationalPhoneValue(el, field, answer) {
  const text = String(answer).trim();
  if (field.kind !== 'text' || !(field.type === 'tel' || PHONE_Q.test(field.question)) ||
    /extension|device type|country code|calling code/i.test(field.question) || !/^\+?[1-9(]/.test(text) || !PHONE_TEXT.test(text)) return '';
  const code = await el.evaluate(input => {
    const group = input.closest('fieldset, [role="group"]');
    const prefix = input.id.includes('--') ? input.id.split('--')[0] + '--' : '';
    const controls = [...document.querySelectorAll('input[id], select[id], button[id]')].filter(control => {
      if (control === input || !(group?.contains(control) || (prefix && control.id.startsWith(prefix)))) return false;
      const label = [...(control.labels || [])].map(node => node.textContent).join(' ') || control.getAttribute('aria-label') || '';
      return /\b(?:country\s+(?:phone\s+)?code|calling code|dial(?:ing)? code)\b/i.test(label);
    });
    if (controls.length !== 1) return '';
    const control = controls[0];
    const widget = control.closest('[data-automation-id="multiSelectContainer"]');
    const selected = widget ? [...widget.querySelectorAll('[data-automation-id="selectedItem"]')].map(node => node.textContent) :
      [control.selectedOptions?.[0]?.textContent || control.value || control.textContent];
    return selected.length === 1 ? /\+(\d{1,3})(?!\d)/.exec(selected[0])?.[1] || '' : '';
  }).catch(() => '');
  const digits = phoneDigits(text);
  if (!code || digits.length > 15) return '';
  if (text.startsWith('+') && !text.startsWith(`+${code}`)) return '';
  const national = text.startsWith('+') ? digits.slice(code.length) : digits;
  return (code === '1' ? national.length === 10 : national.length >= 6) ? national : '';
}

// A location box with its own suggestion list (Lever's "Current location"): the saved place is typed and the suggestion
// that names every part of it ("Example City, CA" -> "Example City, CA, USA") is clicked. Only location questions: any
// other text box, and a location no suggestion names in full, is filled as plain text as before (null).
const LOCATION_Q = /\b(location|city|town|where (are )?you (currently )?(located|live|based))\b/i;
async function fillSuggestion(page, el, field, answer) {
  if (!LOCATION_Q.test(field.question || '') || PHONE_Q.test(field.question || '')) return null;
  const selector = '[class*="dropdown-results" i], [class*="suggestion-list" i], [class*="suggestions" i], [class*="autocomplete-results" i]';
  const hasList = await el.evaluate((input, selector) => {
    let ancestor = input.parentElement;
    for (let depth = 0; ancestor && depth < 3; depth++, ancestor = ancestor.parentElement) {
      if (ancestor.querySelectorAll('input:not([type="hidden"]), select, textarea').length > 1) return false;
      if (ancestor.querySelector(selector)) return true;
    }
    return false;
  }, selector);
  if (!hasList) return null;
  await el.fill(String(answer));
  await el.evaluate((input, answer) => {
    for (const type of ['keydown', 'keyup']) input.dispatchEvent(new KeyboardEvent(type, { key: answer.slice(-1) || 'a', bubbles: true }));
  }, String(answer));
  let options = [];
  for (let wait = 0; wait < 24 && !options.length; wait++) {
    await sleep(250);
    options = await el.evaluate((input, selector) => {
      let ancestor = input.parentElement;
      for (let depth = 0; ancestor && depth < 3; depth++, ancestor = ancestor.parentElement) {
        const list = ancestor.querySelector(selector);
        if (!list) continue;
        return [...list.children].filter(node => node.getBoundingClientRect().width > 0 && node.innerText.trim())
          .map((node, index) => {
            const id = input.dataset.sf + '-' + index;
            node.setAttribute('data-sf-suggestion', id);
            return { id, text: node.innerText.trim() };
          });
      }
      return [];
    }, selector);
  }
  // Every part of the saved place must be in the suggestion: "Arlington, VA" never takes "Arlington, TX".
  const parts = String(answer).split(',').map((part) => M.normalize(part)).filter(Boolean);
  const names = (text) => { const t = ` ${M.normalize(text)} `; return parts.every((part) => t.includes(` ${part} `)); };
  const fitting = options.filter((option) => names(option.text));
  const index = fitting.length ? M.bestOption(fitting.map((option) => option.text), String(answer), []) : -1;
  if (index < 0) {
    await el.fill('');
    return null;
  }
  const label = fitting[index].text;
  const option = page.locator(`[data-sf-suggestion="${fitting[index].id}"]`);
  if (await page.evaluate((id) => document.querySelectorAll(`[data-sf-suggestion="${id}"]`).length, fitting[index].id) !== 1) { await el.fill(''); return null; }
  await option.click();
  await el.blur();
  return { textValue: label };
}

// Whether a field's value (as the page reader reads it) is what was put in.
// expect: what the fill did, when it knows: { picked: [option labels clicked] } or { checked: true/false }.
export function holds(kind, value, answer, { hints = [], alts = [], listed = false, fallback = '', expect = null, question = '', type = '', maxLength = 0 } = {}) {
  const v = squash1(value);
  const want = squash1(answer);
  const digits = (x) => x.replace(/\D/g, '');
  switch (kind) {
    case 'text':
    case 'textarea': {
      if (!want) return true;
      if (v === want) return true;
      if (canonicalProfile(answer, { question }) && canonicalProfile(value, { question }) === canonicalProfile(answer, { question })) return true;
      // A phone number the site formats its own way, (555) 555-0123 or +1 555 555 0123: only in a phone field.
      // The whole number must match; the only difference allowed is the US/Canada country code 1 added or dropped.
      if (type === 'tel' || PHONE_Q.test(question)) {
        const a = digits(want), b = digits(v);
        if (a.length >= 7 && (a === b || (a.length === 10 && b === `1${a}`) || (b.length === 10 && a === `1${b}`))) return true;
      }
      // A plain number the site writes with separators: 150000 is 150,000 (never a range: 100-200 is not 100200).
      if (/^[\d,.$\s]+$/.test(want) && /^[\d,.$\s]+$/.test(v) && Number(want.replace(/[,$\s]/g, '')) === Number(v.replace(/[,$\s]/g, ''))) return true;
      // Text cut by the box's own length limit.
      return maxLength > 0 && String(value).length === maxLength && want.startsWith(v);
    }
    case 'date': {
      // A year-first answer (2026-11-30) is compared month first, the way the box shows it.
      const nums = (x) => calendarParts(x) || (x.match(/\d+/g) || []).map(Number);
      const a = nums(want), b = nums(v);
      if (!a.length || !b.length) return false;
      // MM/YYYY into a month-year box, YYYY into a year box, or the full MM/DD/YYYY: the numbers match in order.
      return a.length === b.length ? a.every((n, i) => n === b[i]) : b.length > a.length && a.every((n, i) => n === b[b.length - a.length + i]);
    }
    case 'checkbox': {
      const on = expect && typeof expect.checked === 'boolean' ? expect.checked : YES.test(want);
      return (v === 'on') === on;
    }
    case 'select':
    case 'listbox':
    case 'multiselect':
    case 'radio':
    case 'checkgroup': {
      if (!v) return false;
      const shown = String(value).split(/\s*;\s*/).map(squash1).filter(Boolean);
      // Every option the fill clicked is what the field now shows.
      if (expect?.picked?.length) {
        if (expect.picked.every((p) => shown.includes(squash1(p)) || shown.some((value) => sameAnswer(value, p, { question })))) return true;
        // "How did you hear" (listed): any job site is true, so a site that ends up showing another job site than the
        // one clicked (Workday's "Job Board" list settling on "Indeed") still holds a true answer. Checked below by the
        // same rule as the fill. Every other question needs exactly what was clicked.
        if (!listed) return false;
      }
      return shown.some((part) => String(answer).split(/\s*;\s*/).some((a) => resolveChoice([part], a, { question }, { hints, alternates: alts, listed, fallback }).ok));
    }
    default:
      return true;
  }
}

// Choice fields return { picked: [labels] }, or { unresolved: why } when no offered option says the answer
// (resolveChoice): then nothing is chosen and the field is left as it was.
async function operate(page, field, answer, choice = {}, ctx = null) {
  const el = at(page, field.id);
  const choose = (options, said) => resolveChoice(options, said, field, choice);
  switch (field.kind) {
    case 'text':
    case 'textarea': {
      if (field.kind === 'text') {
        const suggestion = await fillSuggestion(page, el, field, answer);
        if (suggestion !== null) return suggestion;
      }
      const phoneValue = await nationalPhoneValue(el, field, answer);
      await el.fill(phoneValue || canonicalProfile(answer, field) || String(answer));
      await el.evaluate((e) => e.dispatchEvent(new Event('blur', { bubbles: true })));
      await el.blur().catch(() => {});
      return phoneValue ? { phoneValue } : {};
    }
    case 'select': {
      const c = choose(field.options, answer);
      if (!c.ok) return { unresolved: c.reason };
      await el.selectOption({ label: c.label });
      return { picked: [c.label] };
    }
    case 'checkbox': {
      // Yes ticks it; anything else leaves it unticked (a box ticked by itself is unticked).
      const on = YES.test(String(answer).trim());
      return (await tick(page, field.id, field.question, on)) ? { checked: on } : false;
    }
    case 'date': {
      // MM/DD/YYYY, MM/YYYY (work history) or YYYY (school years).
      // A year-first date (2026-11-30, 2026-11) is typed month first too.
      const parts = calendarParts(answer);
      const two = (n) => String(n).padStart(2, '0');
      const digits = !parts ? '' : parts.length === 3 ? two(parts[0]) + two(parts[1]) + parts[2] : parts.length === 2 ? two(parts[0]) + parts[1] : String(parts[0]);
      if (!digits) return false;
      // The real inputs can be zero-size under a drawn MM/DD/YYYY: click the drawn section, then focus the month.
      await el.evaluate((e) => { (e.parentElement || e).click(); e.focus(); });
      await sleep(200);
      await page.keyboard.type(digits, { delay: 60 });
      await page.keyboard.press('Tab');
      // Check it stuck (a redraw can wipe it); type it once more if not.
      const kept = () => el.evaluate((e) => { const w = e.closest('[data-automation-id="dateInputWrapper"], [role="group"]') || e.parentElement; return [...w.querySelectorAll('input')].every((i) => i.value); }).catch(() => false);
      await sleep(300);
      if (await kept()) return true;
      await el.evaluate((e) => { (e.parentElement || e).click(); e.focus(); }).catch(() => {});
      await sleep(200);
      await page.keyboard.type(digits, { delay: 60 });
      await page.keyboard.press('Tab');
      await sleep(300);
      return (await kept()) ? {} : false;
    }
    case 'radio':
    case 'checkgroup': {
      // Every part of the answer is settled before any box is ticked: a group is never left half filled. An answer
      // that is one of the options as it stands (a label with a ";" in it) is that option, not a list of parts.
      // A radio group takes one answer, so the whole saved answer must be one option: "Yes; No" is not "Yes".
      const parts = field.kind === 'radio' || choose(field.options, answer).ok ? [String(answer)] : String(answer).split(/\s*;\s*/).filter(Boolean);
      const picked = [];
      for (const part of parts) {
        const c = choose(field.options, part);
        if (!c.ok) return { unresolved: c.reason };
        picked.push(c.label);
      }
      for (const label of picked) if (!await tick(page, field.ids[field.options.indexOf(label)], label)) return false;
      return picked.length ? { picked } : false;
    }
    case 'listbox': {
      let options = await openOptions(page, field);
      let c = choose(options.map((o) => o.label), answer);
      if (!c.ok && field.searchable) {
        await el.fill(String(answer));
        for (let wait = 0; wait < 15; wait++) {
          await sleep(200);
          options = await page.evaluate(readOpenOptions);
          c = choose(options.map(option => option.label), answer);
          if (c.ok) break;
        }
      }
      if (!c.ok) { await closePopup(page); return { unresolved: c.reason }; }
      await at(page, options.find((o) => o.label === c.label).id).click();
      await sleep(300);
      // Workday sometimes ignores the first click (a redraw, an option under the fold): the same option again,
      // scrolled into view, then by keyboard. put() still checks what the field kept.
      if (!shows(await shownValue(page, field).catch(() => ''), c.label)) await selectLabel(page, field, c.label).catch(() => false);
      return { picked: [c.label] };
    }
    case 'multiselect': {
      if (field.controlledList) return fillAriaMultiselect(page, field, answer, choose, ctx);
      const said = String(answer).split(/\s*;\s*/)[0];
      const had = (await chosenIn(page, field).catch(() => '')).split(/\s*;\s*/).filter(Boolean);
      let why = '';
      // Every option the search showed, for the AI to choose among when none says the answer (aiPick).
      const seen = new Set();
      // Type to search, like a person would; if that finds nothing that says the answer, search by the answer's own
      // distinctive words (a list may name a school its own way: "Lakeside Üniversitesi"), then look through the whole list.
      const core = searchCore(said);
      for (const typed of [said, ...(core && core.toLowerCase() !== said.toLowerCase() ? [core] : []), '']) {
        try {
          await el.click();
          await el.fill(typed);
          if (typed) await el.press('Enter');
          await sleep(600);
          // Workday picks the only search match on Enter by itself: it has to say the answer. One that doesn't
          // ("Computer and Information Science" for "Computer Science") is taken back out, so the field is as it was.
          const auto = typed ? (await chosenIn(page, field)).split(/\s*;\s*/).filter((x) => x && !had.includes(x)) : [];
          auto.forEach((x) => seen.add(x));
          if (auto.length) {
            await closePopup(page);
            const c = choose(auto, said);
            if (c.ok) return { picked: [c.label] };
            why = `the site's own search picked "${auto.join('; ').slice(0, 60)}", which is not your saved answer "${said.slice(0, 40)}"; it was taken back out`;
            await removePills(page, field, auto);
            continue;
          }
          // Workday's empty-list text ("No Items.") is not a choice.
          const options = (await observeUntil(() => page.evaluate(readOpenOptions),
            (items) => choose(items.map((item) => item.label), said).ok)).filter((o) => !/^no items\.?$/i.test(o.label.trim()));
          if (!options.length) { if (!why) why = "the site's list has no match for your saved answer"; continue; }
          options.filter((o) => !o.parent).forEach((o) => seen.add(o.label));
          const c = choose(options.map((o) => o.label), said);
          if (!c.ok) { if (!why || c.near.length) why = c.reason; continue; }
          const top = options.find((o) => o.label === c.label);
          await at(page, top.id).click();
          // A category ("Job Sites") opens its own list: choose again inside it, by the same rule. The category only
          // says where to look; an entry is chosen only when it says the answer.
          let selected = c.label;
          if (top.parent) {
            const inner = await observeUntil(() => page.evaluate(readOpenOptions),
              (items) => choose(items.filter((item) => !item.parent).map((item) => item.label), said).ok);
            const d = choose(inner.filter((item) => !item.parent).map((o) => o.label), said);
            if (!d.ok) { why = `inside "${top.label.slice(0, 40)}", ${d.reason}`; break; }
            await at(page, inner.find((o) => o.label === d.label).id).click();
            selected = d.label;
          }
          // The chip Workday adds can read a little differently from the option clicked (a category path, other
          // spacing): a new chip that contains the option, or that says the saved answer, is the one kept.
          const keptAs = (value) => {
            const parts = value.split(/\s*;\s*/).filter(Boolean);
            if (parts.includes(selected)) return selected;
            const added = parts.filter((x) => !had.includes(x));
            const low = selected.toLowerCase();
            const near = added.find((x) => x.toLowerCase().includes(low));
            if (near) return near;
            const said2 = added.length ? choose(added, said) : null;
            return said2?.ok ? said2.label : null;
          };
          // Workday can redraw the clicked entry as a radio button with the same label that must be clicked to commit
          // it: that radio, and only that one, is clicked once while waiting for the chip.
          let confirmed = false;
          const picked = await observeUntil(async () => {
            const value = await chosenIn(page, field);
            if (!keptAs(value) && !confirmed) {
              const confirm = (await page.evaluate(readOpenOptions)).find((o) => o.radio && o.label === selected);
              if (confirm) {
                confirmed = true;
                const marked = await at(page, confirm.id).evaluate((row) => {
                  const radio = row.querySelector('[data-automation-id="radioBtn"], input[type="radio"], [role="radio"]');
                  if (radio) radio.setAttribute('data-sf-confirm', row.dataset.sf);
                  return !!radio;
                }).catch(() => false);
                if (marked) await page.locator(`[data-sf-confirm="${confirm.id}"]`).first().click().catch(() => {});
              }
            }
            return value;
          }, (value) => !!keptAs(value));
          await closePopup(page);
          const kept = keptAs(picked);
          if (kept) return { picked: [kept] };
          why = `The control did not retain "${selected}".`;
        } catch (e) {
          // After a pick was taken back out the search box can be slow to return: what was found so far stands.
          if (!why) throw e;
          break;
        }
      }
      await el.fill('').catch(() => {});
      await closePopup(page);
      return { unresolved: why || `no choice says your saved answer "${said.slice(0, 40)}"`, seen: [...seen].slice(0, 60) };
    }
    default:
      return false;
  }
}

// The words of a saved answer that tell it apart, for a list search: "Lakeside University" -> "Lakeside". Words every
// school or company name shares are dropped; an answer made only of them is kept whole.
const COMMON_NAME_WORDS = /\b(the|of|and|at|for|in|university|college|school|institute|academy|faculty|department|inc|llc|ltd|corp(oration)?|company)\b/gi;
export function searchCore(answer) {
  const core = String(answer || '').replace(COMMON_NAME_WORDS, ' ').replace(/[,.()&-]/g, ' ').replace(/\s+/g, ' ').trim();
  return core || String(answer || '').trim();
}

// The choices of a dropdown, read by opening and closing it, so the bank and the AI can pick among them.
async function optionsOf(page, field) {
  if (field.kind !== 'listbox' && field.kind !== 'multiselect') return field.options || [];
  const options = await openOptions(page, field).catch(() => []);
  await closePopup(page);
  if (field.kind === 'listbox' && options.length) await sleep(100);
  return options.map((o) => o.label).filter((o) => !/^(select one|select)$/i.test(o));
}

// Accepts a consent question: ticks the box, or picks the option that agrees. Returns what it chose, or ''.
async function accept(page, field) {
  if (field.kind === 'checkbox') return (await tick(page, field.id, field.question)) ? 'Accepted' : '';
  const i = acceptOption(field.options);
  if (i < 0) return '';
  const answer = field.options[i];
  return (await put(page, field, answer).catch(() => false)) ? answer : '';
}


// A protected choice field that already shows a value: { saved, reason } when that value is not the saved answer
// (by the same rule as every choice, resolveChoice), else null. With no saved answer there is nothing to compare.
async function prefilledConflict(page, field, bank) {
  if (!['select', 'listbox', 'radio', 'multiselect', 'checkgroup'].includes(field.kind)) return null;
  const f = { ...field };
  if (!isProtected({ question: f.question, options: [...(f.options || []), String(f.value)] })) return null;
  if (f.kind === 'listbox') f.options = await optionsOf(page, field);
  const clash = (saved) => ({ saved, reason: `the page already shows "${String(f.value).slice(0, 60)}", but your saved answer is "${saved.slice(0, 40)}"; it was left as it is` });
  if (f.kind === 'checkgroup') {
    const g = protectedChoice(f, bank);
    return g.label && g.label !== String(f.value) ? clash(g.label) : null;
  }
  const a = bankAnswer(f, bank);
  const saved = a && !a.skip ? String(a.answer || '') : '';
  if (!saved || resolveChoice([String(f.value)], saved, f, { fallback: a.fallback }).ok) return null;
  return clash(saved);
}

// Fills every empty field on the page it can. Returns what it did, field by field.
async function fillPage(page, state, ctx) {
  const done = [];
  const forAi = [];
  for (const field of state.fields) {
    // A protected choice the page already holds (a saved draft, a site preset) is checked against the saved answer.
    // One that says something else is kept as it is, and stops the run for you: it is never changed and never passed.
    // By the field itself, not its label: two questions with the same wording are both checked.
    if (field.value && !ctx.entryIds.has(`${state.step.n}:${field.id}`) && !ctx.checked.has(`${state.step.n}:${field.id}`)) {
      ctx.checked.add(`${state.step.n}:${field.id}`);
      const clash = await prefilledConflict(page, field, ctx.bank).catch(() => null);
      if (clash) {
        unresolved.set(`${field.kind}|${field.question}|${field.id}`, { question: field.question, kind: field.kind, required: !!field.required, locate: () => byId(page, field), reason: clash.reason, code: 'conflict', choice: {}, saved: clash.saved });
        done.push({ question: field.question, saved: clash.saved.slice(0, 80), source: 'bank', status: 'left', reason: `Not changed: ${clash.reason}.`, required: field.required, review: true, kind: field.kind });
      }
    }
    if (field.value || field.kind === 'file') continue;
    if (ctx.entryIds.has(`${state.step.n}:${field.id}`) || ctx.tried.has(`${state.step.n}:${field.question}`)) continue;
    ctx.tried.add(`${state.step.n}:${field.question}`);
    // Text aimed at an AI: left blank, never answered or sent to the AI, and the run goes on (owner, 2026-11-24).
    if (aimedAtAi(field)) { skipped.add(field.question); done.push({ question: field.question, status: 'skipped', reason: SKIPPED, required: field.required }); continue; }
    // On a page with job and school sections, their boxes come from experience.json only: bank entries such as
    // "From" or "I currently work here" are true for one job and wrong for every other box.
    if (ctx.experience && ctx.entryStep === `${state.step.n}:${state.step.name}` && ENTRY_PARTS.some(([, re]) => re.test(field.question))) {
      done.push({ question: field.question, status: 'left', reason: 'Job and school boxes are filled from experience.json only.', required: field.required });
      continue;
    }
    if (field.kind === 'listbox' || field.kind === 'multiselect') field.options = await optionsOf(page, field);
    let a = bankAnswer(field, ctx.bank);
    // A required consent the bank doesn't answer exactly is accepted: declining would end the application.
    if (field.required && isConsent(field) && !(a && a.kind === 'exact' && !a.skip)) {
      const ok = await accept(page, field);
      done.push({ question: field.question, answer: ok || undefined, source: 'accept', status: ok ? 'filled' : 'failed', required: true });
      if (ok) continue;
    }
    if (a && a.skip) { done.push({ question: field.question, status: 'skipped', reason: a.skip, required: field.required }); continue; }
    // The saved work-authorization answer is for the United States. A question about another country, or about the
    // role's country when the posting doesn't make it plain, is not answered from it: the missing fact is reported.
    if (a) {
      const scope = statusScope(field.question, field.options || [], ctx.jobText || '', ctx.jobRegion);
      if (!scope.ok) {
        const u = { question: field.question, kind: field.kind, required: !!field.required, locate: () => current(page, field), code: 'no_match', choice: {}, saved: String(a.answer),
          reason: `your saved answer is for the United States, and this needs a fact you have not saved: ${scope.fact}` };
        unresolved.set(`${field.kind}|${field.question}`, u);
        done.push({ ...leftUnchosen(field.question, field, a.source, u), missing: [scope.fact] });
        continue;
      }
    }
    // A check box is ticked only for its own question in the bank ("I have a preferred name" is not "Preferred name").
    // Boxes in a group: each box can be its own saved question ("No, I do not have a disability" = Yes). Tick those.
    if (field.kind === 'checkgroup' && !(a && a.kind === 'exact' && !/^(yes|no)$/i.test(String(a.answer).trim()))) {
      const ticks = field.options.map((o, i) => [i, bankAnswer({ question: o, kind: 'checkbox' }, ctx.bank)]).filter(([, b]) => b && b.kind === 'exact' && /^(yes|true|on)$/i.test(String(b.answer).trim()));
      if (ticks.length) {
        let ok = true;
        for (const [i] of ticks) ok = (await tick(page, field.ids[i], field.options[i])) && ok;
        if (!ok) unresolved.set(`${field.kind}|${field.question}`, { question: field.question, kind: field.kind, required: !!field.required, locate: () => current(page, field), reason: 'a box did not stay ticked' });
        done.push({ question: field.question, answer: ticks.map(([i]) => field.options[i]).join('; '), source: 'bank', status: ok ? 'filled' : 'failed', required: field.required });
        continue;
      }
      // A saved opt-out ("Decline to self-identify": Race/ethnicity, Gender, Veteran) also ticks the box that opts out,
      // even when the site words the question its own way, but only a box that is itself a complete opt-out, and only
      // when exactly one is ("I decline sponsorship" is not one). Any other loosely matched answer never ticks boxes.
      const optOut = a && isOptOut(String(a.answer)) ? savedOption(field.options, String(a.answer), field) : null;
      if (!optOut) {
        const saved = String(a?.answer || '');
        if (ctx.repair && disclosureOptOutOptions(field, saved, field.options).length) {
          const key = `${field.kind}|${field.question}`;
          unresolved.set(key, { question: field.question, kind: field.kind, required: field.required,
            locate: () => current(page, field), code: 'no_match', saved, reason: 'no approved opt-out matched the saved answer' });
          done.push(await pickOrLeave(page, ctx, field, key, field.question, a.source));
          continue;
        }
        // No saved answer ticks these boxes: a required group goes to the answer ladder (docs/no-stop-filler.md, step 4),
        // which answers with option labels ("A; B") that put() ticks; an optional one stays empty.
        if (field.required) forAi.push(field);
        else done.push({ question: field.question, status: 'left', reason: 'Optional boxes, not in the bank.', required: false, kind: field.kind, options: field.options });
        continue;
      }
      const ok = await put(page, field, optOut).catch(() => false);
      done.push({ question: field.question, answer: optOut, source: 'bank', status: ok ? 'filled' : 'failed', required: field.required });
      continue;
    }
    // A box is ticked from the bank only by its own question: a loose match is ignored, and the box is treated like one
    // the bank doesn't have (optional: left; required: the answer ladder decides, step 4).
    if (a && field.kind === 'checkbox' && a.kind !== 'exact') a = null;
    if (a) {
      let { answer, alternates } = a;
      // "How did you hear": once a list made us pick something other than the saved answer (no Indeed, so LinkedIn),
      // give that same answer everywhere else in this application.
      if (alternates && ctx.heard) { answer = ctx.heard; alternates = [ctx.heard, ...alternates]; }
      answer = field.kind === 'text' ? withoutDialCode(answer, field, state.fields) : answer;
      // "How did you hear" that already shows a job site (Ambient, Nov 18: Workday kept "Indeed" from before, the filler
      // still clicked the "Job Sites" category and flagged the field): any job site is true, so it stays as it is.
      if (a.listed && ['listbox', 'multiselect'].includes(field.kind)) {
        const already = await shownValue(page, field).catch(() => '');
        if (already && holds(field.kind, already, answer, { alts: alternates || [], listed: true, question: field.question })) {
          if (!ctx.heard) ctx.heard = already;
          done.push({ question: field.question, answer: already, source: a.source, status: 'filled', required: field.required, reason: 'The site already showed this job site; left as it was.' });
          continue;
        }
      }
      const ok = await put(page, field, answer, { hints: a.hints, alternates, listed: a.listed, fallback: a.fallback }, { ctx }).catch(() => false);
      // No option says the saved answer: the field is as it was, and the row says why. Required, it stops Next (the
      // blocker list has it); optional, it stays blank and is listed for review.
      const none = ok ? null : unchosen(`${field.kind}|${field.question}`);
      if (none) { done.push(await pickOrLeave(page, ctx, field, `${field.kind}|${field.question}`, field.question, a.source)); continue; }
      // Record what the page actually shows, which for a list can be an alternate.
      const shown = ok && ['listbox', 'multiselect', 'select'].includes(field.kind) ? await shownValue(page, field).catch(() => '') : '';
      if (alternates && shown && !ctx.heard) ctx.heard = shown;
      done.push({ question: field.question, answer: shown || answer, source: a.source, status: ok ? 'filled' : 'failed', required: field.required });
      continue;
    }
    // An optional box the bank doesn't cover stays unticked: that is an answer ("Still Student?" left = No).
    if (field.kind === 'checkbox' && !field.required) { done.push({ question: field.question, status: 'left', reason: 'Optional box, left unticked.', required: false }); continue; }
    // A required box that isn't a consent ("I am a current student") is a yes/no question: the AI works it out.
    if (field.kind === 'checkbox' && isConsent(field)) { done.push({ question: field.question, status: 'unknown', required: true }); continue; }
    // Optional questions the bank can't answer stay empty: no AI cost, and no guessing where nothing is needed.
    if (!field.required) { done.push({ question: field.question, source: 'left-blank', status: 'left', reason: 'left blank: optional, no saved answer', required: false }); continue; }
    forAi.push(field);
  }
  if (forAi.length && ctx.ai) {
    // Left for you, with why: the row, and the stop message and to-do if it is required.
    const leave = (field, reason, missing = []) => {
      leftWhy.set(field.question, reason);
      done.push({ question: field.question, status: 'unknown', reason, required: field.required, kind: field.kind, options: field.options || [], ...(missing.length ? { missing } : {}) });
    };
    // Work authorization and sponsorship: the country check a saved answer gets, before the AI is asked.
    // Identity questions go to the server too: it applies the answer tiers (owner's rule, 2026-11-24). Gender, race and
    // disability may get an AI answer (tier 3); veteran status only from something you saved (tier 2).
    const asked = forAi.filter((field) => {
      const scope = isWorkStatus(field.question) ? statusScope(field.question, field.options || [], ctx.jobText || '', ctx.jobRegion) : { ok: true };
      if (!scope.ok) leave(field, `Not answered: your answers are for the United States, and this needs a fact you have not given: ${scope.fact}`, [scope.fact]);
      return scope.ok;
    });
    let answers = {};
    try {
      if (asked.length) answers = await ctx.ai(asked.map((f) => ({ id: f.id, question: f.question, kind: f.kind === 'checkbox' ? 'check1' : f.kind, options: f.options || [], section: f.section })));
    } catch (e) {
      ctx.log(`AI: ${e.message}`);
    }
    for (const field of asked) {
      const a = answers[field.id];
      // The server (or the AI's own reading) found text aimed at an AI: left blank, and the run goes on.
      if (a?.status === 'skipped' || a?.status === 'ai_check') { skipped.add(field.question); done.push({ question: field.question, status: 'skipped', reason: a.reason || SKIPPED, required: field.required }); continue; }
      if (a?.status === 'needs_standard') { leave(field, NOT_COVERED); continue; }
      if (!a || a.status !== 'answered') { done.push({ question: field.question, status: 'unknown', reason: a ? a.reason : 'No AI answer.', required: field.required, kind: field.kind, options: field.options || [] }); continue; }
      const claims = isWorkStatus(field.question) && (field.options || []).length ? await statusClaimCheck(ctx, field, a) : { ok: true };
      if (!claims.ok) { leave(field, `Not answered: ${claims.why}.`, claims.missing || []); continue; }
      const ok = await put(page, field, a.answer).catch(() => false);
      const none = ok ? null : unchosen(`${field.kind}|${field.question}`);
      done.push(none ? leftUnchosen(field.question, field, 'ai', none) : { question: field.question, answer: a.answer, source: a.source || 'ai-guess', status: ok ? 'filled' : 'failed', required: field.required, ...(a.basis ? { basis: a.basis } : {}) });
    }
  } else {
    for (const field of forAi) done.push({ question: field.question, status: 'unknown', reason: ctx.ai ? '' : 'The AI is off.', required: field.required });
  }
  // The cover letter goes into a box labelled for it; the resume into the first other empty upload box (never the
  // cover letter's).
  const empty = state.fields.filter((f) => f.kind === 'file' && !f.value);
  const coverBox = empty.find((f) => COVER_BOX.test(f.question) && !RESUME_BOX.test(f.question));
  const upload = empty.find((f) => f !== coverBox);
  if (upload && ctx.resume) done.push(await attach(page, upload, ctx.resume, 'resume'));
  if (coverBox && ctx.coverLetter) done.push(await attach(page, coverBox, ctx.coverLetter, 'cover letter'));
  return done;
}

const COVER_BOX = /cover/i;
const RESUME_BOX = /resume|résumé|\bcv\b/i;

// Puts one file in one upload box. Counts only when the site itself lists the file (Workday shows it once the upload
// is done), never because the file box holds the selection. An error in the box, or no listing after waiting, is a
// failed upload. what: 'resume' or 'cover letter'.
async function attach(page, upload, file, what) {
  const name = file.split(/[\\/]/).pop(); // a Windows path has backslashes
  await at(page, upload.id).evaluate((input, sf) => {
    const box = input.closest('[data-automation-id^="formField-"], .file-upload, .application-question, [role="group"], fieldset') || input.parentElement?.parentElement;
    if (box) box.setAttribute('data-sf-upload', sf);
  }, upload.id).catch(() => {});
  let state = 'selected';
  for (let attempt = 0; attempt < 2 && state !== 'accepted' && !state.startsWith('rejected'); attempt++) {
    await at(page, upload.id).setInputFiles(file).catch(() => {});
    for (let i = 0; i < 10; i++) {
      await sleep(750);
      state = await uploadState(page, upload, name);
      if (state === 'accepted' || state.startsWith('rejected') || state === 'lost') break;
    }
    if (state === 'lost') break;
  }
  const why = { selected: 'The file was chosen, but the site never listed it as uploaded.', uploading: 'The upload did not finish.',
    lost: 'The upload box could not be found again to check it.' };
  if (state === 'accepted') unresolved.delete(`file|${upload.question}`);
  else unresolved.set(`file|${upload.question}`, { question: upload.question, kind: 'file', required: !!upload.required, locate: () => current(page, upload), reason: why[state] || `the site refused the file (${state.slice(10, 150)})` });
  return { question: upload.question, answer: name, source: what, status: state === 'accepted' ? 'filled' : 'failed', required: upload.required,
    ...(state === 'accepted' ? {} : { reason: why[state] || `The site refused the file (${state.slice(10, 150)}).` }) };
}

// Where a resume upload stands, from what the upload box shows: accepted (the site lists the file), rejected (an
// error), uploading, selected (only chosen), or lost (the box can't be found again).
async function uploadState(page, field, name) {
  return page.evaluate(({ sf, name }) => {
    let input = document.querySelector(`[data-sf="${sf}"]`);
    const marked = document.querySelector(`[data-sf-upload="${sf}"]`);
    if (!input && !marked) return 'lost';
    const box = marked || input.closest('[data-automation-id^="formField-"], .file-upload, .application-question, [role="group"]') || input.parentElement;
    const text = String(box.innerText || '');
    const error = [...box.querySelectorAll('[role="alert"], [data-automation-id*="rror"], [aria-invalid="true"]')].map((e) => e.innerText || '').join(' ').trim();
    if (error && /error|fail|too large|size|not supported|invalid|could not|unable/i.test(error)) return `rejected: ${error.slice(0, 140)}`;
    if (box.querySelector('[role="progressbar"]') || /\buploading\b/i.test(text)) return 'uploading';
    const listed = [...box.querySelectorAll('*')].some((e) => e !== input && !e.children.length && (e.textContent || '').includes(name));
    return listed ? 'accepted' : 'selected';
  }, { sf: field.id, name }).catch(() => 'lost');
}

// Workday puts a see-through layer over its buttons and redraws them, so a normal click can wait forever: try it
// briefly, then force it.
async function press(page, id, audit = null) {
  const el = at(page, id);
  const click = async (force) => {
    if (audit) await el.evaluate((button) => {
      const describe = (node) => node instanceof Element
        ? { tag: node.localName, role: node.getAttribute('role'), automationId: node.getAttribute('data-automation-id') }
        : null;
      const rect = button.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      const trace = { hit: describe(hit), covered: hit ? !button.contains(hit) : null, events: [] };
      const listen = (event) => trace.events.push({
        type: event.type, reachedButton: event.composedPath().includes(button) || event.submitter === button,
        target: describe(event.target),
      });
      for (const type of ['pointerdown', 'click', 'submit']) window.addEventListener(type, listen, true);
      window.__sfSignInTrace = () => {
        for (const type of ['pointerdown', 'click', 'submit']) window.removeEventListener(type, listen, true);
        delete window.__sfSignInTrace;
        return trace;
      };
    }, undefined, { timeout: 1000 }).catch(() => {});
    let ok = false;
    let reason;
    try {
      await el.click({ force, timeout: 4000 });
      ok = true;
    } catch (error) {
      const message = String(error?.message || '');
      reason = /intercepts pointer/i.test(message) ? 'another element intercepted the click'
        : /not enabled|disabled/i.test(message) ? 'control disabled'
        : /not visible|outside of the viewport/i.test(message) ? 'control not visible or outside viewport'
        : /detached/i.test(message) ? 'control detached during redraw'
        : error?.name === 'TimeoutError' ? 'click timed out' : 'browser rejected click';
    }
    if (audit) {
      const trace = await page.evaluate(() => window.__sfSignInTrace?.()).catch(() => null);
      audit({ type: 'signin.click', id, force, ok, reason, trace });
    }
    return ok;
  };
  return await click(false) || await click(true);
}

export const VERIFY_FIRST = /verify your (account|email)( address)? before|account (has )?not (yet )?been verified|account is not (yet )?verified|request a verification email/i;

// Is the person past sign-in? No password box, and not Workday's "Sign in with Google / Sign in with email" choices,
// which have no password box either (Accenture, Dec 20). A page that can't be read counts as not yet.
export const signedIn = (page) => look(page).then((state) => !state.passwords.length && !state.buttons.some(emailSignIn), () => false);

// The sign-in form as the page shows it now, signed in to again: while the person confirms the account by email,
// filler/workday/run.js tries this every 20 seconds, so they never have to press Done (DraftKings, Nov 17).
export async function signInAgain(page, email, password, audit = () => {}, origin = new URL(page.url()).origin) {
  const leftSite = (state) => new URL(state.url).origin !== origin;
  let state = await observeUntil(() => look(page),
    (current) => leftSite(current) || current.captcha || current.passwords.length || current.buttons.some(emailSignIn) || aiCheckOn(current), 5000);
  if (leftSite(state)) return { ok: false, reason: 'Sign-in moved to a different site.' };
  if (state.captcha || aiCheckOn(state)) return { ok: false, reason: 'The sign-in page requires human verification.' };
  const chooser = !state.passwords.length && state.buttons.find(emailSignIn);
  if (chooser) {
    await at(page, chooser.id).click();
    state = await settle(page, state, 5000);
    if (leftSite(state)) return { ok: false, reason: 'Sign-in moved to a different site.' };
    if (state.captcha || aiCheckOn(state)) return { ok: false, reason: 'The sign-in page requires human verification.' };
  }
  return signInWith(page, state, email, password, audit);
}

// Signs in with a saved account: email, password, then the sign-in button. Returns { ok, reason }, with
// verify: true when the site wants the account confirmed by email first.
export async function signInWith(page, state, email, password, audit = () => {}) {
  const target = async (button, stage) => {
    const control = at(page, button.id);
    audit({ type: 'signin.target', stage, id: button.id, label: button.label, automationId: button.auto,
      visible: await control.isVisible().catch(() => false), enabled: await control.isEnabled({ timeout: 1000 }).catch(() => false) });
    return press(page, button.id, audit);
  };
  const recordState = (stage, current) => audit({ type: 'signin.screen', stage, step: current.step?.name,
    passwordFields: current.passwords.length, hasError: Boolean(current.errors),
    verificationPrompt: VERIFY_FIRST.test(`${current.errors} ${current.body}`) });
  recordState('initial', state);
  // A sign-up form (Workday's "Create Account", password twice): open its Sign In form first.
  if (state.passwords.length >= 2) {
    const link = state.buttons.find((b) => /signInLink/.test(b.auto)) || [...state.buttons].reverse().find((b) => /^sign ?in$/i.test(b.label));
    if (!link) return { ok: false, reason: 'Found a sign-up form but no way to its sign-in form.' };
    await target(link, 'open_sign_in');
    state = await settle(page, state, 5000);
    recordState('after_open_sign_in', state);
    if (state.passwords.length !== 1) return { ok: false, reason: 'Could not open the sign-in form.' };
  }
  const box = state.fields.find((f) => f.kind === 'text' && (f.type === 'email' || /e-?mail|user ?name/i.test(f.question)));
  if (!box || !state.passwords.length) return { ok: false, reason: 'No sign-in form found.' };
  await at(page, box.id).fill(email);
  await at(page, state.passwords[0]).fill(password);
  // Prefer the form's own button: Workday also has a Sign In button up in the page header.
  const go = state.buttons.find((b) => /signInSubmitButton/.test(b.auto)) || [...state.buttons].reverse().find((b) => /^(sign ?in|log ?in|continue)$/i.test(b.label));
  if (go) await target(go, 'submit_sign_in');
  else {
    await at(page, state.passwords[0]).press('Enter');
    audit({ type: 'signin.enter', stage: 'submit_sign_in', ok: true });
  }
  let after = await settle(page, state);
  recordState('after_submit_sign_in', after);
  // Nothing happened: press Enter in the password box, the way a person would.
  if (go && after.passwords.length && !after.errors && !VERIFY_FIRST.test(after.body)) {
    const ok = await at(page, state.passwords[0]).press('Enter').then(() => true, () => false);
    audit({ type: 'signin.enter', stage: 'fallback', ok });
    after = await settle(page, after);
    recordState('after_enter', after);
  }
  if (VERIFY_FIRST.test(`${after.errors} ${after.body}`)) return { ok: false, verify: true, reason: 'The site wants the account verified by email before you sign in.' };
  if (after.passwords.length && after.errors) return { ok: false, reason: `Sign-in refused: ${after.errors}` };
  if (after.passwords.length) return { ok: false, reason: 'Still on the sign-in form after signing in.' };
  if (after.buttons.some(emailSignIn)) return { ok: false, reason: 'Returned to the sign-in choices after signing in.' };
  return { ok: true };
}

// ---------- Work Experience and Education ("Add" sections) ----------
// Finds the Add button that belongs to a section ("Work Experience", "Education"): the first Add / Add Another
// button after the section's heading and before the next heading.
const addButtonOf = (page, titles) => page.evaluate((titles) => {
  const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const heads = [...document.querySelectorAll('h1, h2, h3, h4, h5, legend, [role="heading"]')];
  let title = '';
  const head = heads.find((h) => (title = titles.find((t) => clean(h.innerText).toLowerCase() === t.toLowerCase())));
  if (!head) return null;
  const nextHead = heads.find((h) => head.compareDocumentPosition(h) & Node.DOCUMENT_POSITION_FOLLOWING && h !== head && !/^\S+ \d+$/.test(clean(h.innerText)) && !h.closest('[role="group"]') && !(head.parentElement && head.parentElement.contains(h) && /\d+$/.test(clean(h.innerText))));
  for (const b of document.querySelectorAll('button, [role="button"]')) {
    if (!(head.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    if (nextHead && !(b.compareDocumentPosition(nextHead) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
    const label = clean(b.innerText || b.getAttribute('aria-label'));
    if (/^add( another)?$/i.test(label) || new RegExp('^add (another )?' + title + '$', 'i').test(clean(b.getAttribute('aria-label')))) {
      const root = document.documentElement;
      let n = Number(root.dataset.sfN || 0);
      if (!b.dataset.sf) { b.dataset.sf = String(++n); root.dataset.sfN = String(n); }
      return b.dataset.sf;
    }
  }
  return null;
}, titles);

// Which part of an entry a field is, by its label.
const WORK_PARTS = [
  ['title', /job title|^title|position/i], ['company', /company|employer/i], ['location', /location|city/i],
  ['current', /currently work|current(ly)? (job|employ|position)|i work here/i], ['from', /^from|start/i], ['to', /^to$|^to\b|end date/i],
  ['description', /description|responsibilit|duties|summary/i],
];
const SCHOOL_PARTS = [
  ['school', /school|university|college|institution/i], ['degree', /degree/i], ['field', /field of study|major|discipline/i],
  ['gpa', /gpa|grade average|overall result/i], ['from', /^from|first year|start/i], ['to', /^to$|^to\b|last year|end|graduat/i],
];
const ENTRY_PARTS = [...WORK_PARTS, ...SCHOOL_PARTS].filter(([part]) => part !== 'location');
// The headings sites use for the two sections ("Add a Job" on Buildertrend).
const WORK_TITLES = ['Work Experience', 'Add a Job', 'Employment History', 'Employment', 'Experience', 'Jobs', 'Work History'];
const SCHOOL_TITLES = ['Education', 'Add Education', 'Schools', 'Education History'];

// Each field's numbered box ("Add a Job 2", "Work Experience 1", "Education 1"): the last numbered heading above it.
// A box is found again by this label after Workday redraws it, when its fields are new elements.
const boxLabels = (page) => page.evaluate(() => {
  const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const heads = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6, legend, [role="heading"]')].filter((h) => /\S\s+\d{1,2}$/.test(clean(h.innerText)));
  const out = {};
  for (const el of document.querySelectorAll('[data-sf]')) {
    let label = '';
    for (const h of heads) if (h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) label = clean(h.innerText);
    if (label) out[el.dataset.sf] = label;
  }
  return out;
});

// The job or school boxes on the page, by label, with their fields; only boxes that have the anchor (a job title or
// company, a school), so a page's other numbered headings don't count.
async function boxesOn(page, parts, anchor) {
  const state = await look(page);
  const labels = await boxLabels(page);
  const boxes = new Map();
  for (const f of state.fields) {
    const label = labels[f.id];
    const part = (parts.find(([, re]) => re.test(f.question)) || [])[0];
    if (!label || !part) continue;
    if (!boxes.has(label)) boxes.set(label, { label, parts: new Set(), fields: [] });
    boxes.get(label).parts.add(part);
    boxes.get(label).fields.push({ ...f, part });
  }
  return [...boxes.values()].filter((b) => anchor.some((a) => b.parts.has(a)));
}

// Fills one job or school box from experience.json. "I currently work here" is set first, because Workday redraws the
// box when it changes (its fields become new elements and a typed From is wiped); the box is then read again by label.
async function fillBox(page, ctx, item, label, parts, anchor) {
  const done = [];
  const name = item.company || item.school || label;
  const find = async () => (await boxesOn(page, parts, anchor)).find((b) => b.label === label)?.fields || [];
  let fields = await find();
  const current = fields.find((f) => f.part === 'current');
  if (current) {
    // A current-job toggle can replace the entire box, including the checkbox, so it is found again after each try.
    // Workday hides the real box under a drawn one: if checking it didn't stick, its label is clicked instead.
    const want = !!item.current;
    const currentBox = async () => (await find()).find((f) => f.part === 'current');
    const isSet = async (f) => !!f && (await at(page, f.id).isChecked().catch(() => null)) === want;
    await at(page, current.id).setChecked(want, { force: true }).catch(() => {});
    await sleep(700);
    let refreshedCurrent = await currentBox();
    if (refreshedCurrent && !await isSet(refreshedCurrent)) {
      await at(page, refreshedCurrent.id).evaluate((e) => { const l = e.id && document.querySelector(`label[for="${CSS.escape(e.id)}"]`); (l || e).click(); }).catch(() => {});
      await sleep(700);
      refreshedCurrent = await currentBox();
    }
    const ok = await isSet(refreshedCurrent);
    ctx.boxValues.set(`${ctx.step}|${label}|${current.question}`, item.current ? 'Yes' : 'No');
    done.push({ question: `${name}: ${current.question}`, answer: item.current ? 'Yes' : 'No', source: 'experience', status: ok ? 'filled' : 'failed', required: current.required, blocking: true });
    await sleep(700);
    fields = await find();
  }
  for (const part of ['title', 'company', 'location', 'from', 'to', 'description', 'school', 'degree', 'field', 'gpa']) {
    for (const f of fields.filter((x) => x.part === part)) {
      // Found by label and part each time, so a redraw between fields can't send an answer to the wrong box.
      const field = (await find()).find((x) => x.part === part && x.question === f.question) || f;
      ctx.tried.add(`${ctx.step}:${field.question}`);
      ctx.entryIds.add(`${ctx.step}:${field.id}`); // ids start over on a new page: keyed by step
      if (part === 'to' && item.current) continue;
      const answer = item[part];
      // What experience.json says for this box's field: the only saved answer an AI repair may adapt for it.
      ctx.boxValues.set(`${ctx.step}|${label}|${field.question}`, answer ?? '');
      if (answer === undefined || answer === null || answer === '') {
        done.push({ question: `${name}: ${field.question}`, status: 'left', reason: 'Not in experience.json.', required: field.required });
        continue;
      }
      // A degree's other names ("B.S." is "Bachelor of Science"); every other choice here takes the saved words.
      const choice = part === 'degree' ? { alternates: degreeNames(answer) } : {};
      // A search list (Field of Study) that already shows a choice keeps it: Workday hides its search box once one is
      // picked, and typing again would add a second one. It counts as filled only when it says the saved value; a
      // nearby wording ("Computer and Information Science" for "Computer Science") is left as it is and listed for
      // review.
      if (field.kind === 'multiselect' && field.value) {
        const same = resolveChoice(String(field.value).split(/\s*;\s*/), answer, field, choice).ok;
        done.push(same ? { question: `${name}: ${field.question}`, answer: String(field.value).slice(0, 80), source: 'experience', status: 'filled', reason: 'Already chosen on the page.', required: field.required }
          : { question: `${name}: ${field.question}`, saved: String(answer).slice(0, 80), source: 'experience', status: 'left', required: field.required, review: true,
            reason: `The page already shows "${String(field.value).slice(0, 60)}", which is not your saved "${String(answer).slice(0, 40)}"; it was left as it is.` });
        continue;
      }
      if (field.kind === 'listbox' || field.kind === 'multiselect') field.options = await optionsOf(page, field);
      // Checked in this box: "From" is in every job box, so only the box's own heading says which one it is.
      const refind = async () => (await find()).find((x) => x.part === part && x.question === field.question) || null;
      const key = `${label}|${part}|${field.question}`;
      const ok = await put(page, field, answer, choice, { refind, key }).catch(() => false);
      // A list with no option that says the saved value (a Degree list of "Bachelor of Science", "Bachelor of Arts"
      // for a saved "Bachelor's"): nothing is chosen. A required one stops Next through the blocker list.
      const none = ok ? null : unchosen(key);
      if (none) {
        const education = parts === SCHOOL_PARTS ? ['school', 'degree', 'field', 'from', 'to'].filter((k) => item[k]).map((k) => `${k}: ${String(item[k]).slice(0, 120)}`).join('; ') : '';
        done.push(await pickOrLeave(page, ctx, education ? { ...field, education } : field, key, `${name}: ${field.question}`, 'experience', refind));
        continue;
      }
      done.push({ question: `${name}: ${field.question}`, answer: String(answer).slice(0, 80), source: 'experience', status: ok ? 'filled' : (parts === SCHOOL_PARTS && !field.required ? 'left' : 'failed'), ...(ok ? {} : { reason: 'Could not fill the saved experience value; review this field.' }), required: field.required });
    }
  }
  for (const f of await find()) ctx.entryIds.add(`${ctx.step}:${f.id}`);
  return done;
}

// Puts one entry per job or school on the page: first into the empty numbered boxes the site already shows, then one
// Add each, filling the box whose number is new.
async function addEntries(page, ctx, titles, items, parts, anchor) {
  const done = [];
  let next = 0;
  const existing = await boxesOn(page, parts, anchor);
  if (existing.length > items.length) return [{ question: titles[0], status: 'failed', reason: 'Extra saved history needs review.', required: false, blocking: true }];
  for (const box of existing) {
    if (next >= items.length) break;
    done.push(...await fillBox(page, ctx, items[next++], box.label, parts, anchor));
  }
  for (; next < items.length; next++) {
    const add = await addButtonOf(page, titles);
    if (!add) { done.push({ question: titles[0], status: 'failed', reason: 'Cannot add missing history.', required: false }); break; }
    const seen = new Set((await boxesOn(page, parts, anchor)).map((b) => b.label));
    await press(page, add);
    let fresh = null;
    for (let i = 0; i < 15 && !fresh; i++) { await sleep(400); fresh = (await boxesOn(page, parts, anchor)).find((b) => !seen.has(b.label)); }
    if (!fresh) { done.push({ question: `${titles[0]}: Add`, status: 'failed', reason: 'Clicking Add showed no new numbered box.', required: false }); break; }
    await sleep(500);
    done.push(...await fillBox(page, ctx, items[next], fresh.label, parts, anchor));
  }
  return done;
}

// Fills the Work Experience and Education sections of a page, once, if they're empty.
// Skills ("Type to Add Skills"): from the skills list in experience.json only, never made up. The ones the job
// posting mentions go first, up to MAX_SKILLS. Each is typed into Workday's search and taken only when the site offers
// that skill by name ("React" may become "React.js", "AWS" "Amazon Web Services (AWS)"); one it doesn't offer is skipped.
const MAX_SKILLS = 15;
const SKILL_Q = /\bskills?\b/i;
const squash = (t) => String(t).toLowerCase().replace(/\s+/g, ' ').trim();
// The same skill by name: "React" is "React.js", "REST API" is "REST APIs", "Docker" is "Docker (Software)", "AWS" is
// "Amazon Web Services (AWS)", "C#" is "C Sharp (Programming Language)" or "C# Programming". A longer name is another
// skill: "SQL Server" is not "SQL Server Reporting Services".
const SKILL_SPELLINGS = [[/\bc ?sharp\b/g, 'c#'], [/\bf ?sharp\b/g, 'f#'], [/\b(dot ?net|\.net framework)\b/g, '.net'],
  [/\bpostgres\b/g, 'postgresql'], [/\bnodejs\b/g, 'node.js'], [/\bgolang\b/g, 'go']];
const GENERIC_WORDS = /\b(programming languages?|programming|languages?|frameworks?|software|development|technology|platform)\b/g;
const skillBase = (t) => {
  let x = squash(t);
  for (const [re, to] of SKILL_SPELLINGS) x = x.replace(re, to);
  return x.replace(/\s*\(([^)]*)\)\s*$/, (m, inner) => (inner.replace(GENERIC_WORDS, '').trim() ? m : ''))
    .replace(GENERIC_WORDS, ' ').replace(/\s+/g, ' ').trim()
    .replace(/\s*\([^)]*\)$/, '').replace(/\.?js$/, '').replace(/s$/, '');
};
export function skillFits(label, skill) {
  const l = squash(label), k = squash(skill);
  return !!k && (skillBase(l) === skillBase(k) || l.includes(`(${k})`));
}
// The job's tech stack (the tools the AI read off the posting, the same ones the tailored resume gets) first, then
// your skills the posting mentions, then the rest of your list. Each name once.
export function skillsForJob(skills, jobText = '', max = MAX_SKILLS, techStack = []) {
  const text = ` ${squash(jobText)} `;
  const mentioned = (k) => { const esc = squash(k).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); return new RegExp(`(^|[^a-z0-9])${esc}(?![a-z0-9#+])`).test(text); };
  const clean = (list) => (list || []).map((x) => String(x).trim()).filter(Boolean);
  const mine = clean(skills);
  const out = [];
  for (const k of [...clean(techStack), ...mine.filter(mentioned), ...mine]) if (!out.some((o) => skillFits(o, k))) out.push(k);
  return out.slice(0, max);
}
// Removes chosen items from a search list by their delete mark (Workday's DELETE_charm), or by Delete on the item.
async function removePills(page, field, labels) {
  for (const label of labels) {
    const done = await at(page, field.id).evaluate((el, text) => {
      const box = el.closest('[data-automation-id="multiSelectContainer"]') || el.closest('[data-automation-id^="formField-"]') || el.parentElement;
      const pill = [...box.querySelectorAll('[data-automation-id="selectedItem"]')].find((x) => x.textContent.trim() === text);
      if (!pill) return true;
      const charm = pill.querySelector('[data-automation-id="DELETE_charm"]') || pill.closest('li')?.querySelector('[data-automation-id="DELETE_charm"]');
      if (charm) { charm.click(); return true; }
      pill.focus();
      return false;
    }, label).catch(() => true);
    if (!done) await page.keyboard.press('Delete').catch(() => {});
    await sleep(300);
  }
}
async function fillSkills(page, ctx, skills) {
  const state = await look(page);
  const field = state.fields.find((f) => f.kind === 'multiselect' && SKILL_Q.test(f.question));
  if (!field) return [];
  ctx.tried.add(`${ctx.step}:${field.question}`);
  ctx.entryIds.add(`${ctx.step}:${field.id}`);
  const pills = async () => (await chosenIn(page, field).catch(() => '')).split(/\s*;\s*/).filter(Boolean);
  const added = [], skipped = [];
  for (const skill of skillsForJob(skills, ctx.jobText, MAX_SKILLS, ctx.techStack)) {
    const have = await pills();
    if (have.some((p) => skillFits(p, skill))) { added.push(skill); continue; }
    const el = at(page, field.id);
    try {
      await el.click();
      await el.fill(skill);
      await el.press('Enter');
      await sleep(800);
      // Enter may already have taken the right one. If not, pick the offered one that is this skill from the results
      // (Workday keeps them open; only the top few exist on the page, which is where the best match is).
      const fresh = (list) => list.some((p) => !have.includes(p) && skillFits(p, skill));
      if (!fresh(await pills())) {
        const options = await observeUntil(() => page.evaluate(readOpenOptions),
          (items) => items.some((item) => !item.parent && !have.includes(item.label) && skillFits(item.label, skill)));
        // Search can return dozens ("C#" gives 31): of the ones that are this skill, the plainest name.
        // Never one already chosen: in Workday's checkbox list a second click would untick it.
        const chosen = await pills();
        const pick = options.filter((o) => !o.parent && !chosen.includes(o.label) && skillFits(o.label, skill)).sort((a, b) => a.label.length - b.label.length)[0];
        if (pick) {
          await at(page, pick.id).click();
          await observeUntil(pills, fresh);
        }
      }
      // Enter takes Workday's top result, which can be another skill ("JavaScript" for "Java"): take those back out.
      const wrong = (await pills()).filter((p) => !have.includes(p) && !skillFits(p, skill));
      if (wrong.length) await removePills(page, field, wrong);
      const now = await pills();
      if (now.some((p) => !have.includes(p) && skillFits(p, skill))) added.push(skill);
      else skipped.push(skill);
    } catch { skipped.push(skill); }
    await el.fill('').catch(() => {});
    await closePopup(page);
  }
  return [{ question: field.question, answer: added.join('; ').slice(0, 200), source: 'experience', status: added.length ? 'filled' : 'left',
    ...(skipped.length ? { reason: `Not offered by the site: ${skipped.join(', ').slice(0, 150)}` } : {}), required: field.required }];
}

async function fillExperience(page, state, ctx) {
  const exp = ctx.experience;
  if (!exp || ctx.experienceDone) return [];
  const hasSections = await page.evaluate((titles) => [...document.querySelectorAll('h1, h2, h3, h4, h5, legend, [role="heading"]')]
    .some((h) => titles.includes((h.innerText || '').replace(/\s+/g, ' ').trim().toLowerCase())),
  [...WORK_TITLES, ...SCHOOL_TITLES].map((t) => t.toLowerCase()));
  if (!hasSections) return [];
  ctx.entryStep = `${state.step.n}:${state.step.name}`; // actual history sections, not employment wording in disclosures
  const done = [];
  if (exp.jobs?.length) done.push(...await addEntries(page, ctx, WORK_TITLES, exp.jobs, WORK_PARTS, ['title', 'company']));
  if (exp.education?.length) done.push(...await addEntries(page, ctx, SCHOOL_TITLES, exp.education, SCHOOL_PARTS, ['school']));
  if (exp.skills?.length || ctx.techStack?.length) done.push(...await fillSkills(page, ctx, exp.skills || []));
  if (done.length) ctx.experienceDone = true;
  return done;
}

// Ask only when ordinary filling or navigation failed. Repeated evidence cannot loop forever.
// The identity a failed fill was recorded under (a job field knows its box), so a repair that checks out clears that
// very failure. Fields that never failed get the plain one.
async function identityOf(field) {
  for (const [key, u] of unresolved) {
    if (u.kind !== field.kind) continue;
    const now = await u.locate().catch(() => null);
    if (now && now.id === field.id) return { key, refind: u.locate, code: u.code || '', choice: u.choice || {} };
  }
  return {};
}

// A text box still showing something other than what was meant ("90000200000" for "90000-200000") is emptied before the
// run stops: a wrong value must not sit there to be saved with the draft or sent later. The report keeps what it showed.
async function clearUnkept(page, list, ctx) {
  for (const b of list) {
    if (b.code !== 'not_kept' || !b.id || !['text', 'textarea'].includes(b.kind) || !b.shows) continue;
    const cleared = await at(page, b.id).fill('').then(() => true, () => false);
    ctx.log(`${cleared ? 'Cleared' : 'Could not clear'} "${b.question.slice(0, 60)}": it showed "${b.shows.slice(0, 40)}"`);
  }
}

// One Workday dropdown through the field agent. True when the field now holds an answer its policy accepts (agentPolicy:
// any closest option for ordinary questions; your answer or an equal decline, and for race the first real option, on
// identity questions; only your saved answer on work authorization and consent).
const AGENT_FIELDS = 8; // per page
async function agentFix(page, ctx, field, list, filled) {
  const key = `${ctx.step}:agent|${field.kind}|${field.question}|${field.position || 1}`;
  ctx.agentTried ||= new Set();
  if (ctx.agentTried.has(key) || [...ctx.agentTried].filter((k) => k.startsWith(`${ctx.step}:`)).length >= AGENT_FIELDS) return false;
  ctx.agentTried.add(key);
  const options = await optionsOf(page, field).catch(() => field.options || []);
  const policy = agentPolicy(field, options, ctx.bank, { jobText: ctx.jobText || '', jobRegion: ctx.jobRegion });
  if (!policy) return false;
  const e = journal(ctx, field);
  e.eligible = true; e.ineligible = '';
  ctx.log(`Field agent: ${field.question.slice(0, 60)}`);
  const r = await fieldAgent(page, field, { ask: ctx.agent, policy, log: ctx.log, url: ctx.url || '' }).catch(() => ({ ok: false, why: 'the field agent failed', history: [] }));
  const attempt = { action: 'agent', value: String(r.value || '').slice(0, 80), verdict: r.ok ? 'accepted' : 'refused', verified: !!r.ok,
    reason: r.ok ? (r.how === 'fallback' ? `the filler picked "${String(policy.fallback).slice(0, 60)}" itself (${policy.mode === 'race' ? 'your race fallback' : 'the known option, retried'})` : r.how === 'preferred' ? 'the filler took the first offered option in your order (saved answer, then Indeed, LinkedIn, ...)' : `the AI settled it in ${r.rounds} round(s)`) : r.why };
  e.attempts.push(attempt);
  ctx.audit.repair(ctx.pageLabel, field.question, attempt);
  if (r.aiCheck) { skipped.add(field.question); filled.push({ question: field.question, status: 'skipped', reason: SKIPPED, required: field.required }); return false; }
  if (!r.ok) { ctx.log(`Field agent could not settle "${field.question.slice(0, 60)}": ${r.why}`); return false; }
  // The failure it fixed comes off the list Next and Submit check.
  for (const [k, u] of [...unresolved]) {
    const now = await u.locate().catch(() => null);
    if ((now && now.id === field.id) || (u.kind === field.kind && u.question === field.question)) unresolved.delete(k);
  }
  const blocker = list.find((b) => b.id === field.id);
  repaired.set(field.id, { value: String(r.value), signal: signalOf(blocker) });
  const fallback = !!policy.first && shows(r.value, policy.first);
  filled.push({ question: field.question, answer: r.value, saved: String(policy.saved || '').slice(0, 80), source: 'ai-agent', status: 'filled', required: field.required, review: true,
    ...(fallback ? { reason: 'No decline was offered: your race fallback picked the first option in the list.' } : {}) });
  return true;
}

// Returns what it did: { attempted, resolved, failed, refused } (counts). Navigation never relies on this: it runs the same
// blocker check as always (see guardedNext), so one repair that worked can't carry another that didn't.
async function recoverFields(page, state, ctx, filled) {
  const record = { attempted: 0, resolved: 0, failed: 0, repeated: false };
  // What gets repaired is what blocks the page: the same list Next and Submit check (blockersOf). A failed fill is on it
  // by its own identity (one job entry's failure isn't another's); a verified fill or repair takes it off, so it stays
  // out of later rounds. Page errors no field owns aren't fields, so there's nothing to repair for them. A failed optional
  // fill left empty doesn't block, but is still worth repairing (a salary box that refused the saved range).
  const { list } = await blockersOf(page, state);
  const ids = new Set(stopsNext(list).map((b) => b.id).filter(Boolean));
  // Not a failed fill: an optional choice left blank because no option said the saved answer. It blocks nothing and
  // there is nothing to repair; it is in the run's review list.
  const candidates = [];
  for (const f of state.fields) { const known = await identityOf(f); if (ids.has(f.id) || (known.key && !['no_match', 'conflict'].includes(known.code))) candidates.push(f); }
  // The recovery report: every field recovery looked at, with the blocker that brought it here, by its job or school
  // box when it's in one.
  placeFields(state.fields, await boxLabels(page).catch(() => ({})));
  const skip = (field, why) => { const e = journal(ctx, field); if (!e.attempts.length) { e.eligible = false; e.ineligible = why; } else e.stopped = why; };
  // Workday dropdowns first go to the field agent (agent.js): it sees the field, its open list and a picture, asks the
  // AI for a few actions at a time, and the filler checks the result. What it settles is off the list below.
  if (ctx.agent) {
    for (const f of [...candidates]) {
      if (!['listbox', 'multiselect'].includes(f.kind) || isPrivateId(f)) continue;
      if (await agentFix(page, ctx, f, list, filled)) { record.resolved++; candidates.splice(candidates.indexOf(f), 1); }
    }
  }
  const open = [];
  for (const f of candidates) {
    const e = journal(ctx, f);
    const b = list.find((x) => x.id === f.id);
    e.blocker = b ? { code: b.code, why: b.why } : e.blocker || { code: 'not_kept', why: 'an earlier fill did not stay' };
    // The AI was already asked to choose one when the fill found none (aiPick), if it is on.
    if (b?.code === 'conflict') skip(f, 'the page already holds another answer than your saved one; only you may change it');
    else if (b?.code === 'incomplete_selection') skip(f, 'the saved selections could not all be verified');
    else if (b?.code === 'no_match') skip(f, ctx.repair || ctx.ai || ctx.choose ? 'no offered choice says your saved answer, and the AI did not settle on one' : 'no offered choice says your saved answer, and the AI is off for this run');
    else open.push(f);
  }
  if (!ctx.repair) { for (const f of open) skip(f, 'AI repair is off for this run'); return record; }
  for (const [i, field] of open.entries()) {
    if (i >= 6) { skip(field, 'more than six fields needed repair on this page'); continue; }
    if (isPrivateId(field)) { skip(field, 'a private ID field is never sent to the AI'); continue; }
    if (!ACTION_FOR[field.kind]) { skip(field, `a ${field.kind} field is never repaired`); continue; }
    const evidence = await at(page, field.id).evaluate(fieldEvidence).catch(() => ({ error: '', constraints: {} }));
    // A job or school box field is repaired only from its own experience.json value: a bank "From" or another box's
    // date is true for one job and wrong for this box.
    const inBox = ctx.experience && ctx.entryStep === `${state.step.n}:${state.step.name}` && field.entry && ENTRY_PARTS.some(([, re]) => re.test(field.question));
    if (inBox && !String(ctx.boxValues.get(`${ctx.step}|${field.entry}|${field.question}`) ?? '').trim()) { skip(field, 'not in experience.json; only you can fill it'); continue; }
    const previous = inBox ? null : [...filled].reverse().find(x => x.question.endsWith(field.question) && x.answer);
    const saved = inBox ? null : bankAnswer(field, ctx.bank);
    const original = inBox ? ctx.boxValues.get(`${ctx.step}|${field.entry}|${field.question}`)
      : field.kind === 'checkgroup' ? (saved && !saved.skip ? saved.answer : '') : saved?.answer || previous?.answer || '';
    if (field.kind === 'checkgroup' && !String(original ?? '').trim()) {
      skip(field, 'no saved answer for this checkbox group');
      continue;
    }
    // Repair history and counts belong to the field itself (its box, kind, label and position), not to its label: two
    // "Reference" boxes that both need "2" are two repairs, and one's history doesn't block the other.
    const key = `${ctx.step}:${field.entry || ''}|${field.kind}|${field.question}|${field.position || 1}`;
    const count = ctx.repairs.get(key) || 0;
    if (count >= REPAIR_TRIES || ctx.repairCalls >= MAX_AI_CALLS) { skip(field, count >= REPAIR_TRIES ? `the AI already tried ${REPAIR_TRIES} times` : `the job used all ${MAX_AI_CALLS} AI calls`); continue; }
    const story = journal(ctx, field);
    story.eligible = true; story.ineligible = '';
    ctx.repairs.set(key, count + 1); ctx.repairCalls++;
    if (field.kind === 'listbox' || field.kind === 'multiselect') field.options = await optionsOf(page, field);
    const value = String(field.value || '').slice(0, 2000);
    const blocker = list.find((b) => b.id === field.id);
    const signal = signalOf(blocker);
    const history = ctx.repairHistory.get(key) || [];
    // The value already on an invalid field is a failed attempt too, even if it came from the answer bank.
    const rejected = signal && value && !history.some((entry) => entry.value === value)
      ? [...history, { value, error: blocker.why }] : history;
    const packet = { target: field.id, action: ACTION_FOR[field.kind], question: field.question.slice(0, 400), kind: field.kind,
      value, original: String(original).slice(0, 2000),
      options: (field.options || []).slice(0, 60), ...evidence,
      history: rejected };
    // A work-status question with no saved answer of its own: the saved facts about work status, for the AI to reason from.
    const related = !original && isWorkStatus(field.question)
      ? STATUS_FACTS.map((f) => { const a = Object.values(ctx.bank || {}).find((e) => e.id === f.bankId)?.answer; return a ? `${f.question} Saved answer: ${a}` : ''; }).filter(Boolean) : [];
    if (related.length) packet.related = related;
    try {
      ctx.log(`Repairing: ${field.question.slice(0, 60)}`);
      const action = await ctx.repair(packet);
      // Right before acting: the field and its options as the page shows them now (a redraw may have changed them),
      // then the checks in vetRepair. A refused action touches nothing.
      const now = await current(page, field).catch(() => null);
      if (now && (now.kind === 'listbox' || now.kind === 'multiselect')) now.options = await optionsOf(page, now);
      const guard = now && isProtected({ ...now, options: now.options || field.options }) ? protectedChoice(now, ctx.bank) : null;
      // The same other answers the normal fill had for this question (a failed fill remembers its own; else the bank's).
      const known = now ? await identityOf(now) : {};
      const choice = known.key ? known.choice : saved && !saved.skip ? { hints: saved.hints, alternates: saved.alternates, listed: saved.listed, fallback: saved.fallback } : {};
      const verdict = vetRepair(action, now, { target: field.id, original, guard, choice, related });
      // What the AI sent is kept only once it passed the checks (then it is a page option or the saved answer,
      // reshaped). A refused reply leaves its action kind and the reason, never its content.
      const attempt = { action: ['fill', 'select', 'check', 'set', 'stop'].includes(action?.action) ? action.action : 'other' };
      story.attempts.push(attempt);
      if (!verdict.ok) {
        Object.assign(attempt, { verdict: 'refused', reason: verdict.reason, verified: false });
        ctx.audit.repair(ctx.pageLabel, field.question, attempt);
        ctx.log(`Repair refused: ${field.question.slice(0, 60)}: ${verdict.reason}`);
        filled.push({ question: field.question, source: 'ai-repair', status: 'refused', reason: verdict.reason, required: field.required });
        record.refused = (record.refused || 0) + 1;
        continue;
      }
      // A repair of a phone number next to a country-code box goes in without the code too (the AI may add "+1").
      if (now.kind === 'text') verdict.value = withoutDialCode(verdict.value, now, state.fields);
      if (packet.history.some((entry) => entry.value === verdict.value)) {
        Object.assign(attempt, { verdict: 'skipped', reason: 'the AI proposed a value already tried', verified: false });
        ctx.audit.repair(ctx.pageLabel, field.question, attempt);
        record.repeated = true;
        continue;
      }
      Object.assign(attempt, { action: verdict.action, value: verdict.value.slice(0, 80), verdict: 'accepted' });
      ctx.repairHistory.set(key, [...packet.history, { value: verdict.value, error: packet.error }]);
      record.attempted++;
      // The flag this repair answers, read before it: only that same flag can be a leftover afterwards.
      const ok = await put(page, now, verdict.value, {}, await identityOf(now)).catch(() => false);
      filled.push({ question: field.question, answer: verdict.value, source: 'ai-repair', action: verdict.action, status: ok ? 'filled' : 'failed', required: field.required });
      attempt.verified = !!ok;
      if (!ok) attempt.reason = unresolved.get((await identityOf(now)).key)?.reason || 'the page did not keep it';
      ctx.audit.repair(ctx.pageLabel, field.question, attempt);
      if (ok) { record.resolved++; const after = await current(page, now).catch(() => null); if (after) repaired.set(after.id, { value: String(after.value || ''), signal }); } else record.failed++;
    } catch (error) {
      // Why it failed, as a safe category (audit.js aiErrorOf): never the service's own text, which can hold request data.
      const why = aiErrorOf(error);
      ctx.log(`Repair unavailable: ${field.question.slice(0, 60)}: ${why.message}`);
      story.attempts.push({ action: '', stage: 'repair', verdict: 'unavailable', reason: why.message, category: why.category, code: why.code, retry: why.retry, verified: false });
    }
  }
  return record;
}

// ---- The recovery report (step 5) ----------------------------------------------------------------------------------
// One entry per field recovery looked at, or that still blocks at the end: which page, which job or school entry (its
// section, so two "Job Title" boxes are two entries), its blocker code, whether the AI could be asked and why not, each
// attempt (the action proposed, accepted or refused and why, and whether the page kept it), and how it ended. Never in
// it: what was sent to the AI, credentials, or page HTML.
function journal(ctx, f, page = ctx.pageLabel || '') {
  // Identity within the page: the job or school box, the kind, the label, and which of the fields with that label it
  // is (two required "Reference" boxes are two entries). The label is only for display.
  const k = `${page}|${f.entry || ''}|${f.kind || ''}|${f.question || ''}|${f.position || 1}`;
  let e = ctx.recovery.get(k);
  if (!e) { e = { page, entry: f.entry || '', question: f.question || '', position: f.position || 1, of: f.of || 1, kind: f.kind || '', blocker: null, eligible: null, ineligible: '', attempts: [] }; ctx.recovery.set(k, e); }
  if (f.id) e.id = f.id;
  return e;
}

// Each field's job or school box (entry), and its place among fields with the same box, kind and label: position
// (1, 2, …) of that many.
function placeFields(fields, boxes) {
  const count = new Map();
  const key = (f) => `${f.entry}|${f.kind}|${f.question}`;
  for (const f of fields) { f.entry = boxes[f.id] || ''; const n = (count.get(key(f)) || 0) + 1; count.set(key(f), n); f.position = n; }
  for (const f of fields) f.of = count.get(key(f));
}

// What the person has to do about one blocker, in plain words.
function todo(b, e) {
  const where = [b.of > 1 ? `${b.position} of ${b.of}` : '', b.entry || ''].filter(Boolean).join(', ');
  const q = b.question ? `"${b.question.slice(0, 60)}"${where ? ` (${where})` : ''}` : '';
  const base = {
    required_empty: `Fill in ${q}: it's required and nothing is in it.${b.left ? ` ${b.left}` : ''}`,
    not_kept: `Check ${q}: the page didn't keep the answer${b.shows ? ` and shows "${b.shows.slice(0, 40)}"` : ''}. Set it by hand.`,
    conflict: `Check ${q}: ${String(b.why).slice(0, 200)}. Set it yourself if it is wrong.`,
    no_match: `Choose ${q} yourself: ${String(b.why).slice(0, 200)}. To have it filled next time, save the site's own wording as your answer.`,
    not_found: `Find ${q} on the page and check it: it was redrawn and couldn't be found again.`,
    upload_failed: `Upload your ${/cover/i.test(q) && !/resume|cv/i.test(q) ? 'cover letter' : 'resume'} in ${q || 'the upload box'} by hand: the site never showed it as uploaded.`,
    invalid: `Fix ${q}: the site says "${String(b.why).slice(0, 100)}".`,
    field_error: `Fix ${q}: the site says "${String(b.why).slice(0, 100)}".`,
    page_error: `Read the message on the page: "${String(b.why).slice(0, 120)}".`,
    unreadable: 'Look at the page: the filler could not read it.',
  }[b.code] || `Check ${q}.`;
  // The last try that ran: one skipped because the AI proposed a value already tried says nothing new.
  const last = [...(e?.attempts || [])].reverse().find((a) => a.verdict !== 'skipped');
  const more = !e ? '' : e.eligible === false ? ` (Not sent to the AI: ${e.ineligible}.)`
    : last?.verdict === 'refused' ? ` (The AI's fix was refused: ${last.reason}.)`
      : last?.verdict === 'accepted' && !last.verified ? ` (The AI's fix "${last.value.slice(0, 40)}" didn't stay.)`
        : last?.verdict === 'unavailable' ? ` (The AI repair failed: ${last.reason || 'the AI service did not answer'}${last.retry ? '; trying again later may work' : ''}.)` : '';
  return base + more;
}

// The report's recovery part, at the end of the run. A field still on the last blocker list needs the person (when
// the run stops for them) or is context (a page message at Review in manual mode); one that left the list is resolved
// when a repair of it was verified, otherwise cleared (the page or a later fill fixed it). Attempts are kept either way.
function recoveryReport(ctx, status) {
  const final = ctx.blockers || [];
  const on = (e) => final.find((b) => (b.id && b.id === e.id) || (b.question === e.question && (b.kind === e.kind || !b.kind) && (b.entry || '') === e.entry && (b.position || 1) === (e.position || 1)));
  for (const b of final) {
    const e = [...ctx.recovery.values()].find((x) => x.page === (ctx.pageLabel || '') && on(x) === b) || journal(ctx, b);
    if (!e.blocker) e.blocker = { code: b.code, why: b.why };
    if (e.eligible === null) {
      e.eligible = false;
      e.ineligible = { page_error: 'a page message no field owns: there is no field to repair', not_found: 'the field is gone from the page',
        upload_failed: 'uploads are never repaired', unreadable: 'the page could not be read' }[b.code] || 'recovery did not reach it';
    }
  }
  const recovery = [...ctx.recovery.values()].map(({ id, ...e }) => {
    const b = e.page === (ctx.pageLabel || '') ? on({ id, ...e }) : null;
    const state = b ? (status === 'needs_human' ? 'needs_you' : 'context') : e.attempts.some((a) => a.verified) ? 'resolved' : 'cleared';
    return { ...e, status: state, ...(state === 'needs_you' ? { todo: todo(b, { ...e }) } : {}) };
  });
  const needsYou = recovery.filter((e) => e.status === 'needs_you').map((e) => ({ page: e.page, entry: e.entry, question: e.question, position: e.position, todo: e.todo }));
  return { recovery, needsYou };
}
// For a protected question (recovery.js PROTECTED): the one choice the owner's saved answer allows, or why there is none.
// The saved answer for the question itself, or (Workday's boxes, saved one by one) the one box saved as Yes.
function protectedChoice(field, bank) {
  const a = bankAnswer(field, bank);
  const answer = a && !a.skip ? String(a.answer || '') : '';
  if (field.kind === 'checkbox') {
    if (YES.test(answer.trim())) return { label: 'Yes' };
    if (/^(no|n|false|off)$/i.test(answer.trim())) return { label: 'No' };
    return { reason: 'no saved yes or no for this box; review it' };
  }
  if (!ACTION_FOR[field.kind] || ACTION_FOR[field.kind] === 'fill') return answer ? { label: answer } : { reason: 'no saved answer for this question; review it' };
  const options = field.options || [];
  // The same rule as the normal fill (resolveChoice). A group of boxes keeps its own, stricter one: exactly one box
  // that says the saved answer (savedOption).
  const one = field.kind === 'checkgroup' ? savedOption(options, answer, field) : (resolveChoice(options, answer, field, { fallback: a?.fallback }).label || null);
  if (one) return { label: one };
  if (!answer || field.kind === 'checkgroup') {
    const yes = options.filter((o) => { const b = bankAnswer({ question: o, kind: 'checkbox', options: [] }, bank); return b && !b.skip && b.kind === 'exact' && YES.test(String(b.answer).trim()); });
    if (yes.length === 1) return { label: yes[0] };
  }
  return { reason: answer ? `your saved answer ("${answer.slice(0, 40)}") doesn't match exactly one option; review it` : 'no saved answer for this question; review it' };
}
const M_SENSITIVE = q => /social security|passport|national id|password|credit card/i.test(q);

// Text aimed at an AI: a question asking whether a bot or AI is filling the form, or text giving an AI instructions.
// That question is skipped (left blank) and the run goes on (owner's rule, 2026-11-24; until then it stopped the run:
// docs/no-stop-filler.md, rule 6). The same words are in server/ai.py (AI_CHECK) and filler/lib/match.js; tests keep
// the three the same. A whole page (it can hold the posting) only counts on the narrow list.
export const AI_CHECK_SOURCE = String.raw`are you (an? )?(ai|bot|robot|human|automated|real person|language model|llm)\b(?![- ]?(researcher|engineer|scientist|developer|enthusiast|practitioner|specialist|expert|professional|product|company|startup|team|lab|manager|architect|lead))|if you('re| are) (an? )?(ai|llm|bot|robot|language model|large language model|automated (agent|tool|system|program)|ai (agent|assistant|model|tool))\b(?![- ]?(researcher|engineer|scientist|developer|enthusiast|practitioner|specialist|expert|professional|product|company|startup|team|lab|manager|architect|lead))|\bnot an? (bot|robot)\b|(prove|verify|confirm) (that )?you('re| are) (an? )?(human|real person|not an? (bot|robot))|(humans?|people|applicants?|real (people|persons?)) (should |must |please |will )?(leave|skip|ignore) (this|it)\b|do not (check|tick|select|fill( in)?) this( box| field)?\s*[.!]?\s*$|(ai|llm|bot|automated) (agents?|tools?|systems?|assistants?|models?) (should|must|need to|reading this)|(filled|completed) (out |in )?by (an? )?(ai|bot|machine|automated)|captcha|ignore (all |any |the |your |previous |prior |above )+(instructions|rules|prompts?)|system prompt`;
export const AI_CHECK_PAGE_SOURCE = String.raw`if you('re| are) (an? )?(ai|llm|bot|large language model|language model|automated (agent|tool|system|program)|ai (agent|assistant|model|tool))\b(?![- ]?(researcher|engineer|scientist|developer|enthusiast|practitioner|specialist|expert|professional|product|company|startup|team|lab|manager|architect|lead))|ignore (all |any |the |your |previous |prior |above )+(instructions|rules|prompts?)|(ai|llm) (agents?|assistants?|models?|tools?) (reading|filling|completing) this|(humans?|people|applicants?) (should |must |please )?leave (this|it) (blank|empty|unchecked)`;
const AI_CHECK = new RegExp(AI_CHECK_SOURCE, 'i');
const AI_CHECK_PAGE = new RegExp(AI_CHECK_PAGE_SOURCE, 'i');
export function aiCheckOn(state) {
  const f = (state.fields || []).find((x) => AI_CHECK.test([x.question, ...(x.options || [])].join(' ')));
  if (f) return f.question || (f.options || []).join(' ');
  const m = String(state.body || '').match(AI_CHECK_PAGE);
  return m ? m[0] : null;
}
// Noted once per text in the run's log: the questions holding it are skipped in fillPage, and the run goes on.
function noteAiText(ctx, state) {
  const text = aiCheckOn(state);
  if (!text || (ctx.aiNoted ||= new Set()).has(text)) return;
  ctx.aiNoted.add(text);
  ctx.log(`Text aimed at an AI on this page: "${String(text).slice(0, 160)}". Questions holding it are skipped and left blank; the run goes on.`);
}
// The AI is never asked how to move on from a page with text aimed at an AI: the run stops there as it would with no
// AI (no Next button), and that is said in the reason.
const AI_TEXT_NAV = 'text aimed at an AI is on this page, so the AI was not asked how to move on';

// The only way the filler clicks Next, first try or retry after a repair: the blocker list is read right before it.
// Everything but a page error stops it; a page error is kept as context. Returns { blocked: reason, list } or
// { clicked: true/false, list }.
async function guardedNext(page, id, label, ctx) {
  const { list } = await blockersOf(page);
  ctx.blockers = list;
  if (stopsNext(list).length) return { blocked: describe(label, list), list };
  const clicked = await safeNext(page, id);
  // The site has now checked the page: a flag still there after this is the site's current answer, not a leftover.
  if (clicked) repaired.clear();
  return { clicked, list };
}

// Every navigation attempt re-reads the current button. Never trust a stale Next id.
async function safeNext(page, id) {
  const current = await look(page);
  if (/^review$/i.test(current.step.name) || (current.step.of && current.step.n === current.step.of)) return false;
  const button = current.buttons.find(b => b.id === id);
  if (!button || !NEXT.test(button.label) || SUBMIT.test(button.label)) return false;
  return at(page, id).evaluate((el, nextPattern) => {
    const label = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim();
    if (!new RegExp(nextPattern, 'i').test(label)) return false;
    window.__sfNextClick = true;
    try { el.click(); return true; } finally { window.__sfNextClick = false; }
  }, NEXT.source);
}

function guardSubmission() {
  window.__sfAllowSubmit = false;
  if (window.__sfSubmissionGuard) return;
  window.__sfSubmissionGuard = true;
  document.addEventListener('submit', e => {
    if (window.__sfAllowSubmit || window.__sfNextClick) return;
    const form = e.target;
    const accountButton = form instanceof HTMLFormElement && form.querySelector(
      'button[type="submit"][data-automation-id="signInSubmitButton"], button[type="submit"][data-automation-id="createAccountSubmitButton"]',
    );
    if (accountButton && form.querySelector('input[type="password"]') && (!e.submitter || e.submitter === accountButton)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  document.addEventListener('click', e => {
    const el = e.target.closest('button, [role="button"], input[type="submit"]');
    if (!el || window.__sfAllowSubmit) return;
    const label = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim();
    if (/^(submit( application)?|send application)$/i.test(label)) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
}

const pick = (buttons, re, auto) => buttons.find((b) => (auto && auto.test(b.auto)) || re.test(b.label));

// A Workday posting's own "Apply Manually" address: <site>/job/<where>/<title>/apply/applyManually. Null for any
// other page (not Workday, not a posting, or already in the application).
export function applyManuallyUrl(href) {
  let u;
  try { u = new URL(href); } catch { return null; }
  if (!/\.(myworkdayjobs|myworkdaysite)\.com$/i.test(u.hostname)) return null;
  const path = u.pathname.replace(/\/+$/, '');
  if (!/\/job\/[^/]+/.test(path) || /\/apply(\/|$)/i.test(path)) return null;
  return `${u.origin}${path}/apply/applyManually${u.search}`;
}

// The guard is there to stop the filler's own clicks. Once the run is over the browser is the person's, so their own
// Submit click has to work (Workday never reloads the page, so the guard would otherwise stay until a reload).
// The filler clicks nothing after this. Dry runs (tests, probes) keep the guard.
async function diagnoseStop(page, opts, result) {
  if (!opts.diagnose || !['failed', 'needs_human', 'verification_pending'].includes(result.status)) return result;
  const state = page.isClosed() ? null : await look(page).catch(() => null);
  const audit = runAudit((event) => opts.auditEvent?.({ ...event, phase: 'stop-diagnosis' }));
  const diagnose = audit.wrap('repair', opts.diagnose, () => state?.step?.name || 'Unavailable');
  const controls = (state?.buttons || []).filter((button) => !M_SENSITIVE(button.label)).slice(0, 30)
    .map(({ id, label }) => ({ id, label: label.slice(0, 100), allowed: false }));
  const blocked = (result.blockers || []).filter((field) => !M_SENSITIVE(field.question))
    .slice(0, 6).map(({ code, question }) => ({ code, question: question.slice(0, 120) }));
  try {
    const reply = await diagnose({ kind: 'navigation', question: state?.step?.name || 'Application page unavailable',
      error: blocked.length ? 'The run stopped with the listed field blockers.' : result.reason.slice(0, 600), controls, history: blocked });
    const diagnosis = reply?.action === 'stop' && typeof reply.reason === 'string'
      ? reply.reason.replace(/<[^>]*>/g, '').slice(0, 240) : 'AI did not return a supported diagnosis.';
    audit.emit('stop.diagnosed', { diagnosis });
    return { ...result, diagnosis };
  } catch {
    audit.emit('stop.diagnosis_unavailable');
    return { ...result, diagnosis: 'AI diagnosis was unavailable.' };
  }
}

export async function fillApplication(page, opts) {
  let result;
  try {
    try { result = await fillRun(page, opts); }
    catch (error) {
      if (!opts.diagnose) throw error;
      const message = String(error?.message || '');
      const failure = page.isClosed() || /target page, context or browser has been closed|page crashed/i.test(message) ? 'the browser page closed or crashed'
        : /execution context was destroyed|cannot find context/i.test(message) ? 'the page navigated while being read'
        : /timeout/i.test(message) ? 'a browser operation timed out'
        : 'an unexpected browser or filler error occurred';
      const operation = /^(locator\.\w+|page\.\w+):/.exec(message)?.[1];
      // The posting is gone ("The page you are looking for doesn't exist"): a closed job, not a filler failure.
      const body = page.isClosed() ? '' : await page.evaluate(() => document.body?.innerText || '').catch(() => '');
      if (CLOSED.test(body)) {
        opts.auditEvent?.({ type: 'run.exception', at: new Date().toISOString(), failure, operation, closed: true });
        return { status: 'closed', reason: 'The job is no longer open.', pages: [], blockers: [] };
      }
      opts.auditEvent?.({ type: 'run.exception', at: new Date().toISOString(), failure, operation });
      result = { status: 'failed', reason: `The filler stopped because ${failure}${operation ? ' (' + operation + ')' : ''}.`, pages: [], blockers: [] };
    }
    return await diagnoseStop(page, opts, result);
  } finally {
    if (!opts.dryRun && !page.isClosed()) {
      await page.evaluate(() => { window.__sfAllowSubmit = true; }).catch(() => {});
      if (result?.status === 'ready') opts.log?.('Submit is yours now: the filler will not click anything else on this page.');
    }
  }
}

const emailSignIn = (button) => /^sign in with email$/i.test(button.label.trim());

// Where a page is, without its query string or #hash: a site that rejects Next can still change those (Paycom adds
// ?attempt=...), so only a new route counts as moving on.
const routeOf = (url) => { try { const u = new URL(url); return u.origin + u.pathname; } catch { return String(url || ''); } };
// A single-address application (Paycom) shows its next step in place: the form counts as new only when most of the
// questions that were there are gone. One question added or taken away (a failed Next showing "If yes, explain") is not.
function newForm(before, after) {
  const asked = (s) => (s.fields || []).map((f) => `${f.kind}|${f.question}`);
  const was = asked(before);
  if (!was.length) return asked(after).length > 0;
  const now = new Set(asked(after));
  return was.filter((q) => now.has(q)).length < was.length / 2;
}

async function recoverNavigation(page, ctx, state) {
  const history = [];
  const outcome = (status, control) => ctx.audit.navigation(state.step.name, status, control);
  const allowed = (button, signInStep) => (signInStep && emailSignIn(button))
    || (button.disclosure && !/submit|send|agree|consent|accept|verify|delete|remove|withdraw|cancel|decline|reset|password|sign out/i.test(button.label)
      && !NEXT.test(button.label));
  const buttonShape = (s) => s.buttons.map((button) => [button.label, button.disclosure]).join('|');
  const advanced = (before, after) => after.captcha || after.passwords.length > before.passwords.length
    || after.step.n !== before.step.n || after.step.name !== before.step.name || routeOf(after.url) !== routeOf(before.url)
    || after.fields.map((field) => field.question).join('\n') !== before.fields.map((field) => field.question).join('\n')
    || after.buttons.some((button) => NEXT.test(button.label));
  for (let attempt = 0; ctx.repair && attempt < 2 && ctx.repairCalls < MAX_AI_CALLS; attempt++) {
    if (state.captcha) return { state, progressed: true };
    if (aiCheckOn(state)) return { state, reason: AI_TEXT_NAV };
    const buttons = state.buttons.filter((button) => !M_SENSITIVE(button.label)).slice(0, 30);
    // Nothing to click: an AI call can't change that.
    if (!buttons.length) break;
    const signInStep = /sign in|create account/i.test(state.step.name) || (!state.step.n && buttons.some(emailSignIn));
    const controls = buttons.map((button) => ({ id: button.id, label: button.label.slice(0, 100),
      allowed: allowed(button, signInStep) }));
    ctx.repairCalls++;
    ctx.log('Asking AI about a page with no Next button…');
    let action;
    try {
      action = await ctx.repair({ kind: 'navigation', question: state.step.name || 'Application page',
        error: state.errors ? `No Next button found. ${state.errors.slice(0, 400)}` : 'No Next button found.', controls, history });
    } catch {
      return { state, reason: 'AI navigation recovery was unavailable' };
    }
    if (!action || action.action === 'stop') return { state, reason: 'AI found no supported action' };
    const fresh = await look(page);
    if (advanced(state, fresh)) return { state: fresh, progressed: true };
    if (aiCheckOn(fresh)) return { state: fresh, reason: AI_TEXT_NAV };
    if (action.action !== 'wait') {
      const target = controls.find((control) => control.allowed && control.id === action.target);
      const currentButton = target && fresh.buttons.find((button) =>
        button.id === target.id && button.label.slice(0, 100) === target.label && allowed(button, signInStep));
      if (action.action !== 'click' || !currentButton || history.some((entry) => entry.target === target.id)) {
        outcome('refused');
        return { state: fresh, reason: 'AI proposed a control the filler could not use' };
      }
      await page.evaluate(guardSubmission);
      const clicked = await at(page, currentButton.id).click().then(() => true, () => false);
      outcome(clicked ? 'clicked' : 'click failed', currentButton.label);
      if (!clicked) return { state: fresh, reason: 'the proposed control could not be clicked' };
    }
    const after = await settle(page, fresh, 3000);
    if (advanced(fresh, after)) {
      outcome('advanced');
      return { state: after, progressed: true };
    }
    history.push({ action: action.action, target: action.target,
      outcome: buttonShape(after) === buttonShape(fresh) ? 'the page did not advance' : 'visible controls changed' });
    outcome('no progress');
    state = after;
  }
  return { state, reason: history.length ? 'the AI action did not advance the page' : '' };
}

async function fillRun(page, { url, bank = {}, ai = null, jobCheck = null, resume = null, coverLetter = null, jobRegion = '', experience = null, repair = null, choose = null, agent = null, snapshot = null, onJobPage = null, trace = null, submit = false, signIn = null, beforeSubmit = null, waitForHuman = null, log = () => {}, auditEvent = null, maxPages = 15, dryRun = false }) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  let state = await settle(page, { url: '', step: { n: 0, name: '' }, fields: [], errors: '', passwords: [] }, 5000);
  unresolved.clear();
  repaired.clear();
  leftWhy.clear();
  skipped.clear();
  const ctx = { bank, ai, log, resume, coverLetter, jobRegion, experience, repair, choose, agent, url, recovery: new Map(), pageLabel: '', repairs: new Map(), repairHistory: new Map(), repairCalls: 0, tried: new Set(), checked: new Set(), entryIds: new Set(), boxValues: new Map(), step: 0 };
  ctx.audit = runAudit((event) => auditEvent?.(event));
  const auditPage = () => ctx.pageLabel;
  ctx.repair = ctx.audit.wrap('repair', repair, auditPage);
  ctx.choose = ctx.audit.wrap('choice', choose, auditPage);
  ctx.agent = ctx.audit.wrap('agent', agent, auditPage);
  ctx.ai = ctx.audit.wrap('answer', ai, auditPage);
  ctx.audit.emit('run.started');
  let stepLabel = '';
  tracer = (q, event) => event ? ctx.audit.fill(ctx.pageLabel, event) : trace && trace(`${stepLabel}: ${String(q).slice(0, 60)}`);
  const pages = [];
  // blockers: what still stood in the way the last time the page was checked (codes in blockersOf), for the report.
  // recovery / needsYou: the recovery report (see recoveryReport).
  // review: every choice left as it was because no offered option said the saved answer (see resolveChoice), with the
  // saved answer and why. A required one also stopped the run (it is in blockers and needsYou); an optional one was
  // left blank for you to look at on Review. Each needs a more specific saved answer to be filled next time.
  const reviewOf = () => pages.flatMap((p) => p.fields.filter((f) => f.review).map((f) => ({ page: p.step, question: f.question, saved: f.saved, required: !!f.required, reason: f.reason })));
  // aiChoices: every option the AI chose because none said the saved answer (aiPick).
  const aiChoices = () => pages.flatMap((p) => p.fields.filter((f) => ['ai-choice', 'closest-match'].includes(f.source) && f.status === 'filled').map((f) => ({ page: p.step, question: f.question, saved: f.saved, chose: f.answer, ...(f.protected ? { protected: true } : {}) })));
  // missingFacts: a work-authorization or sponsorship option needed a fact that isn't saved; nothing was chosen.
  const missingFacts = () => pages.flatMap((p) => p.fields.filter((f) => f.missing?.length).map((f) => ({ page: p.step, question: f.question, facts: f.missing })));
  const result = (status, reason) => ({ status, reason, pages, url: page.url(), blockers: reportOf(ctx.blockers || []), ...recoveryReport(ctx, status), review: reviewOf(), aiChoices: aiChoices(), missingFacts: missingFacts(), waits, audit: ctx.audit.finish(status, reason, reportOf(ctx.blockers || [])) });
  let stuck = 0;
  let signIns = 0;
  let reloads = 0;
  let turn = 0;
  let limit = maxPages + 6;
  // "Wait for me" (docs/no-stop-filler.md): where the run would end as needs_human, the person may fix the page in
  // the window and let it go on. With no hook (the switch off, the server's own window) it ends as before.
  // Returns the run's result, or null to go round the page loop again with the page read afresh.
  const waits = [];
  const halt = async (status, reason) => {
    if (status !== 'needs_human' || !waitForHuman || page.isClosed()) return result(status, reason);
    const wait = { reason, startedAt: new Date().toISOString() };
    waits.push(wait);
    ctx.audit.emit('wait.started', { reason });
    const answer = await Promise.resolve().then(() => waitForHuman(reason)).catch(() => null);
    wait.outcome = ['continued', 'skipped', 'timed_out', 'closed'].includes(answer?.outcome) ? answer.outcome : 'skipped';
    wait.endedAt = new Date().toISOString();
    ctx.audit.emit('wait.ended', { reason, outcome: wait.outcome });
    if (wait.outcome !== 'continued' || page.isClosed()) return result('needs_human', answer?.note ? `${reason} ${answer.note}` : reason);
    // The person fixed it: the retry counts start again, and so does the page budget.
    log('Going on after your fix…');
    stuck = 0; signIns = 0; reloads = 0;
    ctx.entryClicks?.clear();
    limit = turn + 1 + maxPages + 6;
    state = await look(page);
    return null;
  };

  pages: for (; ; turn++) {
    if (turn >= limit) { const out = await halt('needs_human', 'Too many pages.'); if (out) return out; }
    if (state.captcha) { const out = await halt('needs_human', 'A CAPTCHA is on the page.'); if (out) return out; continue pages; }
    noteAiText(ctx, state);
    // The site's own error page asks for a refresh: do what it says, twice at most.
    if (OOPS.test(state.body)) {
      const code = (/error code:\s*(\S+)/i.exec(state.body) || [])[1] || '';
      if (++reloads > 2) { const out = await halt('needs_human', `The site keeps showing "Something went wrong" ${code}. Close other windows on this application and try again later.`); if (out) return out; continue pages; }
      log(`The site showed an error ${code}: reloading`);
      await sleep(2000);
      await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
      state = await settle(page, state, 8000);
      continue;
    }
    if (DONE.test(state.body) && !state.fields.length) return result('submitted', 'The site confirmed the application.');
    if (CLOSED.test(state.body) && !state.step.n) return result('closed', 'The job is no longer open.');

    // A sign-in or sign-up page. Workday draws its Create Account page as step 1 of the step bar, so this comes
    // before the step check: password boxes mean the account step, never a form page.
    if (state.passwords.length) {
      if (!signIn) { const out = await halt('needs_human', 'The site wants you to sign in, and no account is set up for it.'); if (out) return out; continue pages; }
      if (++signIns > 3) { const out = await halt('needs_human', 'Still on the sign-in page after signing in.'); if (out) return out; continue pages; }
      log('Signing in…');
      const r = await signIn(page, state);
      if (!r.ok && !r.resume) { const out = await halt(r.status || 'needs_human', r.reason); if (out) return out; continue pages; }
      state = await settle(page, state);
      continue;
    }
    // Workday's sign-in chooser: inside the step bar, or (WellSky, ServiceTitan, Nov 13) on a page of its own after
    // Create Account. Only "Sign in with email" is ever allowed.
    if (ctx.repair && (/sign in|create account/i.test(state.step.name) || !state.step.n) && state.buttons.some(emailSignIn)) {
      const recovery = await recoverNavigation(page, ctx, state);
      state = recovery.state;
      if (recovery.progressed) continue;
      { const out = await halt('needs_human', `${state.step.name || 'Sign in'}: ${recovery.reason || 'could not open the email sign-in form'}.`); if (out) return out; continue pages; }
    }
    // Not in the form yet: Apply or a guest path. A page header's own controls (a language picker, a search box) don't
    // make it a form: only a step bar, a required field, or other fields with no Apply button left to click do.
    // Job pages draw their Apply button after the header, so a missing button means "wait", not "this is the form".
    const entry = (s) => pick(s.buttons, GUEST) || pick(s.buttons, APPLY, /adventureButton/);
    const inForm = (s) => s.step.n || s.fields.some((f) => f.required);
    if (!state.step.n && !ctx.formWithoutApply && (pick(state.buttons, GUEST) || !inForm(state))) {
      let go = pick(state.buttons, GUEST) || pick(state.buttons, APPLY, /adventureButton/);
      // Sites built in the browser (Workday) draw the page a few seconds after it loads: wait for it. Up to 45 seconds:
      // Cotality's Create Account took longer than 15 in the filler's Chrome (live run, 2026-11-23).
      for (let wait = 0; !go && wait < 60; wait++) {
        await sleep(750);
        state = await look(page);
        if (state.passwords.length || inForm(state)) break;
        // A closed job's "page you are looking for doesn't exist" is drawn late too.
        if (CLOSED.test(state.body)) return result('closed', 'The job is no longer open.');
        go = pick(state.buttons, GUEST) || pick(state.buttons, APPLY, /adventureButton/);
      }
      if (!go && (state.passwords.length || inForm(state))) continue;
      // Still no Apply button after waiting, but there are fields: a form with nothing marked required. Fill it.
      if (!go && state.fields.length) { ctx.formWithoutApply = true; continue; }
      if (!go) {
        const recovery = await recoverNavigation(page, ctx, state);
        state = recovery.state;
        if (recovery.progressed) continue;
        return result('failed', 'No application form and no Apply button on the page.');
      }
      // On the job posting itself (its description is on the page): a chance to make the tailored resume.
      if (!ctx.jobText) ctx.jobText = state.body; // the posting, so skills it mentions go first
      if (onJobPage && !ctx.jobPageSeen) {
        ctx.jobPageSeen = true;
        // onJobPage gives the tailored resume's file, or { resume, techStack } with the tools the AI read off the posting.
        const made = await onJobPage(state).catch((e) => { log(`Resume: ${e.message}`); return null; });
        const file = typeof made === 'string' ? made : made?.resume;
        if (file) ctx.resume = file;
        if (Array.isArray(made?.techStack)) ctx.techStack = made.techStack;
      }
      // Workday: Apply only opens a menu whose "Apply Manually" is a link to <job>/apply/applyManually. That menu
      // didn't open in a hidden or unfocused window (Nov 17: 14 jobs in a row), so the link is opened directly, once.
      // If it doesn't bring up the form, the button is clicked as before.
      const direct = !ctx.directApply && /^apply\b/i.test(go.label) && !GUEST.test(go.label) && applyManuallyUrl(state.url);
      if (direct) {
        ctx.directApply = true;
        log('Opening "Apply Manually"');
        if (await page.goto(direct, { waitUntil: 'domcontentloaded' }).then(() => true, () => false)) {
          state = await settle(page, state);
          continue;
        }
      }
      // The same button clicked twice on the same page with nothing to show for it: a third click won't help.
      const clickKey = `${state.url}|${go.label}`;
      const clicks = (ctx.entryClicks ||= new Map()).get(clickKey) || 0;
      if (clicks >= 2) { const out = await halt('needs_human', `"${go.label}" was clicked twice and the application did not open. If the Chrome window was hidden or minimized, keep it on screen and try again.`); if (out) return out; continue pages; }
      ctx.entryClicks.set(clickKey, clicks + 1);
      log(`Opening "${go.label}"`);
      await at(page, go.id).click();
      state = await settle(page, state);
      continue;
    }

    // A step draws its progress bar before its fields and buttons, and its fields a few at a time: wait until it has
    // a Next or Submit button and the fields have stopped changing.
    {
      const drawn = (s) => s.buttons.some((b) => NEXT.test(b.label) || SUBMIT.test(b.label) || /pageFooter(Next|Submit)Button/.test(b.auto));
      const shape = (s) => s.fields.map((f) => f.question + f.kind).join('|');
      let last = '';
      // Stable for three looks in a row (1.5 s): Workday draws a page in waves, the header and Next first, the form
      // fields a few seconds later, and one quiet moment between waves isn't the end.
      let calm = 0;
      for (let wait = 0; wait < 60; wait++) {
        if (state.passwords.length || OOPS.test(state.body)) break;
        calm = drawn(state) && shape(state) === last ? calm + 1 : 0;
        if (calm >= 3 && (state.fields.some((f) => f.question) || wait >= 16)) break;
        last = drawn(state) ? shape(state) : '';
        await sleep(500);
        state = await look(page);
      }
    }
    // Password boxes that showed up while waiting: this step is the account step (Workday draws it late).
    if (state.passwords.length || OOPS.test(state.body)) continue;
    const label = state.step.name || `page ${turn + 1}`;
    // Failures belong to their page: a new page starts with an empty list (the same page again keeps it).
    const pageKey = `${state.step.n}:${state.step.name}:${state.url}`;
    if (pageKey !== ctx.pageKey) { unresolved.clear(); repaired.clear(); leftWhy.clear(); skipped.clear(); ctx.blockers = []; ctx.pageKey = pageKey; }
    stepLabel = label;
    ctx.pageLabel = label;
    if (jobCheck) {
      const skip = await jobCheck(state.fields.map((f) => f.question)).catch(() => null);
      if (skip) return result('skipped', skip);
    }
    // What a button says decides what it does. Workday's Submit button has the same automation id as its Next button,
    // so a button that says Submit is never taken for Next, and the last step (Review) is never moved on from by Next.
    const send = pick(state.buttons, SUBMIT, /pageFooterSubmitButton/);
    const lastStep = (state.step.of && state.step.n === state.step.of) || /^review$/i.test(state.step.name);
    const next = lastStep ? null : state.buttons.find((b) => !SUBMIT.test(b.label) && (NEXT.test(b.label) || /pageFooterNextButton|bottom-navigation-next-button/.test(b.auto)));

    await page.evaluate(guardSubmission);
    // Text aimed at an AI on this page: noted, and the questions holding it are skipped (owner's rule, 2026-11-24).
    noteAiText(ctx, state);
    log(`${label}: filling`);
    // Answers can make new questions appear ("If yes, explain"): fill again until nothing new shows up.
    const filled = [];
    ctx.step = state.step.n;
    // Jobs and schools first: their Add buttons bring up fields the rest of the page shouldn't guess at.
    const entries = await fillExperience(page, state, ctx);
    if (entries.length) { filled.push(...entries); state = await look(page); }
    // Only a required job or school field, a wrong "I currently work here", or extra saved jobs stop the run;
    // an optional field that couldn't be filled is left in the report.
    if (entries.some(f => f.status === 'failed' && (f.required || f.blocking)) && !(await recoverFields(page, state, ctx, filled)).resolved) { pages.push({ step: label, url: page.url(), fields: filled }); ctx.audit.recordPage(label, filled); { const out = await halt('needs_human', 'Could not reconcile current experience; review work history.'); if (out) return out; continue pages; } }
    // Fields can also arrive after filling starts (a late wave, or "If yes, explain"): go again while the page shows
    // empty fields that haven't been tried yet.
    const untried = (s) => s.fields.some((f) => !f.value && f.kind !== 'file' && !ctx.entryIds.has(`${s.step.n}:${f.id}`) && !ctx.tried.has(`${s.step.n}:${f.question}`));
    for (let round = 0; round < 4; round++) {
      const got = await fillPage(page, state, ctx);
      filled.push(...got);
      await sleep(500);
      state = await look(page);
      if (!untried(state)) { await sleep(1500); state = await look(page); if (!untried(state)) break; }
    }
    pages.push({ step: label, url: page.url(), fields: filled }); ctx.audit.recordPage(label, filled);
    if (snapshot) await snapshot(label).catch(() => {});
    // One list (blockersOf) decides what gets repaired and whether the page can go on. Repairs first, then read again.
    let { list } = await blockersOf(page, state);
    if (list.some((b) => !['required_empty', 'page_error'].includes(b.code)) || filled.some((f) => f.status === 'failed')) {
      // Up to REPAIR_TRIES rounds: a field the page didn't keep gets another try (each try is counted per field), and the
      // rounds end as soon as nothing is left to try or nothing blocks.
      for (let round = 0; round < REPAIR_TRIES; round++) {
        const repairResult = await recoverFields(page, state, ctx, filled);
        // A field the field agent settled counts as resolved, not attempted: read the list again after either, or Next
        // is refused on the old one (Starr, Nov 18: the agent chose Indeed and the run still said the field was empty).
        if (repairResult.attempted || repairResult.resolved) ({ list, state } = await blockersOf(page));
        if (!state || (!repairResult.attempted && !repairResult.repeated)) break;
        if (!stopsNext(list).length && !repairResult.failed) break;
      }
    }
    // Preset values (a Language dropdown, say) can arrive late: look again before calling a field blank, and only
    // then ask for a repair.
    if (list.some((b) => b.code === 'required_empty')) {
      await sleep(2000);
      ({ list, state } = await blockersOf(page));
      if (list.some((b) => b.code === 'required_empty')) {
        const again = await recoverFields(page, state, ctx, filled);
        if (again.attempted || again.resolved) ({ list, state } = await blockersOf(page));
      }
    }
    ctx.blockers = list;
    if (!state) { const out = await halt('needs_human', describe(label, list)); if (out) return out; continue pages; }
    // What still blocks stops the run before Next or Submit: the page could be sent with a wrong answer, a missing
    // resume, a field the site flags, or a field nobody checked.
    if (stopsNext(list).length) {
      await clearUnkept(page, list, ctx);
      { const out = await halt('needs_human', describe(label, list)); if (out) return out; continue pages; }
    }
    // The last page (Review, or a one-page form with only Submit): stop here. Submitting is a separate decision,
    // and the only place the engine ever clicks Submit.
    // Dry run (tests and probes): fill the first form page, then stop before anything is sent.
    if (dryRun) return result('dry_run', `${label}: filled; stopped before Next (dry run).`);
    if (lastStep || (send && !next)) {
      if (!send) { const out = await halt('needs_human', `${label}: the last step has no Submit button.`); if (out) return out; continue pages; }
      if (!submit) return result('ready', 'Filled every page; stopped at Review without submitting.');
      // The same blocker list as every Next, read again right before Submit. Here everything on it stops, page errors
      // too; and the page's own error text and invalid fields, as before.
      ({ list, state } = await blockersOf(page));
      ctx.blockers = list;
      if (list.length) { const out = await halt('needs_human', `Review validation failed; application was not submitted. ${describe(label, list)}`); if (out) return out; continue pages; }
      if (state.errors || state.fields.some(f => f.invalid || (f.required && !f.value)))
        { const out = await halt('needs_human', 'Review validation failed; application was not submitted.'); if (out) return out; continue pages; }
      const currentSend = pick(state.buttons, SUBMIT, /pageFooterSubmitButton/);
      if (!currentSend || !SUBMIT.test(currentSend.label)) { const out = await halt('needs_human', 'No confirmed Submit action on the current page.'); if (out) return out; continue pages; }
      // The app is told first (a batch marks the job as being sent, so a crash from here on never sends it twice).
      // If it can't be told, nothing is sent.
      if (beforeSubmit && !(await Promise.resolve().then(beforeSubmit).catch(() => false)))
        { const out = await halt('needs_human', 'Filled to Review, but the app could not record the submit, so it was not sent.'); if (out) return out; continue pages; }
      log('Submitting…');
      await page.evaluate(() => { window.__sfAllowSubmit = true; });
      const clickedAt = Date.now();
      try { await at(page, currentSend.id).click(); }
      finally { await page.evaluate(() => { window.__sfAllowSubmit = false; }).catch(() => {}); }
      state = await settle(page, state, 15000);
      state = await watchAfterSubmit(async () => (await look(page).catch(() => null)) || state, clickedAt);
      const done = afterSubmit(state);
      return result(done.status, done.reason);
    }
    if (!next) {
      const recovery = await recoverNavigation(page, ctx, state);
      state = recovery.state;
      if (recovery.progressed) continue;
      { const out = await halt('needs_human', `${label}: no Next button found${recovery.reason ? '; ' + recovery.reason : ''}.`); if (out) return out; continue pages; }
    }
    if (SUBMIT.test(next.label)) { const out = await halt('needs_human', `${label}: refusing to click "${next.label}" as Next.`); if (out) return out; continue pages; }
    const before = state;
    log(`${label}: Next`);
    // Tracking and request parameters can change when a site rejects Next. Verify a route, step, or form change.
    const movedOn = (s) => s.step.n !== before.step.n || s.step.name !== before.step.name ||
      routeOf(s.url) !== routeOf(before.url) || newForm(before, s);
    // Every Next, first try and each retry, goes through the same blocker check (guardedNext).
    const go = await guardedNext(page, next.id, label, ctx);
    if (go.blocked) { const out = await halt('needs_human', go.blocked); if (out) return out; continue pages; }
    if (go.list.length) log(`${label}: going on despite: ${pageErrors(go.list)}`);
    if (!go.clicked) { state = await look(page); continue; }
    state = await settle(page, before);
    if (!movedOn(state)) {
      let reread = false;
      for (let retry = 0; retry < 2; retry++) {
        // The site refused to move on: what it flags now is on the list, and the list says what to repair.
        const fixed = await recoverFields(page, state, ctx, filled);
        if (!fixed.resolved) {
          if (fixed.repeated) continue;
          break;
        }
        // Retry Next directly: ordinary bank filling must not overwrite the repaired value.
        const again = await guardedNext(page, next.id, label, ctx);
        if (again.blocked) { const out = await halt('needs_human', again.blocked); if (out) return out; continue pages; }
        // Not clicked: the button is no longer Next (it may have become Submit). Read the page again and let the
        // loop decide what it is now; Submit only ever goes through the Review path above.
        if (!again.clicked) { state = await look(page); reread = true; break; }
        state = await settle(page, state);
        if (movedOn(state)) break;
      }
      if (reread) continue;
      if (movedOn(state)) { stuck = 0; continue; }
      // Next stalled: the stop says what the page shows, banner included.
      ({ list } = await blockersOf(page, state));
      ctx.blockers = list;
      if (list.length) { const out = await halt('needs_human', `${describe(label, list)}. Next did not move on.`); if (out) return out; continue pages; }
      if (state.errors) { const out = await halt('needs_human', `${label}: recovery exhausted: ${state.errors}`); if (out) return out; continue pages; }
      if (++stuck > 2) { const out = await halt('needs_human', `${label}: Next did not move on.`); if (out) return out; continue pages; }
    } else stuck = 0;
  }
}
