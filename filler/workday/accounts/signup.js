// Creates an account on any application site without knowing the site: find the sign-up form, fill the fixed email and
// password, submit, then finish an email code or link if the site asks for one. No site-specific code.
// Each site gets a new random password that fits the rules the page states; if the site refuses it, it tries again.
//
// Outcomes: verified (signed in or email confirmed), created (form accepted, nothing to confirm), exists (the site says
// the email already has an account), not_needed (the site lets you apply as a guest), closed (the job is gone),
// needs_human (CAPTCHA, terms not allowed, a question it can't answer), failed.
import { PASSWORD_ERROR, generatePassword, readRules } from './passwords.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CREATE = /^(create( an| your| new)? account|sign ?up|register|new user|join( now)?|get started)\b/i;
const SIGN_IN = /^(sign ?in|log ?in)\b/i;
const SUBMIT = /^(create( an| your| new)? account|sign ?up|register|submit|continue|next|verify|confirm)\b/i;
const EXISTS = /already (exists|registered|in use|been registered)|account (with|for) this email|email (address )?is (already )?(taken|in use|registered)/i;
const CHECK_EMAIL = /verify your (email|account)|confirm your (email|account)|check your (email|inbox)|(sent|emailed) (you )?(an? )?(email|link|code)|(email|link|code) has been sent|confirmation (email|link)|activat(e|ion) (your account|email|link)/i;
const TERMS = /agree|terms|privacy|consent|policy/i;
// A box labeled only "I accept" / "I acknowledge", with the agreement written beside it (Evolent, Copeland on Workday).
const SHORT_ACCEPT = /^(i )?(accept|agree|acknowledge|consent)( to (the )?(above|this|terms))?[.!]?$/i;
// A box labeled only "I understand" / "I have read", under the site's privacy or data-use notice (Acxiom on Workday).
const SHORT_UNDERSTAND = /^(i )?(understand|understood|have read( and understand)?|confirm (that )?i have read)( (the|this) (above|notice|statement))?[.!]?$/i;
const CONSENT_TEXT = /\b(terms|privacy|personal (data|information)|data protection|processing of my|notice|policy|use (of )?(my|your) (personal )?(data|information)|information we collect)\b|\bdata\b.{0,40}\bfor the purposes? of\b/i;
const NOT_TERMS = /marketing|newsletter|promotional|text messages?|\bsms\b|job alerts?|news and updates|special offers/i;
// Asking to be sent information, surveys, news, offers or job openings. Whole phrases, because a privacy notice also says
// "information" and "job opportunities".
const OPT_IN = /feedback surveys?|contact me about|\babout (?!you\b)(\w+ ){0,3}(job|career) opportunities|\bto receive (?!my\b|your\b)(\w+ ){0,2}(information|surveys?|news|offers|(job|career) opportunities)\b|\bsend me\b[^.]{0,80}\b(information|surveys?|news|offers|(job|career) opportunities)\b/i;
// Wording a privacy or terms text also uses for its own notices: an opt-in only where the text has no such wording.
const MAYBE_OPT_IN = /keep me informed|\bto hear about (?!us\b)|\b(to receive|receiving) (\w+ ){0,2}(communications|updates)\b(?![^.]{0,60}\bapplication)|\b(informed|notified) of (\w+ ){0,3}(job|career) opportunities/i;
// The part of OPT_IN that is only contact about jobs. "about our products and job opportunities" is more than that, but
// "about current and future job opportunities" is not.
const JOB_CONTACT = /\b((contact|send) me |to receive )?(about )?(?!you\b)((?!and\b|or\b)\w+ |(new|open|current|present|existing|available|other|similar|relevant|this) (and|or) ){0,3}(job|career) opportunities\b/gi;
// Other things a sentence can opt in to beside job contact.
const ALSO_OPT_IN = /\b(surveys?|news|offers|promotions?)\b|\b(about|opportunities,? (and|or)) ((the|our|its|other) )?(company|products|services|events|updates)\b/i;
// Where a sentence ends: a full stop with or without a space after it (not the dots of a web address), or a line break.
const SENTENCE_END = /(?<=[.!?]["'”’)\]]*)(?=\s|[A-Z])|(?=\n\s*[^a-z\s])/;
// A personal statement (age, licence, work authorization, record): never ticked as consent, whatever notice is near it.
const PERSONAL = /certif(y|ied|ication)|authori[sz](ed|ation) to work|work authori[sz]ation|sponsor|licen[sc]e|years of age|\b(18|21)\b|convicted|felony|criminal|veteran|citizen|disabilit|clearance/i;
// A box labeled only "Yes" or "OK": it means what the text beside it says.
const BARE_YES = /^(yes|ok(ay)?)[.!]?$/i;
// The site's error after Create Account when a box was left empty ("Please check the box to continue").
const BOX_REQUIRED = /check (the |this )?box|tick (the |this )?box|you must (accept|agree)|please (accept|agree)|box is required|must be (checked|ticked)/i;
const APPLY = /^apply( now| for (this )?job| to (this )?job)?$/i;
const GUEST = /^(apply manually|continue as (a )?guest|apply as (a )?guest|apply without (an )?account|guest apply)\b/i;
const CLOSED = /no longer (available|accepting|open)|position has been filled|job (posting )?(has been |is )?(closed|filled|removed|expired)|page you are looking for (doesn.t|does not) exist|job (was )?not found|posting (has )?expired/i;
const TRIES = 3;

// Everything the engine needs to know about the page, read in one pass inside it. Elements get a data-jaa id so the
// next step can act on exactly what was read.
function readPage() {
  let n = 0;
  const id = (el) => el.dataset.jaa || (el.dataset.jaa = String(++n + Math.random()).replace('.', ''));
  const visible = (el) => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
  const text = (el) => (el ? (el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || '') : '').replace(/\s+/g, ' ').trim();
  const labelOf = (el) => {
    const l = (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)) || el.closest('label');
    const by = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((x) => document.getElementById(x)).filter(Boolean).map(text).join(' ');
    return [text(l), by, el.getAttribute('aria-label'), el.placeholder, el.name, el.id, el.getAttribute('autocomplete'), el.getAttribute('data-automation-id')].filter(Boolean).join(' ');
  };
  const inputs = [...document.querySelectorAll('input, textarea, select')].filter((e) => visible(e) && !e.disabled && !['hidden', 'submit', 'button', 'image', 'file', 'reset'].includes(e.type))
    .map((e) => ({ id: id(e), tag: e.tagName, type: e.type || '', label: labelOf(e).slice(0, 200), value: e.type === 'password' ? (e.value ? 'x' : '') : e.type === 'checkbox' ? (e.checked ? 'on' : '') : e.value,
      required: e.required || e.getAttribute('aria-required') === 'true', min: e.minLength > 0 ? e.minLength : 0, max: e.maxLength > 0 ? e.maxLength : 0 }));
  const buttons = [...document.querySelectorAll('button, input[type="submit"], input[type="button"], a, [role="button"], [role="link"]')].filter(visible)
    .map((e) => ({ id: id(e), label: text(e).slice(0, 80), submit: e.type === 'submit', inForm: !!e.closest('form') })).filter((b) => b.label);
  const captcha = [...document.querySelectorAll('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com"], .g-recaptcha, .h-captcha, .cf-turnstile')]
    .some((w) => { const r = w.getBoundingClientRect(); return visible(w) && r.width >= 30 && r.height >= 30 && !/invisible/.test((w.getAttribute('data-size') || '') + (w.getAttribute('src') || '')) && !w.closest('.grecaptcha-badge'); });
  const alerts = [...document.querySelectorAll('[role="alert"], [aria-live="assertive"], [data-automation-id="inputAlert"], [class*="error" i]')].filter(visible).map(text).filter(Boolean).join(' | ').slice(0, 300);
  return { url: location.href, inputs, buttons, captcha, alerts, body: (document.body?.innerText || '').slice(0, 5000) };
}

const isEmail = (i) => i.type === 'email' || /e-?mail/i.test(i.label);
// A box for the code a site emails you. Not a postal, zip, phone, country, promo or referral code.
const NOT_A_SIGNIN_CODE = /postal|zip|phone|country|area|promo|coupon|discount|referral|employee|job|req(uisition)?\b|source/i;
export const isCode = (i) => i.type !== 'password' && /one-time-code|\bcode\b|otp|verification|passcode/i.test(i.label) && !NOT_A_SIGNIN_CODE.test(i.label);
const NAME = { firstName: /first|given/i, lastName: /last|family|surname/i, phone: /phone|mobile/i };

async function act(page, id, fn) {
  const loc = page.locator(`[data-jaa="${id}"]`).first();
  await fn(loc);
}

async function look(page) {
  return page.evaluate(readPage);
}

// The page shows a box for a code the site emailed (a batch run then waits for the person to type it there).
export async function codeAsked(page) {
  return (await look(page).catch(() => ({ inputs: [] }))).inputs.some(isCode);
}

// Why an account was left unconfirmed when Gmail had no verification email in time.
export const NO_EMAIL = 'No verification email arrived in time.';

// Waits for the page to settle after a click: the address or the visible fields change, or a few seconds pass.
async function settle(page, before, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await sleep(400);
    const now = await look(page).catch(() => null);
    if (now && (now.url !== before.url || now.inputs.map((i) => i.id + i.label).join() !== before.inputs.map((i) => i.id + i.label).join() || now.alerts !== before.alerts)) {
      await sleep(600);
      return look(page);
    }
  }
  return look(page);
}

