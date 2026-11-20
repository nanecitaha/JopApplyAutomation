// The Workday field agent (docs/workday-field-agent.md): observe -> act -> verify, for one dropdown the normal fill
// could not settle (no option said the saved answer, a category opened a nested list, React kept the old value).
//
// Each round the filler sends what it sees of that one field: the options with refs, what the field holds now, whether
// the list is open, what the last action did, a cleaned HTML fragment of the field and its open list, and a cropped
// picture. The AI (server: /ai/workday-step) answers with up to four actions from a fixed set: open, click, type, key,
// scroll, wait, reread, done, stop. This file runs them with real input against refs from the latest view only; a
// redraw that drops a ref stops the chain and the AI gets a fresh view. The AI never runs code or names a selector.
// Whether the result counts is decided here (policy.accepts), never by the AI saying "done".

import { STATUS_Q, isOptOut, isProtected, resolveChoice, statusScope } from './recovery.js';
import { bankAnswer, isConsent, isPrivateId, isSourceQuestion } from './answers.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const AGENT_ROUNDS = 6;
const KEYS = new Set(['Enter', 'ArrowDown', 'ArrowUp', 'Escape', 'Tab', 'Space', 'Home', 'End', 'Backspace']);
export const PLACEHOLDER = /^(select one|select|choose one|choose|please select|please choose|none selected|no items\.?|--.*--|)$/i;
const plain = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// Race and ethnicity only: the owner's rule is "your answer, else an equal decline, else the first real option".
export const RACE_Q = /\b(race|racial|ethnic(ity)?|hispanic|latin[oax])\b/i;
// Other identity questions: your answer or an equal decline, never a guess.
const IDENTITY_Q = /\b(gender|sex|sexual orientation|transgender|pronouns?|disabilit(y|ies)|disabled|veteran|military service)\b/i;

// Does what the field shows say this label? Workday cuts long labels with an ellipsis and shows a category path or
// only the leaf on a chip, so a shown value that starts the label, or a label that ends the shown path, counts too.
export function shows(selected, label) {
  const s = plain(selected), l = plain(label);
  if (!s || !l) return false;
  if (s === l) return true;
  const cut = plain(String(selected).replace(/(\.\.\.|…)\s*$/, ''));
  if (cut.length >= 12 && l.startsWith(cut)) return true;
  return s.endsWith(` ${l}`);
}

