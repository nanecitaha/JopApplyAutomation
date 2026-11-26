// The field agent's rules (src/agent.js) and the private-ID and consent checks (src/answers.js), as plain function
// calls: no page, browser or AI. Restored from workday-agent.test.js (20261123-workday-real-url-tests review): they are
// the only tests of the AI safety rules in agentPolicy and isPrivateId.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentPolicy, difference, preferred, shows } from '../src/agent.js';
import { M, isConsent, isPrivateId } from '../src/answers.js';

const bank = (entries) => Object.fromEntries(Object.entries(entries).map(([q, answer], i) => [`k${i}`, { q, answer }]));
const savedEntry = (q, answer) => ({ s0: { id: 's0', q, aliases: [M.normalize(q)], notAliases: [], answer, hints: [], options: [] } });
const NO_DECLINE = ['Asian (Not Hispanic or Latino)', 'Black or African American (Not Hispanic or Latino)'];
const ETHNICITY = ['American Indian or Alaska Native (Not Hispanic or Latino) (United States of America)', 'Asian (Not Hispanic or Latino) (United States of America)',
  "I don't want to disclose. (United States of America)", 'White (Not Hispanic or Latino) (United States of America)'];
const YN = ['Select One', 'Yes', 'No'];
const FAMILY_GOV = 'Is any Family member currently employed by any department, agency or instrumentality of any national, regional, state or local government?';
const FAMILY_CO = 'Do you have any family members who are currently employed by NCR Atleos?';
const HIRE = 'Are you authorized to work in the country of hire?';
const I9 = 'I agree to submit the Employment Verification Form (I-9) within three business days of employment, providing documentation for identity and eligibility. A valid social security number is required for reporting wages to state and federal governments.';

test('policy: an equal decline is allowed on race, whatever its wording', () => {
  const p = agentPolicy({ question: 'Please provide your ethnicity.', kind: 'listbox' }, ['Select One', ...ETHNICITY], bank({ 'Please provide your ethnicity.': 'I do not wish to answer' }));
  assert.equal(p.mode, 'race');
  assert.deepEqual(p.allowed, ["I don't want to disclose. (United States of America)"]);
  assert.equal(p.allows('Asian (Not Hispanic or Latino) (United States of America)'), false);
  assert.equal(p.accepts("I don't want to disclose. (United S…"), true, 'a label Workday cut short');
  assert.equal(p.accepts('Asian (Not Hispanic or Latino) (United States of America)'), false);
  assert.equal(p.first, null);
});

test('policy: race with no decline offered takes the first real option, in the site order', () => {
  const p = agentPolicy({ question: 'Race', kind: 'listbox' }, ['Select One', ...NO_DECLINE], bank({ Race: 'Decline to self-identify' }));
  assert.deepEqual(p.allowed, ['Asian (Not Hispanic or Latino)']);
  assert.equal(p.fallback, 'Asian (Not Hispanic or Latino)');
  assert.equal(p.first, 'Asian (Not Hispanic or Latino)');
});

test('policy: gender and work authorization are never guessed', () => {
  assert.equal(agentPolicy({ question: 'Gender', kind: 'listbox' }, ['Male', 'Female'], bank({ Gender: 'Decline to self-identify' })), null);
  const g = agentPolicy({ question: 'Gender', kind: 'listbox' }, ['Male', 'Female', 'I prefer not to say'], bank({ Gender: 'Decline to self-identify' }));
  assert.deepEqual(g.allowed, ['I prefer not to say']);
  assert.equal(agentPolicy({ question: 'Are you legally authorized to work in the United States?', kind: 'listbox' }, ['Yes, and I hold a green card', 'No'], bank({ 'Are you legally authorized to work in the United States?': 'Yes' })), null);
  const w = agentPolicy({ question: 'Are you legally authorized to work in the United States?', kind: 'listbox' }, ['Yes', 'No'], bank({ 'Are you legally authorized to work in the United States?': 'Yes' }));
  assert.deepEqual(w.allowed, ['Yes']);
  assert.equal(agentPolicy({ question: 'Social Security Number', kind: 'listbox' }, ['x'], {}), null);
});

test('policy: an ordinary question takes any offered option, and must end with one', () => {
  const p = agentPolicy({ question: 'Field of Study', kind: 'multiselect' }, ['Career Fair', 'Job Board'], savedEntry('Field of study', 'Applied Physics'));
  assert.equal(p.mode, 'ordinary');
  const s = agentPolicy({ question: 'How Did You Hear About Us?', kind: 'multiselect' }, ['Career Fair', 'Job Board'], bank({ 'How did you hear about us?': 'Other Job Board' }));
  assert.equal(s.mode, 'source');
  assert.deepEqual(s.prefer.slice(0, 3), ['Other Job Board', 'Indeed', 'LinkedIn']);
  assert.equal(p.allows('Career Fair'), true);
  assert.equal(p.accepts('Select One'), false);
  assert.equal(p.accepts('LinkedIn'), true);
});