// A sign-up box's label and the text closest to it: the first wrapper, at most 8 levels up, with more than 25
// characters besides the label and the site's own error (on Workday that can be the form itself).
// own: the part of that text that is about this box. In a wrapper shared with other fields, that is what stands between
// the field before it (with its label) and the box.
// lines: the same part, uncut, with a line break around each block so that a heading and a paragraph stay apart.
// name: the label, or what the page tells a screen reader when there is none.
// Also whether the site marks the box invalid or shows its error (alert) next to it.
function nearBox(el, alert) {
  const lab = (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)) || el.closest('label');
  const label = (lab?.innerText || '').trim();
  const by = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' ').trim();
  const alerts = alert ? alert.split(' | ').filter(Boolean) : [];
  let node = el.parentElement, text = '', error = false;
  for (let i = 0; node && i < 8; i++, node = node.parentElement) {
    let t = (node.innerText || '').trim();
    if (t.length > 1500) break;
    if (i < 4 && alerts.some((a) => t.includes(a))) error = true;
    for (const a of alerts) t = t.split(a).join(' ').trim();
    text = t;
    if (t.length - label.length > 25) break;
  }
  let own = text, lines = text;
  const fields = node ? [...node.querySelectorAll('input:not([type="hidden"]), select, textarea')].filter((f) => f !== el) : [];
  if (fields.length) {
    const prev = fields.filter((f) => f.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).pop();
    const prevLabel = prev?.labels?.[0];
    const range = document.createRange();
    range.setStart(node, 0);
    if (prev) range.setStartAfter(prevLabel && (prevLabel.contains(prev) || prev.compareDocumentPosition(prevLabel) & Node.DOCUMENT_POSITION_FOLLOWING) ? prevLabel : prev);
    range.setEndBefore(el);
    own = range.toString().replace(/\s+/g, ' ').trim() || text;
    const part = range.cloneContents();
    for (const block of part.querySelectorAll('p, div, li, br, h1, h2, h3, h4, h5, h6')) { block.before('\0'); block.after('\0'); }
    lines = part.textContent.replace(/\s+/g, ' ').replace(/ ?\0 ?/g, '\n').trim();
  }
  return { label: label.slice(0, 120), name: label || by || el.getAttribute('aria-label') || '', context: text.slice(0, 900), own: own.slice(-900), lines, invalid: !!el.closest('[aria-invalid="true"]'), error };
}