// What the agent may leave in a field, decided from the question, its options in the site's order and the bank.
// Returns null when the agent must not touch the field. Otherwise:
//   mode      ordinary | race | identity | fixed
//   allowed   labels the AI may choose (null: any offered option)
//   allows(label)  may this option be chosen (a parent category is always opened, never chosen)
//   accepts(selected)  does what the field now shows count as done
//   fallback  the race rule's first real option, picked by the filler itself when the AI doesn't settle
//   rules     what the AI is told about this question
export function agentPolicy(field, options, bank, { jobText = '', jobRegion = '' } = {}) {
  const q = String(field.question || '');
  if (isPrivateId(field) || isConsent({ ...field, options })) return null;
  const real = (options || []).map(String).filter((o) => !PLACEHOLDER.test(o.trim()));
  // Work authorization and sponsorship: the same country check the fill made (statusScope). An answer the fill refused
  // as out of scope (NCR Atleos, Nov 20: "country of hire" with no posting text) is never revived here.
  if (!statusScope(q, real, jobText, jobRegion).ok) return null;
  const a = bankAnswer({ ...field, options: real }, bank);
  const saved = a && !a.skip ? String(a.answer || '') : '';
  const alternates = (a?.alternates || []).map(String);
  // A fixed answer: the option is known, only the clicking failed. The filler retries it by itself as the last step.
  const fixed = (label, mode = 'fixed', rules = '') => ({ mode, allowed: [label], allows: (l) => shows(l, label) || shows(label, l), accepts: (s) => shows(s, label), fallback: label, saved, alternates,
    rules: rules || `Only "${label}" may be chosen here.` });
  const exact = saved && real.length ? resolveChoice(real, saved, { ...field, options: real }, { fallback: a?.fallback }) : { ok: false };
  const race = RACE_Q.test(q);
  if (race || IDENTITY_Q.test(q)) {
    if (exact.ok) return fixed(exact.label, race ? 'race' : 'identity');
    const declines = real.filter((o) => isOptOut(o, field));
    const wantsDecline = !saved || isOptOut(saved, field);
    let allowed = wantsDecline ? declines : real;
    if (!allowed.length && !race) return null;
    const first = race ? real[0] || null : null;
    if (!allowed.length) allowed = first ? [first] : [];
    if (!allowed.length) return null;
    const ok = (l) => allowed.some((x) => shows(l, x) || shows(x, l));
    // What the filler picks itself when the AI doesn't settle: a decline (all allowed ones are), else for race the
    // first real option. An identity answer that isn't a decline is never picked without the AI.
    const fallback = wantsDecline ? allowed[0] : race ? declines[0] || first : null;
    return { mode: race ? 'race' : 'identity', allowed, allows: ok, accepts: (s) => !PLACEHOLDER.test(String(s).trim()) && ok(s), fallback, saved, alternates, first: race && !declines.length ? first : null,
      rules: wantsDecline
        ? `The person declines to disclose. Choose the allowed option that says they decline (any wording).${race ? ' If none is offered, the first real option in the list is allowed.' : ''}`
        : 'Choose the allowed option that means the same as the saved answer.' };
  }
  if (isProtected({ question: q, options: real }) || STATUS_Q.test(q)) {
    // Work authorization, sponsorship, consent: only the option that says the saved answer, as everywhere else.
    return exact.ok ? fixed(exact.label) : null;
  }
  if (isSourceQuestion(q)) {
    // "How did you hear about us?": your answer, then Indeed, LinkedIn, Job Board ... in that order (answers.js SOURCES).
    // Pennant, Nov 18: the AI went into "Job Boards" and took Craigslist with Indeed on the screen. The filler now walks
    // this order itself, opening a category on the way (prefer), and the AI is told the same order if that fails.
    const prefer = [...new Set([saved, ...alternates].filter(Boolean))];
    return { mode: 'source', allowed: null, allows: () => true, accepts: (s) => !PLACEHOLDER.test(String(s).trim()), fallback: null, saved, alternates, prefer,
      rules: `Where the person found the job. Pick the first of these that is offered, in this order: ${prefer.map((p) => `"${p}"`).join(', ')}. A category such as "Job Boards" opens a sub-list: open it and pick inside by the same order. Only when none of them is offered, pick the closest.` };
  }
  // No saved answer: nothing to be close to, so the AI would only guess (NCR Atleos, Nov 20: "No, the most common
  // default" for family members in government). The field is left for the person.
  if (!saved.trim()) return null;
  return { mode: 'ordinary', allowed: null, allows: () => true, accepts: (s) => !PLACEHOLDER.test(String(s).trim()), fallback: null, saved, alternates,
    rules: 'An ordinary question: you must leave the field holding the offered option closest in meaning to the saved answer.' };
}

