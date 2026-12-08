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
export const SOURCE_Q = /how did you (first )?(hear|find|learn|come across)|where did you (hear|find|see|learn)|how were you (referred|introduced)|(referral|recruiting|candidate|job|application) source|^source$|hear about (us|this)/i;
// The US state list's military-mail entries ("Armed Forces Americas", "Armed Forces Europe", ...) are places, not a
// veteran signal, so the protected checks skip them when reading the options. The question's own words always count.
const MILITARY_MAIL_STATE = /^\s*armed forces (americas|europe|pacific|africa|canada|middle east)\b/i;
const optionText = (field) => (field.options || []).filter((o) => !MILITARY_MAIL_STATE.test(String(o))).join(' ');
export const isProtected = (field) => !SOURCE_Q.test(field.question || '') && PROTECTED.test(`${field.question || ''} ${optionText(field)}`);

// identity, strict or ordinary: the same words as server/ai.py (classify_question). Anything protected-looking that is not
// plainly identity stays strict. Only identity accepts the AI's same-meaning pick (the server marks it match "closest").
const IDENTITY_Q = /\b(race|racial|ethnic\w*|hispanic|latin[oax]|gender|sex|sexual orientation|transgender|pronouns?|disabilit\w*|disabled|veteran|military service|armed forces)\b/i;
const STRICT_Q = /\b(work authori[sz]ation|authori[sz]ed to work|legally (authori[sz]ed|eligible|permitted)|eligible to work|right to work|sponsor\w*|visa|consent|i agree|i acknowledge|terms (and|&) conditions|terms of (use|service)|privacy (policy|notice)|salary|compensation|pay (expectation|rate)|social security|ssn|passport|national id|date of birth|birth ?date|convict\w*|criminal|felony|background check|drug test)/i;
// Age, money, ID and immigration words: the saved answer only (same words as server/ai.py).
const MORE_STRICT_Q = /\b(dob|bank|routing|account number|driver.?s licen[sc]e|work permit|immigration|age|old are you|years of age|ssn|salary|compensation)\b/i;
const NEVER_REASONED = /social security|ssn|passport|national id|date of birth|birth ?date|\bdob\b|bank|routing|account number|driver|\bage\b|old are you|years of age|salary|compensation|pay (expectation|rate)|consent|i agree|i acknowledge|terms|privacy|convict|criminal|felony|background|drug/i;
export function classifyQuestion(field) {
  const text = `${field.question || ''} ${optionText(field)}`;
  return STRICT_Q.test(text) ? 'strict' : IDENTITY_Q.test(text) ? 'identity' : MORE_STRICT_Q.test(text) ? 'strict' : 'ordinary';
}

const RYES = /^(yes|y|true|on|checked)$/i;
const RNO = /^(no|n|false|off|unchecked)$/i;
// Complete opt-out answers, compared as whole answers (after case, punctuation and an identity question's display
// label). "I decline sponsorship" contains "decline" but is an answer, not an opt-out, so it isn't here.
const OPT_OUTS = new Set([
  'decline', 'decline to answer', 'decline to state', 'decline to self identify', 'decline to identify', 'decline to disclose',
  'i decline to answer', 'i decline to state', 'i decline to self identify', 'i decline to identify', 'i decline to disclose',
  'prefer not to answer', 'prefer not to say', 'prefer not to disclose', 'prefer not to self identify', 'prefer not to respond',
  'i prefer not to answer', 'i prefer not to say', 'i prefer not to disclose', 'i prefer not to self identify', 'i prefer not to respond',
  'i do not wish to answer', 'i don t wish to answer', 'i do not want to answer', 'i don t want to answer',
  'i do not wish to self identify', 'i don t wish to self identify', 'i do not wish to disclose', 'i don t wish to disclose',
  'i do not wish to identify', 'i do not wish to provide this information', 'i do not wish to respond',
  'i choose not to answer', 'i choose not to disclose', 'i choose not to self identify', 'i choose not to identify',
  'choose not to answer', 'choose not to disclose', 'choose not to self identify',
  'i would rather not say', 'i would rather not answer', 'rather not say', 'no answer', 'not disclosed', 'not declared',
  // Nasdaq (Nov 13): "I elect not to self-identify." saved, "Wish to not disclose" offered.
  'i elect not to self identify', 'elect not to self identify', 'i elect not to answer', 'i elect not to disclose', 'i elect not to identify',
  'wish to not disclose', 'i wish to not disclose', 'wish not to disclose', 'i wish not to disclose', 'wish not to answer', 'i wish not to answer',
  'i wish to not answer', 'wish to not answer', 'i wish not to self identify', 'i wish to not self identify',
]);