function readNear(page, id, alert = '') {
  return page.locator(`[data-jaa="${id}"]`).evaluate(nearBox, alert)
    .catch(() => ({ label: '', name: '', context: '', own: '', lines: '', invalid: false, error: false }));
}

// The text closest to the box is the site's terms, privacy or data-use notice, and no personal statement or marketing.
const consentNotice = (near) => CONSENT_TEXT.test(near.context) && !NOT_TERMS.test(near.context) && !PERSONAL.test(near.context);

// The text without its contact about jobs, where the same sentence is also a privacy, terms or data-use notice.
const withoutNoticeJobs = (text) => text.split(SENTENCE_END)
  .map((s) => (CONSENT_TEXT.test(s) && !ALSO_OPT_IN.test(s) ? s.replace(JOB_CONTACT, ' ') : s)).join('');

// A marketing or contact opt-in, by the words of a label or of the text that belongs to a box. full: all of the box's
// text. Contact about jobs is let through only when nothing in it opts in to anything else.
const optIn = (words, full) => NOT_TERMS.test(words) || (OPT_IN.test(words) && (NOT_TERMS.test(full) || OPT_IN.test(withoutNoticeJobs(full)))) || (MAYBE_OPT_IN.test(words) && !CONSENT_TEXT.test(words));