// ---- What the agent sees ----------------------------------------------------------------------------------------
// Runs inside the page. The field (by its page-reader mark), its own controls, its open list, and a cleaned HTML
// fragment of both: no scripts, styles, pictures, hidden or password inputs, ids, classes or handlers, and text that
// looks like an email or a long number is masked.
export function observeField(sf) {
  const el = document.querySelector(`[data-sf="${sf}"]`);
  if (!el) return null;
  const root = document.documentElement;
  let n = Number(root.dataset.sfN || 0);
  const ref = (e) => e.dataset.sf || ((e.dataset.sf = String(++n)), (root.dataset.sfN = String(n)), e.dataset.sf);
  const visible = (e) => { const s = getComputedStyle(e); const r = e.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 2 && r.height > 2; };
  const text = (e) => String((e && (e.innerText || e.textContent)) || '').replace(/\s+/g, ' ').trim();
  const box = el.closest('[data-automation-id^="formField-"]') || el.closest('fieldset') || el.parentElement || el;
  const chips = [...box.querySelectorAll('[data-automation-id="selectedItem"]')].map(text).filter(Boolean);
  const selected = chips.length ? chips.join('; ') : el.tagName === 'INPUT' ? (el.value || '') : text(el);
  const controlled = el.getAttribute('aria-controls');
  let lists = [...document.querySelectorAll('[role="listbox"]')].filter((l) => visible(l) && l.getAttribute('data-automation-id') !== 'selectedItemList');
  const own = lists.filter((l) => (controlled && l.id === controlled) || box.contains(l));
  if (own.length) lists = own;
  const options = lists.flatMap((l) => [...l.querySelectorAll('[role="option"]')]).filter(visible).slice(0, 120).map((o) => ({
    ref: ref(o), label: text(o),
    parent: !!o.querySelector('[data-automation-id="promptParentNode"]') || o.getAttribute('aria-haspopup') === 'true' || o.getAttribute('aria-expanded') !== null,
    selected: o.getAttribute('aria-selected') === 'true', disabled: o.getAttribute('aria-disabled') === 'true',
  })).filter((o) => o.label);
  const controls = [el, ...box.querySelectorAll('button, input:not([type="hidden"]):not([type="password"]), [role="combobox"], [role="button"]')]
    .filter((e, i, all) => all.indexOf(e) === i && visible(e)).slice(0, 12)
    .map((e) => ({ ref: ref(e), role: e.getAttribute('role') || e.tagName.toLowerCase(), text: text(e) || e.getAttribute('placeholder') || e.getAttribute('aria-label') || '' }));
  const KEEP = /^(data-sf|data-automation-id|role|type|placeholder|aria-(?!describedby|labelledby|controls|owns|activedescendant)[\w-]+)$/;
  const mask = (s) => s.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]').replace(/\+?\d[\d\s().-]{6,}\d/g, '[number]');
  const clean = (node, budget) => {
    const copy = node.cloneNode(true);
    copy.querySelectorAll('script, style, svg, img, picture, iframe, noscript, canvas, video, link, meta, input[type="hidden"], input[type="password"]').forEach((x) => x.remove());
    for (const e of [copy, ...copy.querySelectorAll('*')]) {
      for (const at of [...e.attributes]) if (!KEEP.test(at.name)) e.removeAttribute(at.name);
    }
    const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) t.nodeValue = mask(t.nodeValue.replace(/\s+/g, ' ').slice(0, 200));
    return copy.outerHTML.replace(/>\s+</g, '><').slice(0, budget);
  };
  const html = [clean(box, 3500), ...lists.slice(0, 2).map((l) => clean(l, 5000))].join('\n').slice(0, 9000);
  const rects = [box, ...lists].map((e) => e.getBoundingClientRect());
  const x0 = Math.max(0, Math.min(...rects.map((r) => r.left)) - 8), y0 = Math.max(0, Math.min(...rects.map((r) => r.top)) - 8);
  const x1 = Math.min(innerWidth, Math.max(...rects.map((r) => r.right)) + 8), y1 = Math.min(innerHeight, Math.max(...rects.map((r) => r.bottom)) + 8);
  return { selected: selected.slice(0, 300), open: options.length > 0, options, controls, html,
    rect: { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) }, dpr: devicePixelRatio || 1, scrollX, scrollY };
}

