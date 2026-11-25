// Choosing an option in the normal fill (no AI repair): the same rule as for AI repairs. An option is chosen only when
// it says the saved answer: the same words, an approved equal form, or an explicit alternate for that question. Workday
// accepts a wrong choice without any error, so nothing after the fill would catch one.
// The rules only, with made-up data: the cases that filled Workday-shaped pages were deleted (Workday is tested live).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { M, bankAnswer, degreeNames } from '../src/answers.js';
import { isOptOut, isProtected, resolveChoice, statusFacts, statusScope, vetChoiceClaims, vetRepair } from '../src/recovery.js';

function bank(extra = {}, seeded = {}) {
  const b = M.seedBank().entries;
  for (const [id, answer] of Object.entries(seeded)) b[id].answer = answer;
  for (const [q, answer] of Object.entries(extra)) b[`t_${q}`] = { id: `t_${q}`, q, aliases: [M.normalize(q)], notAliases: [], answer, hints: [], verify: false, options: [], uses: 1 };
  return b;
}
const AUTH_Q = 'Are you legally authorized to work in the United States?';

// ---- The rule itself (resolveChoice), with the mappings that must keep working.
const pick = (options, answer, question = '', choice = {}) => { const c = resolveChoice(options, answer, { question }, choice); return c.ok ? c.label : null; };

test('the rule: the same words or an approved equal form, and only one such option', () => {
  assert.equal(pick(['Yes (requires sponsorship)', 'No'], 'Yes (does not require sponsorship)', AUTH_Q), null);
  assert.equal(pick(['Yes (requires sponsorship)', 'Yes (does not require sponsorship)', 'No'], 'Yes (does not require sponsorship)', AUTH_Q), 'Yes (does not require sponsorship)');
  assert.equal(pick(['Yes (requires sponsorship)', 'Yes (does not require sponsorship)', 'No'], 'Yes', AUTH_Q), null, 'a bare Yes does not say which');
  assert.equal(pick(['Remote after relocation', 'Hybrid'], 'Remote', 'Work arrangement'), null);
  assert.equal(pick(['Remote after relocation', 'Remote'], 'remote', 'Work arrangement'), 'Remote');
  assert.equal(pick(['YES', 'NO'], 'No', 'Do you require sponsorship?'), 'NO');
  assert.equal(pick(['Yes, I am willing to travel as needed', 'No, I am not willing to travel'], 'Yes', 'Are you willing to travel?'), null, 'the option says more than Yes');
  assert.equal(pick(['7+ years building enterprise applications', '4-6 years'], '7+', 'Years of .NET'), null);
  // Exact words win over an equal form; two options only an equal form reaches are a tie.
  assert.equal(pick(['Prefer not to say', 'Not declared', 'Male'], 'Not declared', 'Gender'), 'Not declared');
  assert.equal(pick(['Prefer not to say', 'Not declared', 'Male'], 'Decline to self-identify', 'Gender'), null);
  assert.match(resolveChoice(['Prefer not to say', 'Not declared'], 'Decline to self-identify', { question: 'Gender' }).reason, /2 choices say/);
  assert.equal(pick(['Male', 'Female', 'I do not wish to answer'], 'Decline To Self Identify', 'Gender'), 'I do not wish to answer');
  assert.equal(resolveChoice([], 'Yes').ok, false);
  assert.equal(resolveChoice(['Yes', 'No'], '').ok, false);
});

test('broad hints only name what was seen: they never choose', () => {
  const hints = ['decline', 'prefer not', 'not wish', 'opt out'];
  const c = resolveChoice(['Male', 'Female', 'Opt Out'], 'Decline To Self Identify', { question: 'Gender' }, { hints });
  assert.equal(c.ok, false);
  assert.deepEqual(c.near, ['Opt Out']);
  assert.match(c.reason, /the nearest, "Opt Out", says something else/);
  // With the hint or without it, the verdict is the same.
  assert.equal(pick(['I decline to self-identify for protected veteran status', 'I am not a protected veteran'], "I don't wish to answer", 'Veteran status', { hints }), null);
  assert.equal(pick(['Male', 'Female', 'Prefer not to say'], 'Decline To Self Identify', 'Gender', { hints: [] }), 'Prefer not to say');
});