const labelOptsIn = (near, box) => optIn(near.label || box.label, `${near.name || box.label}. ${near.lines}`);
const ownTextOptsIn = (near) => optIn(near.own, near.lines || near.own);

// A label that only agrees ("I Agree", "Yes, I accept *", "I agree (optional)"): what it agrees to is in the box's own text.
const isShort = (label) => { const l = label.replace(/^yes,? |[\s*]*(\(optional\))?[\s*]*$/gi, ''); return SHORT_ACCEPT.test(l) || SHORT_UNDERSTAND.test(l); };

// Ticks a sign-up box and says whether it stayed ticked.
async function tick(page, id) {
  // Workday hides the real box under a drawn one: if checking it didn't stick, click its label instead.
  await act(page, id, async (l) => {
    await l.check({ force: true }).catch(() => {});
    if (!(await l.isChecked().catch(() => false))) await l.evaluate((e) => { const lb = e.id && document.querySelector(`label[for="${CSS.escape(e.id)}"]`); (lb || e).click(); });
  });
  await sleep(400); // a redraw can untick it
  return page.locator(`[data-jaa="${id}"]`).isChecked().catch(() => false);
}

// Fills the sign-up form on the page. Returns null when filled, or the reason it can't be.
async function fillSignup(page, state, { email, password, profile, acceptTerms, repair, log = () => {} }) {
  const passwords = state.inputs.filter((i) => i.type === 'password');
  const emailBox = state.inputs.find(isEmail);
  if (!emailBox || !passwords.length) return 'No sign-up form found on the page.';
  await act(page, emailBox.id, (l) => l.fill(email));
  for (const p of passwords.slice(0, 2)) await act(page, p.id, (l) => l.fill(password)); // password, then "confirm password"
  for (const i of state.inputs) {
    if (i.value || i.type === 'checkbox' || i.type === 'password' || isEmail(i)) continue;
    const key = Object.keys(NAME).find((k) => NAME[k].test(i.label));
    if (key && profile[key]) await act(page, i.id, (l) => l.fill(profile[key]));
  }
  for (const box of state.inputs.filter((i) => i.type === 'checkbox' && !i.value)) {
    const near = await readNear(page, box.id);
    const left = () => log(`Left the box "${(near.label || box.label).slice(0, 80)}" unticked.`);
    // A box that opts in to marketing, newsletters or text messages is never ticked, even one that says "I agree".
    if (labelOptsIn(near, box) || (isShort(near.name) && ownTextOptsIn(near))) {
      if (!box.required) { left(); continue; }
      return `The sign-up form requires the box "${(near.label || box.label).slice(0, 80)}", and marketing or text-message boxes are never ticked.`;
    }
    const shortConsent = acceptTerms && (SHORT_ACCEPT.test(near.label) || SHORT_UNDERSTAND.test(near.label)) && consentNotice(near);
    if (shortConsent) log(`Accepting the terms box "${near.label}": the text beside it is the site's terms and privacy notice.`);
    // The words a person reads: the label's own text, not the box's id or name (an id like "agree" says nothing).
    if (!TERMS.test(near.label || box.label) && !shortConsent) {
      // A short label such as "I accept" may have its explanation beside it.
      // Ask the same recovery service about only this checkbox's local text.
      if (!repair || !acceptTerms) {
        if (!box.required) { left(); continue; }
        return 'Unrecognized required checkbox; cannot assume it is consent.';
      }
      const context = await page.locator(`[data-jaa="${box.id}"]`).evaluate(el => {
        let node = el.parentElement;
        for (let i = 0; node && i < 3; i++, node = node.parentElement) {
          const text = (node.innerText || '').trim();
          if (text.length > 25) return text.slice(0, 900);
        }
        return '';
      });
      let decision;
      try { decision = await repair({ question: box.label, kind: 'checkbox', value: '',
        original: 'Accept terms and privacy policy only. Do not opt into marketing or attest personal facts.',
        error: 'Unchecked checkbox prevents account creation.', constraints: { context }, options: ['Yes', 'No'], history: [] }); }
      catch { return 'AI could not classify the account checkbox.'; }
      if (decision?.action !== 'set' || !/^(yes|true)$/i.test(decision.value)) {
        if (!box.required) { left(); continue; }
        return 'AI could not identify required checkbox as authorized consent.';
      }
    }
    if (!acceptTerms) return `The site asks you to accept its terms ("${box.label.slice(0, 80)}"). Accepting is off in the settings.`;
    // Create Account is only clicked with the box really ticked: a refused sign-up costs the job.
    if (!(await tick(page, box.id))) return `Could not tick the box "${(near.label || box.label).slice(0, 80)}" on the sign-up form.`;
  }
  const after = await look(page);
  const blank = after.inputs.filter((i) => i.required && !i.value && i.type !== 'checkbox');
  if (blank.length) return `The sign-up form asks for more than email and password: ${blank.map((b) => b.label.slice(0, 40)).join('; ')}`;
  return null;
}