// A picture of the field's area as a data URL, or '' when the driver can't take one. Smart Filler's driver
// (filler/workday/cdp-page.js) has captureClip; Playwright pages have screenshot({ clip }).
export async function fieldImage(page, view) {
  if (!view || view.rect.width < 4 || view.rect.height < 4) return '';
  try {
    if (typeof page.captureClip === 'function') {
      const data = await page.captureClip({ x: view.rect.x + view.scrollX, y: view.rect.y + view.scrollY, width: view.rect.width, height: view.rect.height });
      return data ? `data:image/jpeg;base64,${data}` : '';
    }
    const buf = await page.screenshot({ clip: view.rect, type: 'jpeg', quality: 60, timeout: 4000 });
    return buf && buf.length ? `data:image/jpeg;base64,${Buffer.from(buf).toString('base64')}` : '';
  } catch { return ''; }
}

const observe = (page, field) => page.evaluate(observeField, field.id).catch(() => null);
const el = (page, ref) => page.locator(`[data-sf="${ref}"]`).first();
const intoView = (page, ref) => el(page, ref).evaluate((e) => e.scrollIntoView({ block: 'nearest' })).catch(() => {});

// What changed between two views, in words, for the AI's next round.
export function difference(before, after) {
  if (!after) return 'the field is no longer on the page';
  const parts = [];
  if ((before?.selected || '') !== after.selected) parts.push(`the field now shows "${after.selected.slice(0, 80)}" (was "${(before?.selected || '').slice(0, 60)}")`);
  else parts.push(`the field still shows "${after.selected.slice(0, 80)}"`);
  if (!before?.open && after.open) parts.push('a list opened');
  if (before?.open && !after.open) parts.push('the list closed');
  const was = new Set((before?.options || []).map((o) => o.label));
  const fresh = after.options.filter((o) => !was.has(o.label));
  if (after.open && fresh.length && before?.open) parts.push(`the list changed (${after.options.length} options now: ${after.options.slice(0, 5).map((o) => `"${o.label.slice(0, 30)}"`).join(', ')}${after.options.length > 5 ? ', ...' : ''})`);
  return parts.join('; ');
}

// Runs one action against the latest view. Returns { result, view, end } (end: done/stop/ai_check).
async function act(page, field, step, view, policy, typedOk) {
  const known = (ref) => view?.options.find((o) => o.ref === ref) || view?.controls.find((c) => c.ref === ref);
  const option = (ref) => view?.options.find((o) => o.ref === ref);
  const refused = (why) => ({ result: `refused: ${why}`, view });
  switch (step.action) {
    case 'done': case 'stop': case 'ai_check': return { result: step.action, view, end: step.action };
    case 'reread': break;
    case 'wait': await sleep(Math.max(100, Math.min(3000, Number(step.ms) || 800))); break;
    case 'open': await el(page, field.id).click({ timeout: 3000 }).catch(() => {}); break;
    case 'click': case 'key': case 'scroll': case 'type': {
      if (!known(step.ref)) return refused(`ref ${step.ref} is not in the current view (the page redrew; look again)`);
      const o = option(step.ref);
      const choosing = o && !o.parent && (step.action === 'click' || (step.action === 'key' && ['Enter', 'Space'].includes(step.key)));
      if (choosing && o.disabled) return refused(`"${o.label.slice(0, 60)}" is disabled`);
      if (choosing && !policy.allows(o.label)) return refused(`"${o.label.slice(0, 60)}" is not allowed for this question`);
      if (step.action === 'scroll') { await intoView(page, step.ref); break; }
      if (step.action === 'type') {
        if (!typedOk(step.text)) return refused('the text is not from the answer or an offered option');
        await el(page, step.ref).fill(String(step.text).slice(0, 120), { timeout: 3000 }).catch(() => {});
        break;
      }
      if (step.action === 'key') {
        if (!KEYS.has(step.key)) return refused('that key is not allowed');
        await el(page, step.ref).evaluate((e) => { e.scrollIntoView({ block: 'nearest' }); e.focus(); }).catch(() => {});
        await page.keyboard.press(step.key === 'Space' ? ' ' : step.key).catch(() => {});
        break;
      }
      await intoView(page, step.ref);
      await el(page, step.ref).click({ timeout: 3000 }).catch(() => {});
      break;
    }
    default: return refused('unknown action');
  }
  await sleep(250);
  const after = await observe(page, field);
  return { result: difference(view, after), view: after };
}