test('countries and states: the supported aliases, as whole answers', () => {
  assert.equal(pick(['Alabama', 'California', 'Colorado'], 'CA', 'State'), 'California');
  assert.equal(pick(['AL', 'CA', 'CO'], 'California', 'State'), 'CA');
  assert.equal(pick(['Canada', 'United States of America', 'United States Minor Outlying Islands'], 'United States', 'Country'), 'United States of America');
  assert.equal(pick(['Canada', 'United States of America'], 'USA', 'Country'), 'United States of America');
  assert.equal(pick(['American Samoa (+1)', 'United States of America (+1)', 'U.S. Virgin Islands (+1)'], 'United States', 'Country Phone Code'), 'United States of America (+1)');
  assert.equal(pick(['United States+1', 'Canada+1'], 'United States of America (+1)', 'Phone number country'), 'United States+1');
  assert.equal(pick(['New California Republic', 'Texas'], 'CA', 'State'), null, 'containing the name is not the state');
  assert.equal(pick(['Remote (US)', 'Remote (Canada)'], 'Remote', 'Work location'), null, 'a country in an answer is part of it');
});

test('"How did you hear about us?": the saved source, then the listed job sources in order', () => {
  const b = bank({}, { how_heard: 'Indeed' });
  const a = bankAnswer({ question: 'How did you hear about us?', kind: 'select', options: [] }, b);
  const heard = (options) => pick(options, a.answer, 'How did you hear about us?', a);
  assert.equal(heard(['LinkedIn', 'Indeed', 'Other']), 'Indeed');
  assert.equal(heard(['Employee Referral', 'Career Site', 'Other']), 'Career Site');
  assert.equal(heard(['Employee Referral', 'Company Website', 'LinkedIn']), 'LinkedIn', 'the order of the sources decides, not the order of the list');
  assert.equal(heard(['Employee Referral', 'Indeed/Glassdoor', 'Other']), 'Indeed/Glassdoor', 'an option listing sources says each of them');
  assert.equal(heard(['Employee Referral', 'Indeed Hiring Event', 'Agency']), null, 'an option that only contains a source is another answer');
  // That reading of a list is for sources only.
  assert.equal(pick(['Remote/Hybrid', 'On-site'], 'Remote', 'Work arrangement'), null);
});

test('degrees: an abbreviation is its full name; a level alone never picks a degree type', () => {
  const degree = (options, saved) => pick(options, saved, 'Degree', { alternates: degreeNames(saved) });
  const typed = ['High School Diploma', 'Bachelor of Arts (B.A)', 'Bachelor of Science (B.S)', 'Master of Science (M.S)'];
  assert.equal(degree(typed, 'B.S.'), 'Bachelor of Science (B.S)');
  assert.equal(degree(typed, 'BS'), 'Bachelor of Science (B.S)');
  assert.equal(degree(typed, 'Bachelor of Science'), 'Bachelor of Science (B.S)');
  assert.equal(degree(['BA', 'BS', 'MS'], 'B.S.'), 'BS');
  assert.equal(degree(['BA', 'BS', 'MS'], 'Bachelor of Science'), 'BS');
  assert.equal(degree(['Bachelor of Science', 'Bachelor of Arts'], 'B.S.'), 'Bachelor of Science');
  assert.equal(degree(typed, 'M.S.'), 'Master of Science (M.S)');
  // "Bachelor's" does not say which bachelor's degree.
  assert.equal(degree(typed, "Bachelor's"), null);
  assert.equal(degree(['BA', 'BS', 'MS'], "Bachelor's"), null);
  assert.equal(degree(typed, "Master's"), null);
  // A list of levels takes the level, from either.
  const levels = ['High School', "Bachelor's Degree", "Master's Degree"];
  assert.equal(degree(levels, "Bachelor's"), "Bachelor's Degree");
  assert.equal(degree(['Associates', 'Bachelors', 'Masters'], "Bachelor's"), 'Bachelors');
  assert.equal(degree(levels, 'B.S.'), "Bachelor's Degree");
  assert.equal(degree([...levels, 'Bachelor of Science'], 'B.S.'), 'Bachelor of Science', 'its own name first, the level only when that is all there is');
  assert.deepEqual(degreeNames('Diploma in Welding'), []);
});