const boxRefusal = (label, why) => `The site requires the box "${label || 'a checkbox'}" before creating the account, and it was not ticked: ${why}.`;

// The site refused the sign-up because a box must be ticked. Finds that box (the one the site marks invalid or shows
// its error beside, or the only empty one) and ticks it if it is a terms, privacy or data-use box and accepting terms
// is on. Returns { label, problem }: problem is null when the box is now ticked.
async function tickRequiredBox(page, state, acceptTerms) {
  const open = state.inputs.filter((i) => i.type === 'checkbox' && !i.value);
  const boxes = [];
  for (const box of open) boxes.push({ box, ...(await readNear(page, box.id, state.alerts)) });
  const pointed = boxes.filter((b) => b.invalid || b.error);
  const hit = pointed.length === 1 ? pointed[0] : boxes.length === 1 ? boxes[0] : null;
  const label = hit ? (hit.label || hit.box.label).slice(0, 80) : '';
  const no = (why) => ({ label, problem: boxRefusal(label, why) });
  if (!hit) return no('could not tell which box');
  if (!acceptTerms) return no('accepting terms is off in the settings');
  if (labelOptsIn(hit, hit.box) || ownTextOptsIn(hit) || NOT_TERMS.test(hit.context)) return no('it is a marketing, job-alert or text-message box');
  if (PERSONAL.test(hit.label || hit.box.label)) return no('it is a personal statement');
  // Only the label, or a short label with the notice right next to it, can make it a consent box.
  const short = SHORT_ACCEPT.test(hit.label) || SHORT_UNDERSTAND.test(hit.label) || BARE_YES.test(hit.label);
  const consent = (TERMS.test(hit.label) && !PERSONAL.test(hit.context)) || (short && consentNotice(hit));
  if (!consent) return no('it is not a terms or privacy box');
  if (!(await tick(page, hit.box.id))) return no('the tick did not stick');
  return { label, problem: null };
}

function pick(buttons, re, avoid) {
  return buttons.find((b) => re.test(b.label) && !(avoid && avoid.test(b.label)));
}

// The rules the page states for the password: the hint text, an error, and the box's own length limits.
function rulesOf(state, extra = {}) {
  const boxes = state.inputs.filter((i) => i.type === 'password');
  const minLength = Math.max(0, ...boxes.map((b) => b.min));
  const maxLength = Math.min(...boxes.map((b) => b.max || Infinity));
  return { ...readRules(`${state.body} ${state.alerts}`, { minLength, maxLength: Number.isFinite(maxLength) ? maxLength : 0 }), ...extra };
}