// Picks one label by the filler's own hand: mouse, then scrolled into view, then keyboard. For the race rule's fallback
// and for a plain click Workday ignored. Returns true when the field shows the label afterwards.
export async function selectLabel(page, field, label, { attempts = 3 } = {}) {
  for (let i = 0; i < attempts; i++) {
    let view = await observe(page, field);
    if (!view) return false;
    if (shows(view.selected, label)) return true;
    if (!view.open) {
      await el(page, field.id).click({ timeout: 3000 }).catch(() => {});
      for (let w = 0; w < 10 && !(view?.open); w++) { await sleep(200); view = await observe(page, field); }
    }
    const o = view?.options.find((x) => x.label === label) || view?.options.find((x) => plain(x.label) === plain(label));
    if (!o) { await page.keyboard.press('Escape').catch(() => {}); continue; }
    await intoView(page, o.ref);
    if (i < 2) await el(page, o.ref).click({ timeout: 3000, ...(i === 1 ? { force: true } : {}) }).catch(() => {});
    else {
      await el(page, o.ref).evaluate((e) => e.focus()).catch(() => {});
      await page.keyboard.press('Enter').catch(() => {});
    }
    for (let w = 0; w < 8; w++) {
      await sleep(200);
      const now = await observe(page, field);
      if (now && shows(now.selected, label)) { await page.keyboard.press('Escape').catch(() => {}); return !!(await settled(page, field, label)); }
    }
    await page.keyboard.press('Escape').catch(() => {});
  }
  return false;
}
// React can put the old value back a moment later: look once more after it settles.
async function settled(page, field, label) {
  await sleep(500);
  const now = await observe(page, field);
  return now && shows(now.selected, label) ? now : null;
}

// The first option, in the policy's preference order, that is offered and not yet tried. An option "says" a preference
// when it is the same words or holds them whole ("Indeed/Glassdoor" says Indeed; "Job Boards" says Job Boards).
export function preferred(options, prefer, tried = new Set()) {
  for (const p of prefer || []) {
    const want = plain(p);
    if (!want) continue;
    const o = (options || []).find((x) => !x.disabled && !x.selected && !tried.has(x.label) && (plain(x.label) === want || ` ${plain(x.label)} `.includes(` ${want} `)));
    if (o) return o;
  }
  return null;
}

// The filler's own walk through policy.prefer: open the list, click the first preferred option; a category redraws the
// list with its children, so look again and go on. Returns the kept value, or null (the AI takes over, with the history).
async function preferPick(page, field, policy, history) {
  const tried = new Set();
  let view = await observe(page, field);
  // Already one of your answers (a chip from an earlier application): keep it. A second click would remove it.
  if (view && policy.accepts(view.selected) && (policy.prefer || []).some((p) => shows(view.selected, p) || plain(view.selected).includes(plain(p)))) return view.selected;
  for (let depth = 0; depth < 4 && view; depth++) {
    if (!view.open) {
      await el(page, field.id).click({ timeout: 3000 }).catch(() => {});
      for (let w = 0; w < 10 && view && !view.open; w++) { await sleep(200); view = await observe(page, field); }
      if (!view?.open) return null;
    }
    const o = preferred(view.options, policy.prefer, tried);
    if (!o) return null;
    tried.add(o.label);
    await intoView(page, o.ref);
    await el(page, o.ref).click({ timeout: 3000 }).catch(() => {});
    let now = view;
    for (let w = 0; w < 10; w++) {
      await sleep(200);
      now = await observe(page, field);
      if (!now || (plain(now.selected) !== plain(view.selected) && policy.accepts(now.selected)) || (now.open && /the list changed/.test(difference(view, now)))) break;
    }
    history.push({ action: 'click', ref: o.ref, text: o.label.slice(0, 60), key: '', result: `filler, preferred order: ${now ? difference(view, now) : 'the field is gone'}`.slice(0, 160) });
    if (!now) return null;
    if (plain(now.selected) !== plain(view.selected) && policy.accepts(now.selected)) {
      await page.keyboard.press('Escape').catch(() => {});
      await sleep(500); // React can still put the old value back
      const end = await observe(page, field);
      return end && policy.accepts(end.selected) ? end.selected : null;
    }
    view = now;
  }
  return null;
}