test('an AI repair is checked by the same rule, with the same other answers the fill had', () => {
  const vet = (value, field, opts) => vetRepair({ action: 'select', target: field.id, value }, field, { target: field.id, ...opts });
  const degree = { id: '1', kind: 'listbox', question: 'Degree', options: ['Bachelor of Arts (B.A)', 'Bachelor of Science (B.S)'] };
  assert.equal(vet('Bachelor of Science (B.S)', degree, { original: 'B.S.', choice: { alternates: degreeNames('B.S.') } }).ok, true);
  assert.match(vet('Bachelor of Science (B.S)', degree, { original: "Bachelor's", choice: { alternates: degreeNames("Bachelor's") } }).reason, /isn't your saved answer/);
  assert.match(vet('Bachelor of Arts (B.A)', degree, { original: 'B.S.', choice: { alternates: degreeNames('B.S.') } }).reason, /isn't your saved answer/);
  const heard = { id: '2', kind: 'select', question: 'How did you hear about us?', options: ['Employee Referral', 'Career Site', 'Other'] };
  const a = bankAnswer(heard, bank({}, { how_heard: 'Indeed' }));
  assert.equal(vet('Career Site', heard, { original: a.answer, choice: a }).ok, true);
  assert.match(vet('Other', heard, { original: a.answer, choice: a }).reason, /isn't your saved answer/, 'the first listed source that is offered, not any of them');
  assert.match(vet('Employee Referral', heard, { original: a.answer, choice: a }).reason, /isn't your saved answer/);
  // A protected question never takes another way of answering, whatever comes with it.
  const auth = { id: '3', kind: 'select', question: AUTH_Q, options: ['Yes (requires sponsorship)', 'No'] };
  assert.equal(vet('Yes (requires sponsorship)', auth, { original: 'Yes (does not require sponsorship)', choice: { alternates: ['Yes (requires sponsorship)'] } }).ok, false);
  assert.equal(resolveChoice(auth.options, 'Yes (does not require sponsorship)', auth, { alternates: ['Yes (requires sponsorship)'] }).ok, false);
});

// NCR Atleos, Nov 18: a source list with a "Military/Veteran" recruiting event was taken for a protected question, so
// the source alternates were dropped and the run stopped with no_match although "Other" was offered (fixed in dd8e8e1).
const NCR_SOURCES = ['Campus Event University Recruiting', 'Current Contractor at the company', 'Job Posting on BetterTeam', 'Job Posting on Indeed',
  'Job Posting on OCC Mexico', 'LinkedIn Job Posting', 'My Computer Career', 'Company Careers Site', 'Company Recruiter contacted me on Indeed',
  'Company Recruiter contacted me on LinkedIn', 'nPower Canada', 'Other', 'Previously worked at the company', 'Recruiting Event: DeVry University',
  'Recruiting Event: Military/Veteran', 'Referred by employee of the company'];

test('a source question is not protected because one option names a veteran recruiting event', () => {
  assert.equal(isProtected({ question: 'How Did You Hear About Us?', options: NCR_SOURCES }), false);
  assert.equal(isProtected({ question: 'Referral source', options: ['Recruiting Event: Military/Veteran', 'Other'] }), false);
});

test('an NCR-style source list resolves to "Other" through the source alternates', () => {
  const field = { question: 'How Did You Hear About Us?', kind: 'listbox', required: true, options: NCR_SOURCES };
  const a = bankAnswer(field, bank({}, { how_heard: 'Other Job Board' }));
  assert.equal(a.listed, true);
  assert.ok(a.alternates.includes('Other'));
  // The saved answer alone is not offered: without the alternates nothing is chosen.
  assert.equal(resolveChoice(NCR_SOURCES, a.answer, field).ok, false);
  const c = resolveChoice(NCR_SOURCES, a.answer, field, { alternates: a.alternates, listed: a.listed });
  assert.deepEqual({ ok: c.ok, label: c.label, via: c.via }, { ok: true, label: 'Other', via: 'alternate' });
});

test('a real veteran-status question stays protected and never takes alternates', () => {
  const vet = { question: 'Veteran Status', kind: 'listbox', options: ['I am a protected veteran', 'I am not a protected veteran', 'Other', 'I decline to self-identify'] };
  assert.equal(isProtected(vet), true);
  assert.equal(isProtected({ question: 'Are you a protected veteran?', options: ['Yes', 'No'] }), true);
  // The source list's alternates ("Other" among them) never reach a protected question.
  const c = resolveChoice(vet.options, 'I identify as one or more of the classifications of protected veteran', vet, { alternates: ['Other', 'Indeed'], listed: true });
  assert.equal(c.ok, false);
  assert.equal(resolveChoice(vet.options, 'I am not a protected veteran', vet, { alternates: ['Other'] }).label, 'I am not a protected veteran');
});

// ---- Degree and Field of Study, from experience.json, on the mock Workday (its own server on a free local port).
// ---- Follow-up to the review of bebc924.

test('symbols that change the answer are part of it: "C++" is not "C#", "7+" is not "7"', () => {
  assert.equal(pick(['C#', 'C', 'Java'], 'C++', 'Main language'), null);
  assert.equal(pick(['C#', 'C++', 'C'], 'C++', 'Main language'), 'C++');
  assert.equal(pick(['C#', 'C++', 'C'], 'c', 'Main language'), 'C');
  assert.equal(pick(['7', '8'], '7+', 'Years of experience'), null);
  assert.equal(pick(['5', '7+', '7'], '7+', 'Years of experience'), '7+');
  assert.equal(pick(['7 +', '5'], '7+', 'Years of experience'), '7 +', 'a space before the sign is formatting');
  assert.equal(pick(['5', '10'], '<5', 'Team size'), null);
  assert.equal(pick(['50', '75'], '50%', 'Travel'), null);
  assert.equal(pick(['5', '10'], '-5', 'Offset'), null);
  assert.equal(pick(['5-7 years', '57 years'], '5 - 7 years', 'Experience'), '5-7 years', 'a dash between numbers is not a sign');
  assert.equal(pick(["I don't wish to answer.", 'Yes'], 'I do not wish to answer', 'Gender'), "I don't wish to answer.", 'ordinary punctuation is still formatting');
  const lang = { id: '1', kind: 'select', question: 'Main language', options: ['C#', 'Java'] };
  assert.equal(vetRepair({ action: 'select', target: '1', value: 'C#' }, lang, { target: '1', original: 'C++' }).ok, false, 'the AI repair path too');
});

// ---- The owner's decision after review: when no option says the saved answer, the AI chooses one rather than leave
// the field for the person, on every question. Only an offered option is ever used.

// ---- After the review of 04494be: the AI can interpret an answer, it can't override a known fact.
// Work authorization and sponsorship: the AI reads what each option claims; the filler checks every claim against the
// saved facts. The AI here is a fake that returns the reading written in each test.
const claim = (quote, topic, value, extra = {}) => ({ quote, kind: 'fact', topic, value, fact: '', ...extra });
const reading = (...options) => ({ options: options.map(([label, ...claims]) => ({ label, claims })) });
const FACTS = { work_authorized: 'yes', needs_sponsorship: 'no' };
const NO = ['No', claim('No', 'work_authorized', 'no')];
test('the claim check: what passes and what stops', () => {
  const vet = (options, reply, facts = FACTS) => { const v = vetChoiceClaims(reply, options, facts); return v.ok ? v.label : v.reason; };
  const both = 'Yes, and I will not need sponsorship';
  const good = reading([both, claim('Yes', 'work_authorized', 'yes'), claim('and I will not need sponsorship', 'needs_sponsorship', 'no')], NO);
  assert.equal(vet([both, 'No'], good), both, 'a combined option whose claims are both saved facts');
  assert.match(vet([both, 'No'], good, { work_authorized: 'yes', needs_sponsorship: 'yes' }), /every option says something/);
  assert.match(vet([both, 'No'], good, { work_authorized: 'yes' }), /needs a fact you have not saved/, 'the sponsorship answer is not saved');
  assert.match(vet([both, 'No'], reading([both, claim('Yes', 'work_authorized', 'yes'), claim('and I will not need sponsorship', 'needs_sponsorship', 'no')])), /did not account for the option "No"/);
  assert.match(vet([both, 'No'], reading([both, claim('Yes', 'work_authorized', 'yes'), claim('I will not need a sponsor', 'needs_sponsorship', 'no')], NO)), /leaves part of it out/, 'a quote that is not the option\'s text');
  assert.match(vet([both, 'No'], reading([both, claim('Yes, and I will', 'work_authorized', 'yes'), claim('I will not need sponsorship', 'needs_sponsorship', 'no')], NO)), /leaves part of it out/, 'overlapping quotes');
  assert.match(vet([both, 'No'], reading([both, claim('Yes', 'work_authorized', 'maybe'), claim('and I will not need sponsorship', 'needs_sponsorship', 'no')], NO)), /has no yes or no/);
  assert.match(vet(['Yes', 'Yes, I am authorized'], reading(['Yes', claim('Yes', 'work_authorized', 'yes')], ['Yes, I am authorized', claim('Yes, I am authorized', 'work_authorized', 'yes')])), /2 options fit/);
  assert.match(vet([both, 'No'], null), /gave no reading/);
  // Only a plain saved Yes or No is a fact.
  assert.deepEqual(statusFacts(bank({}, { work_auth: 'Yes', sponsorship: 'no' })), FACTS);
  assert.deepEqual(statusFacts(bank({}, { work_auth: 'Yes (does not require sponsorship)', sponsorship: '' })), {});
});

test('a minus with a space after it is still a minus: "- 5" is not "5"', () => {
  assert.equal(pick(['5', '10'], '- 5', 'Offset'), null);
  assert.equal(pick(['5', '-5'], '- 5', 'Offset'), '-5');
  assert.equal(pick(['5', '10'], '− 5', 'Offset'), null, 'the Unicode minus too');
  assert.equal(pick(['5-7 years', '57 years'], '5 - 7 years', 'Experience'), '5-7 years', 'a dash between numbers is still a range');
});

// ---- After the review of bacf318.

// Arch and MasterCorp (Nov 12): a required "Hispanic or Latino?" with only Yes and No. The owner's rule: decline when
// the site offers that, otherwise "No". The second choice is saved with the answer (fallback), never guessed.
test('a protected question takes the saved decline when offered, else only the owner-saved fallback', () => {
  const q = 'Please indicate if you are Hispanic or Latino?';
  const hints = ['decline', 'prefer not', 'not wish'];
  assert.equal(pick(['Yes', 'No', 'I decline to self-identify'], 'Decline To Self Identify', q, { hints, fallback: 'No' }), 'I decline to self-identify');
  assert.equal(pick(['Yes', 'No'], 'Decline To Self Identify', q, { hints, fallback: 'No' }), 'No');
  assert.equal(resolveChoice(['Yes', 'No'], 'Decline To Self Identify', { question: q }, { fallback: 'No' }).via, 'fallback');
  // Without a saved fallback nothing is chosen, and alternates still never apply to a protected question.
  assert.equal(pick(['Yes', 'No'], 'Decline To Self Identify', q, { hints }), null);
  assert.equal(pick(['Yes', 'No'], 'Decline To Self Identify', q, { alternates: ['No'] }), null);
});

// Nasdaq (Nov 13): Workday's EEO options end in "(United States of America)", and the declines are worded
// "I elect not to self-identify." and "Wish to not disclose".
test('elect-not-to and wish-to-not declines are the same decline, display endings aside', () => {
  assert.equal(pick(['Asian (Not Hispanic or Latino) (United States of America)', 'I do not wish to answer. (United States of America)'],
    'I elect not to self-identify.', 'Race/Ethnicity:'), 'I do not wish to answer. (United States of America)');
  assert.equal(pick(['Female', 'Male', 'Non Binary', 'Wish to not disclose'], 'Decline To Self Identify', 'Gender:'), 'Wish to not disclose');
  assert.equal(pick(['Yes', 'No'], 'I elect not to self-identify.', 'Race/Ethnicity:'), null);
});

// Rockwell, Kansas, Beckett (Nov 13): "the country to which you have applied" on U.S. jobs whose Workday page shows
// only "Remote - Texas". The app's own record knows the job is in the U.S.; it counts unless the posting names another.
test('the app\'s U.S. job record answers "the country of this job", unless the posting names another country', () => {
  const q = 'Are you eligible to work in the country to which you have applied?';
  assert.equal(statusScope(q, ['Yes', 'No'], 'locations Remote - Texas').ok, false);
  assert.equal(statusScope(q, ['Yes', 'No'], 'locations Remote - Texas', 'us').ok, true);
  assert.equal(statusScope(q, ['Yes', 'No'], 'This role is based in Toronto, Canada.', 'us').ok, false);
  assert.equal(statusScope('Are you eligible to work in Canada?', ['Yes', 'No'], '', 'us').ok, false);
});

// Surescripts (Nov 13): "Prefer not to identify" saved, "(I don't wish to declare)" offered. Any whole refusal to
// answer is a decline; an answer that only starts like one is not.
test('any whole refusal to answer is a decline, and nothing else is', () => {
  assert.equal(pick(['(I don\u2019t wish to declare)', 'Female', 'Male'], 'Prefer not to identify', 'Please select your Gender:'), '(I don\u2019t wish to declare)');
  assert.equal(pick(['(I do not wish to answer.) (United States of America)', 'White (United States of America)'], 'I elect not to self-identify.', 'Race/Ethnicity'), '(I do not wish to answer.) (United States of America)');
  for (const no of ['Male', 'White', 'I prefer not to relocate', 'Yes', 'No', 'I do not wish to work weekends']) assert.equal(isOptOut(no), false, no);
});

// NCR Atleos, Nov 20 (live): the AI's answer to "Are you currently employed by any ... government?" was saved to the
// bank by itself, and the next run filled "Is any Family member currently employed by ... government?" with it.
const GOV_YOU = 'Are you currently employed by any department, agency or instrumentality of any national, regional, state or local government?';
const GOV_FAMILY = 'Is any Family member currently employed by any department, agency or instrumentality of any national, regional, state or local government?';
const govEntry = (extra = {}) => ({ id: 'gov', q: GOV_YOU, aliases: [M.normalize(GOV_YOU)], notAliases: [], answer: 'No', hints: [], ...extra });
const yesNo = (question) => ({ question, kind: 'radio', required: true, options: ['Yes', 'No'] });

test('answer integrity: a question about a family member never takes your own saved answer', () => {
  assert.equal(bankAnswer(yesNo(GOV_FAMILY), { gov: govEntry() }), null);
  // Row 84 of the same run: the "worked here before" topic took "Are you a former Employee/Contractor?" for these.
  const former = { former: { id: 'former', q: 'Are you a former Employee/Contractor?', aliases: ['are you a former employee/contractor'], notAliases: [], answer: 'No', hints: [] } };
  for (const who of ['you or any Family member(s)', 'you'])
    assert.equal(bankAnswer(yesNo(`In the past 3 years, have ${who} been employed by any department, agency or instrumentality of any national, regional, state or local government?`), former), null, who);
  assert.equal(bankAnswer(yesNo('Have you previously worked for NCR Atleos?'), former)?.answer, 'No');
});

test('answer integrity: the AI\'s unreviewed saved answer never fills a form; once approved it does', () => {
  assert.equal(bankAnswer(yesNo(GOV_YOU), { gov: govEntry({ auto: true, source: 'ai' }) }), null);
  const approved = bankAnswer(yesNo(GOV_YOU), { gov: govEntry({ auto: false, source: 'ai' }) });
  assert.deepEqual([approved.answer, approved.source, approved.kind], ['No', 'bank', 'exact']);
});

test('answer integrity: a loose match about the same person still uses your saved answer', () => {
  const reworded = 'Are you currently employed by any department, agency or instrumentality of any national, state or local government?';
  const you = bankAnswer(yesNo(reworded), { gov: govEntry() });
  assert.deepEqual([you.answer, you.kind], ['No', 'fuzzy']);
  const family = 'Is any family member currently employed by any agency or instrumentality of any national, state or local government?';
  const theirs = bankAnswer(yesNo(family), { fam: { id: 'fam', q: GOV_FAMILY, aliases: [M.normalize(GOV_FAMILY)], notAliases: [], answer: 'No', hints: [] } });
  assert.deepEqual([theirs.answer, theirs.kind], ['No', 'fuzzy']);
});

test('answer integrity: the AI\'s unreviewed saved answer is not evidence of permanent U.S. status', () => {
  const citizen = (auto) => ({ id: 'auto_x', q: 'Are you a U.S. citizen?', aliases: ['are you a us citizen'], answer: 'Yes', auto });
  const base = { work_auth: { id: 'work_auth', q: 'Authorized to work in the US?', answer: 'Yes' } };
  assert.equal(statusFacts({ ...base, auto_x: citizen(true) }).permanent_us, undefined);
  assert.equal(statusFacts({ ...base, auto_x: citizen(false) }).permanent_us, 'yes');
});

test('answer integrity: a sponsorship sentence that fits no option gives way to the saved Yes/No sponsorship answer', () => {
  const q = 'Do you now, or will you in the future, require sponsorship?';
  const sentence = { id: 'long', q: 'Do you require sponsorship, now or in the future, for permanent employment?', aliases: ['do you require sponsorship now or in the future for permanent employment'], notAliases: [], answer: 'I will not require sponsorship now or in the future for employment', hints: [] };
  const short = { id: 'sponsorship', q: 'Require visa sponsorship (now or future)?', aliases: ['require visa sponsorship now or future'], notAliases: [], answer: 'No', hints: [], uses: 3 };
  const a = bankAnswer(yesNo(q), { long: sentence, sponsorship: short });
  assert.deepEqual([a.answer, a.source, a.matched], ['No', 'bank', short.q]);
  // No saved answer that is one of the choices: nothing is filled, and the question is not handed a different topic.
  assert.equal(bankAnswer(yesNo(q), { long: sentence }), null);
  assert.equal(bankAnswer(yesNo(q), { long: sentence, sponsorship: { ...short, auto: true } }), null);
});