export async function createAccount(page, { url, email, password: given = null, profile = {}, acceptTerms = false, readEmail = null, deferVerificationLink = false, log = () => {}, stay = false, repair = null, recordDir = null }) {
  const since = new Date();
  // stay: the page is already on the sign-up step (the filler got there), so don't load it again.
  if (!stay) await page.goto(url, { waitUntil: 'domcontentloaded' });
  let state = await settle(page, { url: '', inputs: [], alerts: '' }, 4000);

  // Get to the sign-up form. From a job page: Apply, then a guest path if the site has one. Many sites open on a
  // sign-in form, with "Create account" as a link or a second step.
  let applied = false;
  for (let hop = 0; hop < 5; hop++) {
    if (state.captcha) return { status: 'needs_human', reason: 'CAPTCHA on the sign-up page.' };
    if (CLOSED.test(state.body)) return { status: 'closed', reason: 'The job is no longer open.' };
    const passwords = state.inputs.filter((i) => i.type === 'password').length;
    // A sign-up form: "confirm password", or one password box sent by a Create-account button of its own form.
    const signupForm = passwords >= 2 || (passwords === 1 && state.buttons.some((b) => b.inForm && b.submit && CREATE.test(b.label)));
    if (signupForm && state.inputs.some(isEmail)) break;
    // After Apply, an application form with no password anywhere: this site takes guests, no account needed.
    if (applied && !passwords && state.inputs.length >= 3) return { status: 'not_needed', reason: 'The site lets you apply without an account.' };
    const go = pick(state.buttons, GUEST) || (!passwords && pick(state.buttons, APPLY)) || pick(state.buttons, CREATE) || (!passwords && pick(state.buttons, SIGN_IN));
    if (!go) break;
    if (GUEST.test(go.label) || APPLY.test(go.label)) applied = true;
    log(`Opening "${go.label}"`);
    await act(page, go.id, (l) => l.click());
    state = await settle(page, state);
  }

  let rules = rulesOf(state);
  let password = given || generatePassword(rules);
  let sent = false;
  // recordDir: save what the site showed and answered around the Create Account click (see diagnose.js).
  // The recorder writes files, so it is loaded only when asked for (never in Smart Filler's copy of this file).
  const rec = recordDir ? (await import('./diagnose.js')).signupRecorder(page, { dir: recordDir, password: () => password }) : null;
  let retriedBox = null; // the box ticked after a "check the box" refusal: once per sign-up
  let boxStop = null;    // why the sign-up stopped over a box the site requires
  for (let attempt = 1; ; attempt++) {
    const problem = await fillSignup(page, state, { email, password, profile, acceptTerms, repair, log });
    if (problem) rec?.save();
    if (problem) return { status: problem.startsWith('No sign-up') ? 'failed' : 'needs_human', reason: problem, password: null };
    state = await look(page);
    const inForm = state.buttons.filter((b) => b.inForm);
    const submit = pick(inForm, CREATE, SIGN_IN) || inForm.find((b) => b.submit && !SIGN_IN.test(b.label)) || pick(state.buttons, CREATE, SIGN_IN) || pick(state.buttons, SUBMIT, SIGN_IN);
    if (!submit) return { status: 'needs_human', reason: 'Filled the sign-up form, but found no button to create the account.', password: null };
    if (rec) { await rec.stage(`before-${attempt}`, state); rec.listen(); }
    const before = state;
    await act(page, submit.id, (l) => l.click());
    state = await settle(page, state, 12000);
    // If all that changed is the old error going away (its box is ticked now), wait for what the click itself does.
    if (before.alerts && !state.alerts && state.url === before.url && state.inputs.map((i) => i.id).join() === before.inputs.map((i) => i.id).join()) state = await settle(page, state, 12000);
    // Say what the click did, not what was meant: a page that stays the same means the site never took the form.
    const changed = state.url !== before.url || state.alerts !== before.alerts || state.inputs.map((i) => i.id).join() !== before.inputs.map((i) => i.id).join();
    log(changed ? `Clicked "${submit.label}": the page changed` : `Clicked "${submit.label}", but the page did not change`);
    sent = true;
    if (rec) await rec.stage(`after-${attempt}`, state);
    // Refused because a box must be ticked: tick it and send the form once more, if it is a terms or privacy box.
    if (state.inputs.some((i) => i.type === 'password') && BOX_REQUIRED.test(state.alerts)) {
      const box = retriedBox !== null ? { problem: boxRefusal(retriedBox, 'the site refused it again') } : await tickRequiredBox(page, state, acceptTerms);
      if (box.problem) { boxStop = box.problem; break; }
      retriedBox = box.label;
      log(`The site asked for the box "${box.label}" to be ticked. Ticked it and trying once more.`);
      state = await look(page);
      continue;
    }
    // Refused because of the password: make one that fits what the error says, and send the form again.
    const refused = state.inputs.some((i) => i.type === 'password') && PASSWORD_ERROR.test(state.alerts) && !EXISTS.test(state.alerts);
    if (!refused || given || attempt >= TRIES) break;
    // An error that names no rule gets a plainer password: no specials first, then also shorter.
    const fromError = readRules(state.alerts);
    const fallback = attempt === 1 ? { noSpecial: true } : { noSpecial: true, max: 12 };
    rules = { ...rules, ...rulesOf(state), ...(Object.keys(fromError).length ? {} : fallback) };
    log(`The site refused the password (${state.alerts.slice(0, 80)}). Trying another.`);
    password = generatePassword(rules);
  }
  const result = boxStop ? { status: 'needs_human', reason: boxStop } : await finish(page, state, { since, readEmail, deferVerificationLink, log });
  if (rec) {
    await rec.stage('end', await look(page));
    rec.note('result', { status: result.status, reason: result.reason });
    // When the outcome is unclear, say whether the site emailed at all (Workday sends its email within seconds).
    if (readEmail && ['verification_pending', 'needs_human'].includes(result.status)) {
      const mail = await readEmail({ since, hostHint: new URL(page.url()).hostname, want: 'any', timeoutMs: 20_000 }).catch(() => null);
      rec.note('email', mail ? { arrived: true, subject: mail.subject, from: mail.from } : { arrived: false, waitedSeconds: 20 });
    }
    rec.save();
    log(`Sign-up recorded: ${rec.file}`);
  }
  // The password is kept whenever the site may now have an account with it.
  const kept = sent && !boxStop && !['failed', 'exists'].includes(result.status);
  return { ...result, password: kept ? password : null };
}