// The loop. ask(packet) is the server call (/ai/workday-step); it returns { steps, reason }.
// Returns { ok, value, how, rounds, history, why }.
export async function fieldAgent(page, field, { ask, policy, log = () => {}, url = '' }) {
  const history = [];
  const words = [policy.saved, ...policy.alternates].map(plain).join(' ');
  if (policy.prefer?.length) {
    const kept = await preferPick(page, field, policy, history);
    if (kept) { log(`Field agent: "${String(field.question).slice(0, 50)}" now shows "${kept.slice(0, 50)}" (your order)`); return { ok: true, value: kept, how: 'preferred', rounds: 0, history }; }
  }
  let view = await observe(page, field);
  const typedOk = (t) => { const p = plain(t); return !!p && (words.includes(p) || (view?.options || []).some((o) => plain(o.label).includes(p))); };
  let result = history.length ? `the filler tried your order first: ${history[history.length - 1].result}` : 'first look';
  let rounds = 0;
  const finish = async (ok, why = '') => { await page.keyboard.press('Escape').catch(() => {}); await sleep(150); const end = await observe(page, field); return { ok: ok && !!end && policy.accepts(end.selected), value: end?.selected || '', rounds, history, why }; };
  while (ask && rounds < AGENT_ROUNDS) {
    if (!view) return finish(false, 'the field is no longer on the page');
    rounds++;
    const packet = { url, question: String(field.question).slice(0, 400), kind: field.kind, answer: policy.saved.slice(0, 400), alternates: policy.alternates.slice(0, 12),
      rules: policy.rules, allowed: policy.allowed, selected: view.selected, open: view.open, result,
      options: view.options, controls: view.controls, html: view.html, image: await fieldImage(page, view), history: history.slice(-16) };
    let reply;
    try { reply = await ask(packet); } catch (e) { return finish(false, 'the AI could not be reached'); }
    const steps = Array.isArray(reply?.steps) ? reply.steps.slice(0, 4) : [];
    if (!steps.length) return finish(false, 'the AI gave no usable action');
    let end = null;
    for (const step of steps) {
      const out = await act(page, field, step, view, policy, typedOk);
      history.push({ action: step.action, ref: step.ref || '', text: step.text || '', key: step.key || '', result: out.result.slice(0, 160) });
      result = out.result;
      view = out.view;
      if (out.end) { end = out.end; break; }
      if (out.result.startsWith('refused')) break;
    }
    if (end === 'ai_check') return { ...(await finish(false, 'the field asks whether an AI is filling the form')), aiCheck: true };
    if (end === 'stop') break;
    if (end === 'done' || (view && policy.accepts(view.selected) && !view.open)) {
      await sleep(600); // React can still put the old value back
      const now = await observe(page, field);
      if (now && policy.accepts(now.selected)) {
        log(`Field agent: "${String(field.question).slice(0, 50)}" now shows "${now.selected.slice(0, 50)}"`);
        return { ok: true, value: now.selected, how: 'ai', rounds, history };
      }
      view = now;
      result = now ? `not done: the field shows "${now.selected.slice(0, 80)}", which is not an allowed answer here` : 'the field is no longer on the page';
    }
  }
  // The race rule's last step: the filler picks the first real option itself.
  if (policy.fallback) {
    if (await selectLabel(page, field, policy.fallback)) {
      const now = await observe(page, field);
      return { ok: true, value: now?.selected || policy.fallback, how: 'fallback', rounds, history };
    }
  }
  return finish(false, ask ? 'the AI did not leave an allowed answer in the field' : 'the AI is off for this run');
}