test('policy: an ordinary Yes/No question with no saved answer is never given to the AI', () => {
  assert.equal(agentPolicy({ question: 'Are you willing to work weekends?', kind: 'listbox' }, YN, {}), null);
  assert.equal(agentPolicy({ question: 'Are you willing to work weekends?', kind: 'listbox' }, YN, bank({ 'Are you willing to work weekends?': '' })), null);
});

test('policy: family-member questions with no saved answer are left for the person', () => {
  assert.equal(agentPolicy({ question: FAMILY_GOV, kind: 'listbox' }, YN, bank({ 'What is your notice period?': '2 weeks' })), null);
  assert.equal(agentPolicy({ question: FAMILY_CO, kind: 'listbox' }, YN, bank({ 'What is your notice period?': '2 weeks' })), null);
});

test('policy: an out-of-scope work-authorization answer is not revived by the agent', () => {
  const saved = bank({ 'Are you legally authorized to work in the United States?': 'Yes' });
  assert.equal(agentPolicy({ question: HIRE, kind: 'listbox' }, YN, saved), null, 'no posting text: the country of hire is unknown');
  assert.equal(agentPolicy({ question: HIRE, kind: 'listbox' }, YN, saved, { jobText: 'Software Engineer. Toronto, Ontario, Canada.' }), null, 'a Canadian posting');
  assert.equal(agentPolicy({ question: 'Are you eligible to work in Freedonia?', kind: 'listbox' }, YN, saved), null);
});

test('policy: an in-scope work-authorization answer still allows only the saved option', () => {
  const saved = bank({ 'Are you legally authorized to work in the United States?': 'Yes' });
  const p = agentPolicy({ question: HIRE, kind: 'listbox' }, YN, saved, { jobText: 'PS Software Engineer IV. Atlanta, GA, USA. Apply now.' });
  assert.equal(p?.mode, 'fixed');
  assert.deepEqual(p.allowed, ['Yes']);
  assert.equal(p.accepts('No'), false);
  assert.deepEqual(agentPolicy({ question: 'Are you legally authorized to work in the United States?', kind: 'listbox' }, YN, saved).allowed, ['Yes']);
});

test('policy: deterministic fallbacks with no saved answer are unchanged (source order, race, identity decline)', () => {
  const s = agentPolicy({ question: 'How Did You Hear About Us?', kind: 'listbox' }, ['Select One', 'Indeed', 'Other'], {});
  assert.equal(s.mode, 'source');
  assert.deepEqual(s.prefer.slice(0, 2), ['Indeed', 'LinkedIn']);
  const r = agentPolicy({ question: 'Race', kind: 'listbox' }, ['Select One', ...NO_DECLINE], {});
  assert.equal(r.mode, 'race');
  assert.equal(r.fallback, 'Asian (Not Hispanic or Latino)');
  const v = agentPolicy({ question: 'Please confirm your veteran status:', kind: 'listbox' }, ['Select One', 'I am a protected veteran', 'I am not a protected veteran', 'I do not wish to self-identify'], {});
  assert.equal(v.mode, 'identity');
  assert.deepEqual(v.allowed, ['I do not wish to self-identify']);
  assert.equal(agentPolicy({ question: 'Please confirm your veteran status:', kind: 'listbox' }, ['Select One', 'I am a protected veteran', 'I am not a protected veteran'], {}), null, 'no decline offered and nothing saved: left for you');
});

test('shows: Workday cut labels, chips with only the leaf, whole labels', () => {
  assert.equal(shows('Asian (Not Hispanic or Latino) (United State…', 'Asian (Not Hispanic or Latino) (United States of America)'), true);
  assert.equal(shows('Job Board > LinkedIn', 'LinkedIn'), true);
  assert.equal(shows('Asian', 'Asian (Not Hispanic or Latino)'), false, 'too short to be a cut label');
  assert.equal(difference({ selected: 'A', open: false, options: [] }, { selected: 'B', open: true, options: [{ label: 'x' }] }), 'the field now shows "B" (was "A"); a list opened');
});

test('Pennant I-9: an agreement that mentions the SSN is a consent to pick, not a private ID box', () => {
  assert.equal(isPrivateId({ question: I9, kind: 'listbox' }), false);
  assert.equal(isConsent({ question: I9, kind: 'listbox', options: ['I Acknowledge'] }), true);
  assert.equal(isPrivateId({ question: 'Social Security Number', kind: 'text' }), true);
  assert.equal(isPrivateId({ question: I9, kind: 'text' }), true);
  assert.equal(isPrivateId({ question: 'Social Security Number', kind: 'listbox' }), true);
});

test('preferred: the first preference that is offered, whole words only', () => {
  const o = (...l) => l.map((label, i) => ({ ref: String(i), label }));
  assert.equal(preferred(o('Craigslist', 'Indeed', 'LinkedIn'), ['Other Job Board', 'Indeed', 'LinkedIn'])?.label, 'Indeed');
  assert.equal(preferred(o('Agency', 'Job Boards', 'Other'), ['Other Job Board', 'Indeed', 'LinkedIn', 'Job Board', 'Job Boards'])?.label, 'Job Boards');
  assert.equal(preferred(o('Indeed/Glassdoor'), ['Indeed'])?.label, 'Indeed/Glassdoor');
  assert.equal(preferred(o('Indeedx'), ['Indeed']), null);
});