// After the sign-up click: read what the site says and finish an email step if there is one.
async function finish(page, state, { since, readEmail, deferVerificationLink, log }) {
  if (state.captcha) return { status: 'needs_human', reason: 'CAPTCHA after creating the account.' };
  const said = `${state.alerts} ${state.body}`;
  if (EXISTS.test(state.alerts)) return { status: 'exists', reason: 'The site says this email already has an account.' };
  const codeBox = state.inputs.find(isCode);
  if (codeBox || CHECK_EMAIL.test(said)) {
    if (!codeBox && deferVerificationLink) return { status: 'verification_pending', reason: 'The site asked you to verify the account by email.' };
    if (!readEmail) return { status: 'needs_human', reason: 'The site sent a verification email, and Gmail isn\'t set up.' };
    log('Waiting for the verification email…');
    const mail = await readEmail({ since, hostHint: new URL(state.url).hostname, want: codeBox ? 'code' : 'any' });
    if (!mail) return { status: 'needs_human', reason: NO_EMAIL };
    if (codeBox && mail.code) {
      await act(page, codeBox.id, (l) => l.fill(mail.code));
      const now = await look(page);
      const go = pick(now.buttons, SUBMIT, SIGN_IN) || now.buttons.find((b) => b.submit);
      if (go) await act(page, go.id, (l) => l.click());
      const after = await settle(page, now, 10000);
      if (after.inputs.some(isCode) && after.alerts) return { status: 'needs_human', reason: `The site didn't accept the code: ${after.alerts}` };
      return { status: 'verified', reason: `Confirmed with the code from "${mail.subject}".` };
    }
    if (mail.link) {
      await page.goto(mail.link, { waitUntil: 'domcontentloaded' });
      await sleep(2000);
      return { status: 'verified', reason: `Confirmed with the link in "${mail.subject}".` };
    }
    return { status: 'needs_human', reason: 'The verification email had no code or link the engine could use.' };
  }
  if (state.alerts && state.inputs.some((i) => i.type === 'password')) return { status: 'failed', reason: `The site refused the sign-up: ${state.alerts}` };
  // Only call it signed in if the password boxes stay gone: Workday clears the page and then shows Sign In.
  if (!state.inputs.some((i) => i.type === 'password')) {
    await sleep(4000);
    const later = await look(page);
    if (later.inputs.some((i) => i.type === 'password')) return { status: 'verification_pending', reason: 'Signup returned to Sign In; account creation and email verification are unconfirmed.' };
    // Workday's sign-in chooser ("Sign in with email") has no password box either: that's not signed in (DraftKings, Nov 17).
    if (later.buttons.some((b) => /^sign in with email$|^sign in$/i.test(String(b.label || '').trim()) || /signInWithEmail|signInLink/i.test(String(b.auto || ''))))
      return { status: 'verification_pending', reason: 'Signup ended on the sign-in choices; the account may need confirming by email.' };
    return { status: 'verified', reason: 'Signed in after creating the account.' };
  }
  return { status: 'needs_human', reason: 'Signup did not show a success result; account creation is unconfirmed.' };
}