// Words as an answer: case and punctuation don't matter; every word, qualifier and number does.
// Symbols that are part of an answer stay: "C++" is not "C#" or "C", "7+" is not "7", "<5" is not "5", "50%" is not
// "50", and a minus that starts a number is its sign, with or without a space after it ("- 5" is minus five). A dash
// after a word or a number is a dash ("5 - 7", "non-5"). A space before such a symbol is only formatting ("7 +").
const plain = (s) => String(s || '').toLowerCase().replace(/[\u2212\uFE63\uFF0D]/g, '-')
  .replace(/-\s*(?=\d)/g, (m, at, all) => (/[\p{L}\p{N}]\s*$/u.test(all.slice(0, at)) ? ' ' : '\u0001'))
  .replace(/[^\p{L}\p{N}+#<>=%\u0001]+/gu, ' ').replace(/\u0001/g, '-')
  .replace(/\s+(?=[+#%])/g, '').trim();
// Endings that are only how a site labels its options, never part of the answer, and only on questions where that's
// so: Workday's "(United States of America)" after EEO identity answers. On a location or work-authorization question
// a country in parentheses changes the answer, so it stays.
const IDENTITY = /\b(race|racial|ethnic|hispanic|latin[oax]|gender|sex|veteran|disabilit|disabled)/i;
const DISPLAY = /\s*\((united states of america|usa|us)\)\s*$/i;
// A dial code after a country name ("United States of America (+1)", "Canada+1") is how phone lists label a country:
// only where the question is about a country or a phone, and never when the code is all there is.
const DIAL_Q = /\b(country|phone|mobile|telephone|dial(ing)?|calling)\b/i;
const DIAL = /\s*\(?\+\d{1,4}\)?\s*$/;
const shown = (option, field) => {
  let s = String(option);
  if (IDENTITY.test(`${field?.question || ''}`) || IDENTITY.test(s)) s = s.replace(DISPLAY, '');
  if (DIAL_Q.test(`${field?.question || ''}`) && s.replace(DIAL, '').trim()) s = s.replace(DIAL, '');
  return s;
};

// Any whole answer that only withholds: "I don't wish to declare", "Prefer not to identify", "I elect not to answer",
// "(I do not wish to answer.)". The whole answer must be the refusal, so "I prefer not to relocate" or "Male" never
// match: only these verbs about answering or identifying.
const WITHHOLD = /^(?:i )?(?:(?:do not|don t|dont) (?:wish|want) to|(?:wish|want) (?:not to|to not)|(?:would )?prefer (?:not to|to not)|(?:choose|elect) (?:not to|to not)|(?:would )?rather not|decline to) (?:answer|say|disclose|declare|identify|self identify|respond|state|specify|provide (?:this|that|my) (?:information|answer))(?: this(?: question)?)?$/;
export const isOptOut = (s, field = null) => { const p = plain(shown(s, field)); return OPT_OUTS.has(p) || WITHHOLD.test(p); };

// The model may interpret a saved decline, using only labels phrased as withholding a disclosure.
const DISCLOSURE = /\b(race|racial|ethnic(?:ity)?|hispanic|latin[oax]|gender|sex|sexual orientation|transgender|pronouns?|disabilit(?:y|ies)|disabled|veteran|military service)\b/i;
const DISCLOSURE_DECLINE = /^(?:opt out|(?:i )?(?:wish|prefer|choose|elect) not to (?:answer|respond|say|disclose|self identify)|(?:i )?decline to (?:answer|respond|disclose|self identify)(?: for protected veteran status)?)$/;
export function disclosureOptOutOptions(field, saved, options) {
  if (!field.required || !isOptOut(saved) || !DISCLOSURE.test(field.question || '')) return [];
  return options.filter((label) => isOptOut(label, field) || DISCLOSURE_DECLINE.test(plain(shown(label, field))));
}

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
  return isOptOut(o) && isOptOut(a);
}

// The one offered option the saved answer means (sameAnswer). null when none or several do.
export function savedOption(options, answer, field = null) {
  if (!answer) return null;
  const hits = options.filter((o) => sameAnswer(o, answer, field));
  return hits.length === 1 ? hits[0] : null;
}

// ---- Choosing an option: one rule, for the normal fill and for AI repairs alike ---------------------------------------
// A site takes any option without complaint, so a wrong choice is never caught later: it has to be right before the
// click. An option is chosen only when it says the answer:
//   1. the same words (case, punctuation and a site's display label aside), or
//   2. an approved equal form of the whole answer (sameAnswer: Yes/Y, US/United States of America, CA/California, one
//      complete opt-out phrase for another),
// and it is the only option that does. Exact words come first, so "Not declared" picks "Not declared" even where
// "Prefer not to say" is offered too; two options that only an equal form reaches are a tie, and nothing is chosen.
// A question can come with its own other answers, tried in order after the saved one:
//   alternates  explicit, for this question: the job sources that are all true for "How did you hear about us?", the
//               names of one degree ("B.S.", "Bachelor of Science")
//   listed      for those source lists only: an option that lists several answers ("Indeed/Glassdoor") says each one
// Protected questions (PROTECTED: identity, legal status, consent) take the saved answer itself and nothing else.
// What never chooses: words in common, an option that starts with or contains the answer, a bare Yes for an option that
// says more ("Yes" is not "Yes (requires sponsorship)"), or a broad hint. Hints and look-alikes only name what was seen,
// in the reason.
// Returns { ok: true, label, via: 'saved' | 'alternate' } or { ok: false, reason, near: [look-alike options] }.
const exactly = (option, answer, field) => plain(shown(option, field)) === plain(shown(answer, field));
const listsIt = (option, answer, field) => { const parts = String(option).split(/\s*(?:\/|,|;|&|\bor\b|\band\b)\s*/i).filter((x) => x.trim()); return parts.length > 1 && parts.some((part) => exactly(part, answer, field)); };
const within = (a, b) => !!a && !!b && ` ${a} `.includes(` ${b} `);
// fallback: the owner's own second choice, saved with the answer, for when no option says the saved answer
// ("Decline to self-identify", else "No"). Unlike alternates, it applies to protected questions too: the owner chose it.
export function resolveChoice(options, answer, field = null, { alternates = [], hints = [], listed = false, fallback = '' } = {}) {
  const offered = [...new Set((options || []).map((o) => String(o)).filter((o) => o.trim()))];
  const said = String(answer ?? '').trim();
  const no = (reason, near = []) => ({ ok: false, reason, near });
  if (!said) return no('there is no saved answer to choose');
  if (!offered.length) return no('the field offered no choices');
  const q = { ...(field || {}), options: offered };
  const guarded = isProtected(q);
  const second = String(fallback ?? '').trim();
  const forms = [...new Set([said, ...(guarded ? [] : (alternates || []).map((x) => String(x).trim())), second].filter(Boolean))];
  for (const form of forms) {
    for (const says of [exactly, sameAnswer, ...(listed && !guarded ? [listsIt] : [])]) {
      const hits = offered.filter((o) => says(o, form, q));
      if (hits.length === 1) return { ok: true, label: hits[0], via: form === said ? 'saved' : form === second ? 'fallback' : 'alternate' };
      if (hits.length > 1) return no(`${hits.length} choices say "${form.slice(0, 40)}" (${hits.slice(0, 3).map((h) => `"${h.slice(0, 40)}"`).join(', ')}), and only one can be yours`, hits.slice(0, 3));
    }
  }
  const a = plain(said);
  const near = offered.filter((o) => { const p = plain(o); return within(p, a) || within(a, p) || (hints || []).some((h) => within(p, plain(h))); }).slice(0, 3);
  return no(`no choice says your saved answer "${said.slice(0, 40)}"${near.length ? ` (the nearest, ${near.map((n) => `"${n.slice(0, 50)}"`).join(', ')}, ${near.length > 1 ? 'say' : 'says'} something else)` : ''}`, near);
}

// ---- Work authorization and sponsorship: choosing from saved facts ----------------------------------------------------
// Sites word these answers their own way and combine them ("Yes, and I will not need sponsorship"). When no option has
// the saved answer's words, the AI is asked what each option claims (server: /ai/choose). It is not told the saved
// answers and it does not choose. The check here does: an option is supported when every statement in it is a saved
// fact with the saved value, and it is selected only when exactly one option is.
export const STATUS_Q = /\b(sponsor|visa|work authori[sz]ation|authori[sz]ed to work|legally (authori[sz]ed|eligible|permitted)|eligible to work|right to work|work permit)/i;
// The facts and where they are saved (the answer bank's own entries). Only a plain Yes or No is a usable fact.
export const STATUS_FACTS = [
  { topic: 'work_authorized', bankId: 'work_auth', question: 'Is the applicant legally authorized to work in the United States? (Only the United States: any other country is another fact.)' },
  { topic: 'needs_sponsorship', bankId: 'sponsorship', question: 'Does the applicant need visa or employment sponsorship to work in the United States, now or in the future? (Only the United States.)' },
];

// ---- Which country a work-authorization answer is about -------------------------------------------------------------
// The saved answer is for the United States. A question about another country, or about "the country of this role"
// when the posting doesn't say which that is, is a fact that isn't saved: it is reported, never answered from the
// U.S. one.
const US_NAME = /\b(united states( of america)?|america)\b/i;
const US_SHORT = /\b(US|USA|U\.S\.A?\.?)(?![\p{L}\p{N}])/u; // capitals only: "us" is also a word
const OTHER_NAME = /\b(canada|canadian|united kingdom|great britain|england|scotland|ireland|europe|european union|india|australia|new zealand|germany|france|spain|italy|netherlands|belgium|poland|portugal|sweden|norway|denmark|finland|switzerland|austria|mexico|brazil|argentina|colombia|chile|japan|china|south korea|singapore|hong kong|philippines|vietnam|israel|united arab emirates|saudi arabia|south africa|nigeria|egypt|turkey|t\u00fcrkiye)\b/i;
const OTHER_SHORT = /\b(UK|U\.K\.|EU|EEA|UAE)(?![\p{L}\p{N}])/u;
// "work in Freedonia": a place named after "in" that isn't the United States, whether or not it is on the list above.
const WORK_IN = /\b(?:work|working|employment|employed|employable)\s+(?:legally\s+|lawfully\s+)?in\s+(?:the\s+)?([A-Z][\p{L}.]*(?:\s+(?:of\s+)?[A-Z][\p{L}.]*){0,3})/u;
const ROLE_COUNTRY = /\bcountry\b|\b(location|place) (of|for) (this|the) (job|role|position)\b|\bwhere (this|the) (job|role|position) is\b/i;
const isUs = (text) => US_NAME.test(text) || US_SHORT.test(text);
// { kind: 'other', name } | { kind: 'us' } | { kind: 'role' } (the role's country, unnamed) | { kind: '' } (none named)
export function countryNamed(text) {
  const t = String(text || '');
  const other = OTHER_NAME.exec(t) || OTHER_SHORT.exec(t);
  if (other) return { kind: 'other', name: other[0] };
  const place = WORK_IN.exec(t);
  if (place && !isUs(place[1])) return { kind: 'other', name: place[1] };
  if (isUs(t)) return { kind: 'us' };
  return { kind: ROLE_COUNTRY.test(t) ? 'role' : '' };
}
// The posting's country, only when it is plain: 'us' when it names the United States (or a "City, ST" U.S. place)
// and no other country; another country's name when it names only that one; '' when it names none or several.
const US_PLACE = new RegExp(`\\b[A-Z][\\p{L}.]+,\\s(?:${Object.keys(STATES).map((k) => k.toUpperCase()).join('|')})\\b`, 'u');
export function postingCountry(text) {
  const t = String(text || '');
  const other = OTHER_NAME.exec(t) || OTHER_SHORT.exec(t);
  const us = isUs(t) || US_PLACE.test(t);
  if (other) return us ? '' : other[0];
  return us ? 'us' : '';
}
const AUTH_Q = /\b(work authori[sz]ation|authori[sz]ed to work|legally (authori[sz]ed|eligible|permitted)|eligible to work|right to work|work permit|work eligibility|employment eligibility)/i;
// May the saved U.S. answers be used for this question? { ok: true } or { ok: false, fact: what would have to be saved }.
// Work authorization needs the country to be the United States: named in the question, or (when the question names
// none, or says "the country of this role") plain from the posting. Sponsorship stops only on a country it names.
// jobRegion: where the app's own job record puts the job ('us' from its location). It counts only when the posting
// doesn't name another country.
export function statusScope(question, options = [], jobText = '', jobRegion = '') {
  const q = String(question || '');
  if (!STATUS_Q.test(q) && !AUTH_Q.test(q)) return { ok: true };
  const asksAuth = AUTH_Q.test(q);
  const what = asksAuth ? 'Are you authorized to work in' : 'Do you need sponsorship to work in';
  // A country the question itself names decides. When only the options name countries, a list that also offers the
  // United States is a "which country" list (Starr, Nov 18: "...permanently in the United States", "...in the Canada"):
  // the U.S. answers may be used, and each option is still checked against them (vetChoiceClaims), so one about another
  // country is never chosen from them. A list that names other countries and not the United States still stops.
  const inQuestion = countryNamed(q);
  if (inQuestion.kind === 'other') return { ok: false, fact: `${what} ${inQuestion.name}? (Your saved answer is for the United States.)` };
  const offersUs = (options || []).some((o) => countryNamed(o).kind === 'us');
  const named = inQuestion.kind === 'us' ? inQuestion : countryNamed(`${q} ${(options || []).filter((o) => !offersUs || countryNamed(o).kind !== 'other').join(' ')}`);
  if (named.kind === 'other') return { ok: false, fact: `${what} ${named.name}? (Your saved answer is for the United States.)` };
  if (named.kind === 'us' || !asksAuth) return { ok: true };
  const posted = postingCountry(jobText);
  if (posted === 'us') return { ok: true };
  if (!posted && jobRegion === 'us') return { ok: true };
  if (posted) return { ok: false, fact: `${what} ${posted}? (The posting is for ${posted}; your saved answer is for the United States.)` };
  return { ok: false, fact: `${what} the country of this job? The question doesn't name it and the posting doesn't make it plain.` };
}

// A work-authorization or sponsorship question.
export const isWorkStatus = (question) => STATUS_Q.test(String(question || '')) || AUTH_Q.test(String(question || ''));

// stated: the facts the server read from your Standard answers (server/ai.py stated_status). The bank's come first.
export function statusFacts(bank, stated = {}) {
  const facts = {};
  for (const f of STATUS_FACTS) {
    const v = canon(bank?.[f.bankId]?.answer);
    if (v === 'yes' || v === 'no') facts[f.topic] = v;
    else if (['yes', 'no'].includes(stated?.[f.topic])) facts[f.topic] = stated[f.topic];
  }
  if (facts.work_authorized === 'yes' && permanentEvidence(bank)) facts.permanent_us = 'yes';
  return facts;
}
// Saved evidence that the person may work in the United States permanently, without a visa: an answer that says so
// ("U.S. citizen", "Permanent resident (green card)", "authorized to work in the US without restriction"), or a Yes to
// a saved question that asks it ("Are you a U.S. citizen?"). Not a question about another country, and not a
// negated statement ("not a permanent resident").
const PERMANENT_US = /\b(?:(?:u\.?s\.?a?\.?|united states|american) citizen(?:ship)?|citizen of the (?:u\.?s\.?a?|united states)|(?:lawful )?permanent resident|green ?card(?: holder)?|unrestricted|without (?:any )?(?:restriction|limitation|sponsorship))\b/i;
const NEGATED_STATUS = /\b(not|no|never|isn'?t|aren'?t|don'?t|do not|without a)\b[^.;]{0,30}\b(citizen|permanent|green|resident)/i;
const ASKS_PERMANENT = /\b(citizen(ship)?|permanent resident|green ?card|lawful permanent)\b/i;
function permanentEvidence(bank) {
  for (const entry of Object.values(bank || {})) {
    // The AI's own saved answer (auto, not yet approved) is not evidence of anything.
    if (entry?.auto === true) continue;
    const q = String(entry?.q || entry?.question || '');
    const a = String(entry?.answer ?? '').trim();
    if (!a || countryNamed(`${q} ${a}`).kind === 'other') continue;
    if (PERMANENT_US.test(a) && !NEGATED_STATUS.test(a)) return true;
    // A Yes to the question: "Yes", or a Yes that only goes on to say it ("Yes, I am", "Yes - green card holder"); never
    // one that also says no or not.
    if (ASKS_PERMANENT.test(q) && (canon(a) === 'yes' || (/^yes\b/i.test(a) && !/\b(no|not|never|n't)\b/i.test(a.replace(/^yes\b/i, ''))))) return true;
  }
  return false;
}
// Which protected topic a piece of text is about, by its own words. Used to catch a claim filed under another topic,
// or called an acknowledgement.
const MENTIONS = [
  ['needs_sponsorship', /\b(sponsor\w*|visa\w*|h-?1b|immigration)\b/i],
  ['work_authorized', /\b(authori[sz]\w*|eligible to work|right to work|work permit|permitted to work)\b/i],
  ['other', /\b(citizen\w*|permanent resident\w*|green ?card|national of|asylee|refugee)\b/i],
];
const mentions = (text) => MENTIONS.filter(([, re]) => re.test(text)).map(([topic]) => topic);
const PERMANENCE = /\b(permanent(ly)?|indefinite(ly)?|without (any )?(restriction|limitation|time limit)|unrestricted|no expiration)\b/i;

// reply    what the AI returned: { options: [{ label, claims: [{ quote, kind: fact|acknowledgement, topic, value, fact }] }] }
// options  the labels the page offers now
// facts    statusFacts(bank): { work_authorized: 'yes', needs_sponsorship: 'no' } (a fact not saved is absent)
// Returns { ok: true, label } or { ok: false, reason, missing: [facts the person would have to give] }.
// question the question asked: a supported option must answer it, with at least one verified claim on its topic.
export function vetChoiceClaims(reply, options, facts, question = '') {
  const asked = mentions(question).filter((t) => STATUS_FACTS.some((f) => f.topic === t));
  const no = (reason, missing = []) => ({ ok: false, reason, missing });
  const listed = reply && Array.isArray(reply.options) ? reply.options : null;
  if (!listed) return no('the AI gave no reading of the options');
  const supported = [], missing = [];
  let contradicted = 0, unanswering = 0;
  for (const option of options) {
    const mine = listed.filter((o) => o && o.label === option);
    if (mine.length !== 1 || !Array.isArray(mine[0].claims) || !mine[0].claims.length) return no(`the AI did not account for the option "${option.slice(0, 50)}"`);
    // The quotes must be the option's own text, in order, each word once, with nothing but punctuation between them.
    let at = 0;
    for (const c of mine[0].claims) {
      const quote = typeof c?.quote === 'string' ? c.quote : '';
      const i = quote.trim() ? option.indexOf(quote, at) : -1;
      if (i < 0 || /[\p{L}\p{N}]/u.test(option.slice(at, i))) return no(`the AI's reading of "${option.slice(0, 50)}" leaves part of it out`);
      at = i + quote.length;
    }
    if (/[\p{L}\p{N}]/u.test(option.slice(at))) return no(`the AI's reading of "${option.slice(0, 50)}" leaves part of it out`);
    let state = 'supported';
    let answers = false;
    for (const c of mine[0].claims) {
      const about = mentions(c.quote);
      if (c.kind === 'acknowledgement') {
        // Saying you understand something is not a fact about you, unless it is about your status after all.
        if (about.length) return no(`"${option.slice(0, 50)}" makes a claim about your status that the AI read as a mere acknowledgement`);
        continue;
      }
      if (c.kind !== 'fact') return no(`the AI's reading of "${option.slice(0, 50)}" is not one the filler knows`);
      // A statement that mentions another protected topic than the one it was filed under hides a second claim.
      if (about.some((t) => t !== c.topic)) return no(`"${option.slice(0, 50)}" joins two claims the AI read as one`);
      if (!STATUS_FACTS.some((f) => f.topic === c.topic)) { if (state !== 'contradicted') state = 'missing'; missing.push(String(c.fact || c.quote).slice(0, 120)); continue; }
      if (c.value !== 'yes' && c.value !== 'no') return no(`the AI's reading of "${option.slice(0, 50)}" has no yes or no`);
      if (!facts[c.topic]) { if (state !== 'contradicted') state = 'missing'; missing.push(STATUS_FACTS.find((f) => f.topic === c.topic).question); continue; }
      // "Permanently", "permanent resident", "without restriction": how long or how freely the person may work goes beyond
      // "authorized in the U.S." and "needs sponsorship".
      // Supported only by saved evidence (permanentEvidence); without it, a fact that isn't saved.
      if (c.topic === 'work_authorized' && PERMANENCE.test(c.quote) && facts.permanent_us !== 'yes') { if (state !== 'contradicted') state = 'missing'; missing.push('Are you authorized to work in the United States permanently (U.S. citizen or permanent resident)?'); continue; }
      // A claim about another country than the saved fact's (the United States) is a fact that isn't saved.
      const where = countryNamed(c.quote);
      if (where.kind === 'other') { if (state !== 'contradicted') state = 'missing'; missing.push(`${c.topic === 'work_authorized' ? 'Are you authorized to work in' : 'Do you need sponsorship to work in'} ${where.name}?`); continue; }
      if (facts[c.topic] !== c.value) state = 'contradicted';
      else if (!asked.length || asked.includes(c.topic)) answers = true;
    }
    // An option of acknowledgements only, or of true statements about something else, doesn't answer the question.
    if (state === 'supported' && !answers) { state = 'unanswering'; unanswering++; }
    if (state === 'supported') supported.push(option);
    if (state === 'contradicted') contradicted++;
  }
  if (supported.length === 1) return { ok: true, label: supported[0] };
  if (supported.length > 1) return no(`${supported.length} options fit your saved answers (${supported.slice(0, 3).map((x) => `"${x.slice(0, 40)}"`).join(', ')})`);
  const need = [...new Set(missing)];
  if (contradicted < options.length && need.length) return no(`an option needs a fact you have not saved: ${need.slice(0, 3).join('; ')}`, need);
  if (unanswering && contradicted + unanswering === options.length) return no('no option that fits your saved answers actually answers the question');
  return no('every option says something your saved answers do not');
}

// Numbers as written, thousands separators joined, with a sign only when it is one ("-5", not the dash in "100-120").
const tokens = (s) => {
  const t = String(s).replace(/(\d),(?=\d{3}\b)/g, '$1');
  return [...t.matchAll(/([+-])?(\d+(?:\.\d+)?)/g)].map((m) => `${m[1] && (m.index === 0 || /[\s(:=]/.test(t[m.index - 1])) ? m[1] : ''}${m[2]}`);
};
const PHONE_Q = /\b(phone|mobile|cell|telephone|tel)\b/i;
// The signs written in an answer, in order: a + or - that starts a number, right against it or its currency symbol
// ("-$100", "$-100", "-5"). Never a dash between two numbers ("100-120", "101,000 - 120,000"): the text before it ends
// in a number. A phone number's +1 is a country code: the phone rule handles it.
// Spaces between the sign, the currency symbol and the digits don't matter ("$ - 100" is minus 100).
const SIGNS = /([+-])\s*(?=(?:(?:\$|us\$|€|£|c\$)\s*)?\d)|(?:\$|us\$|€|£|c\$)\s*([+-])\s*(?=\d)/gi;
// Other ways to write a minus (the Unicode minus, the small and full-width hyphen-minus) are a minus. En and em dashes
// stay dashes: they separate ranges.
const minus = (s) => String(s).replace(/[\u2212\uFE63\uFF0D]/g, '-');
const signs = (s) => { const t = String(s); return [...t.matchAll(SIGNS)].filter((m) => !/[\d.,]\s*k?\s*$/i.test(t.slice(0, m.index))).map((m) => m[1] || m[2]).join(''); };

// Pay: the only fields where a saved range can become one number. The whole answer must be an amount or a range of
// amounts, with at most a currency and a pay period; "Around 100-120k depending on benefits" is not one.
// A compensation phrase, not just a word that can mean pay ("base" is also a military base, "pay" also "pay a fee").
const PAY_Q = /\b(salary|salaries|compensation|wages?|base (salary|pay)|pay (rate|range|expectations?|requirements?)|rate of pay|hourly rate|(desired|expected|target|current|annual|hourly|starting) pay|earnings|ote|on target earnings)\b/i;
const CUR = String.raw`(\$|us\$|usd|€|eur|£|gbp|cad|c\$)`;
const NUM = String.raw`(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s*(k)?`;
const PERIOD = String.raw`(per\s+(?:year|annum|hour|month|week|day)|an?\s+(?:year|hour|month|week|day)|\/\s*(?:yr|year|hr|hour|mo|month|wk|week|day)|annually|yearly|hourly|monthly|weekly|daily)`;
const AMOUNT = new RegExp(String.raw`^\s*${CUR}?\s*${NUM}\s*${CUR}?\s*${PERIOD}?\s*$`, 'i');
const SPAN = new RegExp(String.raw`^\s*${CUR}?\s*${NUM}\s*${CUR}?\s*(?:-|–|—|to)\s*${CUR}?\s*${NUM}\s*${CUR}?\s*${PERIOD}?\s*$`, 'i');
const money = (cur) => ({ '$': 'usd', 'us$': 'usd', usd: 'usd', '€': 'eur', eur: 'eur', '£': 'gbp', gbp: 'gbp', cad: 'cad', 'c$': 'cad' }[String(cur || '').toLowerCase()] || '');
const period = (p) => { const x = String(p || '').toLowerCase(); return /y(ea)?r|annum|annually/.test(x) ? 'year' : /h(ou)?r/.test(x) ? 'hour' : /mo(nth)?/.test(x) ? 'month' : /w(ee)?k/.test(x) ? 'week' : /da(y|ily)/.test(x) ? 'day' : ''; };
const amount = (whole, frac, k) => Number(`${whole.replace(/,/g, '')}${frac ? `.${frac}` : ''}`) * (k ? 1000 : 1);
// { lo, hi, cur, per } for a range of amounts, { lo, hi: lo, … } for one amount; null for anything else.
function pay(s) {
  let m = SPAN.exec(s);
  if (m) {
    const curs = [m[1], m[5], m[6], m[10]].map(money).filter(Boolean);
    if (new Set(curs).size > 1) return null;
    const a = amount(m[2], m[3], m[4]), b = amount(m[7], m[8], m[9]);
    return { lo: Math.min(a, b), hi: Math.max(a, b), cur: curs[0] || '', per: period(m[11]), range: true };
  }
  m = AMOUNT.exec(s);
  if (!m) return null;
  const curs = [m[1], m[5]].map(money).filter(Boolean);
  if (curs.length > 1 && curs[0] !== curs[1]) return null;
  const n = amount(m[2], m[3], m[4]);
  return { lo: n, hi: n, cur: curs[0] || '', per: period(m[6]), range: false };
}

// Recognize only LinkedIn's two profile hosts. URL parsing checks the actual host and path instead of
// dropping punctuation, which could make another host or profile look equivalent.
function linkedInProfile(value) {
  const raw = String(value).trim();
  if (!/^https?:\/\//i.test(raw) || /[\\\s]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (!['linkedin.com', 'www.linkedin.com'].includes(url.hostname) || url.username || url.password || url.port
      || !/^\/in\/[a-z0-9_-]+\/?$/i.test(url.pathname)) return null;
    return url;
  } catch {
    return null;
  }
}

export function canonicalProfile(value, field) {
  if (!/\blinkedin\b/i.test(field.question || '')) return '';
  const url = linkedInProfile(value);
  if (!url) return '';
  url.protocol = 'https:';
  url.hostname = 'www.linkedin.com';
  return url.href;
}

// Does a new value say the same as the saved answer?
//  - A pay field whose saved answer is wholly an amount or a range: one amount inside the range, or the same range,
//    in the same pay period (none added, none dropped, none changed) and no other currency (a digits-only box may drop
//    the symbol). No sign: pay is never negative.
//  - A phone field with one saved number: the same digits, with or without the US 1.
//  - Anything else: only formatting (case, spaces, punctuation), with every number kept as the same signed number;
//    two numbers never join into one ("12 34" is not "1234"), and a ZIP's "12345-6789" is not a range.
// A date as [month, day, year] (or [month, year], or [year]). Year-first ISO dates (2026-11-30, 2026-11) are turned
// around; slashed and dashed dates are month first (11/30/2026), as U.S. Workday forms write them. null: not a date.
export function calendarParts(value) {
  const s = String(value ?? '').trim();
  let m;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s))) return [+m[2], +m[3], +m[1]];
  if ((m = /^(\d{4})[-/.](\d{1,2})$/.exec(s))) return [+m[2], +m[1]];
  if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s))) return [+m[1], +m[2], +m[3]];
  if ((m = /^(\d{1,2})[-/.](\d{4})$/.exec(s))) return [+m[1], +m[2]];
  if (/^\d{4}$/.test(s)) return [+s];
  return null;
}
const sameDate = (a, b) => { const x = calendarParts(a), y = calendarParts(b); return !!x && !!y && x.length === y.length && x.every((n, i) => n === y[i]); };

export function preserves(original, value, field = null) {
  if (!original || !value) return false;
  // The same day written another way ("2026-11-30" and "11/30/2026") is the same answer.
  if (sameDate(original, value)) return true;
  const savedProfile = linkedInProfile(original);
  if (savedProfile) {
    const proposed = linkedInProfile(value);
    return !!proposed && savedProfile.pathname.replace(/\/$/, '') === proposed.pathname.replace(/\/$/, '')
      && savedProfile.search === proposed.search && savedProfile.hash === proposed.hash
      && (savedProfile.protocol === proposed.protocol || proposed.protocol === 'https:');
  }
  original = minus(original); value = minus(value);
  const phoneField = field && (field.type === 'tel' || PHONE_Q.test(field.question || ''));
  if (!phoneField && signs(original) !== signs(value)) return false;
  const saved = field && PAY_Q.test(field.question || '') ? pay(original) : null;
  if (saved) {
    const now = pay(value);
    if (!now || /^\s*[+-]/.test(value)) return false;
    if (now.per !== saved.per) return false;
    if (now.cur && saved.cur && now.cur !== saved.cur) return false;
    if (now.cur && !saved.cur) return false;
    if (now.range) return now.lo === saved.lo && now.hi === saved.hi;
    return now.lo >= saved.lo && now.lo <= saved.hi;
  }
  if (phoneField && /^[\d\s()+.\-]+$/.test(original) && /^[\d\s()+.\-]+$/.test(value)) {
    const od = original.replace(/\D/g, ''), vd = value.replace(/\D/g, '');
    if (od.length >= 7 && (od === vd || od === `1${vd}` || vd === `1${od}`)) return true;
  }
  if (tokens(original).join('|') !== tokens(value).join('|')) return false;
  const words = (s) => String(s).replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/[+-]?\d+(?:\.\d+)?/g, ' # ').toLowerCase().replace(/[^\p{L}#]+/gu, '');
  return words(original) === words(value);
}

// The verdict on one proposed action, before anything is touched.
//   action  what the AI returned: { action: fill|select|check (set = the field's own action), target, value, reason }
//   field   the field as the page shows it now (re-read just before this check), with its current options
//   target  the field id the AI was asked about
//   original the saved answer (or the answer the AI already gave through its own checks) to adapt
//   guard   for a protected question: { label } the one choice the saved answer allows, or { reason } why there is none
//   choice  what the normal fill was given for this question (resolveChoice: alternates, hints, listed)
// Returns { ok: true, action, value } or { ok: false, reason }.
export function vetRepair(action, field, { target, original = '', guard = null, choice = {}, related = [] } = {}) {
  const no = (reason) => ({ ok: false, reason });
  if (!action || typeof action !== 'object') return no('no action came back');
  // Reasons never quote what the AI sent (it can be anything): only the page's own options and the saved answer.
  if (action.action === 'stop') return no('the AI found no truthful fix');
  if (!field) return no('the field is no longer on the page');
  const want = ACTION_FOR[field.kind];
  if (!want) return no(`a ${field.kind} field is never repaired`);
  const act = action.action === 'set' ? want : action.action;
  if (!['fill', 'select', 'check'].includes(act)) return no('the proposed action is not fill, select or check');
  // Every application repair names its field (the account creator's old targetless "set" never comes through here).
  if (action.target === undefined || action.target === null || action.target === '') return no('the action names no field');
  if (String(action.target) !== String(target)) return no('the action names a different field');
  if (act !== want) return no(`${act} doesn't fit a ${field.kind} field`);
  const value = typeof action.value === 'string' ? action.value.trim() : '';
  if (!value || value.length > 2000) return no('no usable value');
  // Outside protected questions the AI adapts an answer that already exists (saved, or given by the AI through its own
  // checks when the page was filled); it never starts one here.
  if (!guard && !original) return no('no saved answer to adapt');
  // A legal-status question with no saved answer of its own: the AI may reason from the related saved facts the filler
  // sent (source "ai-reasoned"). Never from nothing, and never an ID, money, age or consent question.
  const reasoned = !!guard && !guard.label && !original && related.length > 0 && action.source === 'ai-reasoned' && isWorkStatus(field.question) && !NEVER_REASONED.test(field.question || '');

  if (act === 'select' || field.kind === 'checkgroup') {
    const many = field.kind === 'multiselect' || field.kind === 'checkgroup';
    const picks = many ? value.split(/\s*;\s*/).filter(Boolean) : [value];
    const offered = field.options || [];
    // Which offered option the AI means: its label as written (or the same words).
    const labels = picks.map((p) => offered.find((o) => o === p) || offered.find((o) => plain(o) === plain(p)));
    const missing = picks.find((p, i) => !labels[i]);
    if (missing) return no(picks.length > 1 ? 'a proposed option is not offered on the page now' : 'the proposed option is not offered on the page now');
    if (guard) {
      // An identity question with a saved answer also takes the one offered option the server marked as meaning the same.
      if (!guard.label && action.match === 'closest' && original && labels.length === 1 && classifyQuestion(field) === 'identity') return { ok: true, action: act, value: labels[0] };
      if (reasoned && labels.length === 1) return { ok: true, action: act, value: labels[0] };
      if (!guard.label) return no(guard.reason || 'no saved answer for this question');
      if (labels.length !== 1 || labels[0] !== guard.label) return no(`only your saved answer ("${guard.label.slice(0, 60)}") can be chosen here`);
      return { ok: true, action: act, value: labels.join('; ') };
    }
    // An option being on the page only says it can be chosen. It must also be the one the normal fill would choose for
    // the saved answer (resolveChoice): the AI can find the way to pick it, never another answer.
    if (!many) {
      const mine = resolveChoice(offered, original, field, choice);
      if (!mine.ok || mine.label !== labels[0]) return no(`"${labels[0].slice(0, 60)}" isn't your saved answer ("${String(original).slice(0, 40)}")`);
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
    if (reasoned) return { ok: true, action: act, value: yes ? 'Yes' : 'No' };
    const allowed = guard ? guard.label : (RYES.test(String(original).trim()) ? 'Yes' : RNO.test(String(original).trim()) ? 'No' : null);
    if (!allowed) return no(guard ? (guard.reason || 'no saved answer for this box') : 'no saved yes or no for this box');
    if ((allowed === 'Yes') !== yes) return no(`your saved answer is ${allowed}`);
    return { ok: true, action: act, value: yes ? 'Yes' : 'No' };
  }
  // fill
  if (guard) {
    if (reasoned) return { ok: true, action: act, value };
    if (!guard.label) return no(guard.reason || 'no saved answer for this question');
    if (!preserves(guard.label, value, field)) return no('only your saved answer can go here');
    return { ok: true, action: act, value };
  }
  if (!preserves(original, value, field)) return no(`it changes your saved answer ("${String(original).slice(0, 40)}")`);
  return { ok: true, action: act, value };
}
