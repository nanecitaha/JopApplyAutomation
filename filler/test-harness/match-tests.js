// Matching rules that must hold. Run: node test-harness/match-tests.js
// Uses the seed bank with made-up answers plus a few learned-style entries; never your real bank.
require('../lib/match.js');
const M = globalThis.JAFMatch;

const bank = M.seedBank().entries;
const answers = { years_experience: '10', first_name: 'Testy', email: 'testy@example.com', phone: '5555550123', linkedin: 'https://linkedin.com/in/testy',
  work_auth: 'Yes', sponsorship: 'No', over_18: 'Yes', relocate: 'No', salary: '150000', start_date: '2 weeks',
  how_heard: 'LinkedIn', current_company: 'Acme', school: 'Test University', degree: "Bachelor's Degree" };
for (const [id, a] of Object.entries(answers)) bank[id].answer = a;
const learned = (id, q, answer, extra = {}) => {
  bank[id] = { id, q, aliases: [M.normalize(q)], notAliases: [], answer, hints: [], verify: false, options: [], uses: 1, ...extra };
};
learned('l_auth_us', 'Are you currently legally eligible to work in the United States?', 'Yes', { uses: 5 });
learned('l_csharp_years', 'How many years of professional software development experience do you have using C# and .NET?', '7');
learned('l_select', 'Select', 'Yes', { uses: 14 });
learned('l_contact_ok', 'May we contact your current employer?', 'No');
learned('l_site_feedback', 'How was your experience on this website today?', 'Great');
learned('l_referred', 'Were you referred by an existing employee?', 'No');
learned('l_former', 'Are you a former Employee/Contractor?', 'No');
learned('l_search_location', 'Search by location', 'Springfield');
bank.gender.answer = 'Decline to self-identify';
bank.race.answer = 'Decline to self-identify';

// [question, expected entry id (or ids that are all fine), options?]
const MUST = [
  ['Will you now or in the future require sponsorship (i.e. H-1B visa ect.) to legally work in the United States?', 'sponsorship'],
  ['Do you need, or will you need in the future, any immigration-related support from EarnIn?', 'sponsorship'],
  ['Are you authorized to work lawfully in the United States for NeuraFlash?', ['l_auth_us', 'work_auth']],
  ['Are you legally authorized to work in the location you are applying without future sponsorship requirements?', ['l_auth_us', 'work_auth']],
  ['Are you eighteen years of age or older?', 'over_18'],
  ['Please insert your LinkedIn profile link here.', 'linkedin'],
  ['What are your desired base salary expectations in your local currency?', 'salary'],
  ['Desired Annual Pay:', 'salary'],  // MSK (Workday)
  ['Expected yearly pay', 'salary'],
  ['What is your target base pay?', 'salary'],
  ['When would you be available to start?', 'start_date'],
  ['Are you open to relocation for this role?', 'relocate'],
  ['Where did you hear about this opening?', 'how_heard'],
  ['Name of your school or university', 'school'],
  ['Sponsorship', 'sponsorship', ['Yes', 'No']],
  ['Do you require or will you require a work authorization?', 'sponsorship', ['Yes', 'No']],
  ['Email', 'email'],
  ['Mobile phone number', 'phone'],
  ['This role requires you to already be legally authorized to work in the countries listed and we will not be offering sponsorship of a visa. Do you live in, and are you legally authorized to work in the countries listed?', ['l_auth_us', 'work_auth'], ['Yes', 'No']],
];
learned('citizen_or_gc', 'Are you a U.S. Citizen or do you have a Greencard?', 'Yes');
learned('gc_holder', 'Are you a green card holder?', 'Yes');
const MUST_NOT = [
  // "Citizen or green card" is Yes for a green card holder; "Are you a citizen?" isn't the same question.
  ['Are you a U.S. Citizen?', ['citizen_or_gc', 'gc_holder']],
  ['Are you a US citizen', ['citizen_or_gc', 'gc_holder']],
  ['Are you a United States citizen?', ['citizen_or_gc', 'gc_holder']],
  ['Are you a lawful permanent resident?', ['citizen_or_gc']],
  ['May MeridianLink contact your CURRENT or MOST RECENT employer?', ['current_company']],
  ['Start date month', ['start_date']],
  ['Start date year', ['start_date']],
  ['How many years of experience do you have with React?', ['l_csharp_years', 'years_experience']],
  ['Are you comfortable with the posted salary range?', ['salary']],
  ['Do you require sponsorship?', ['l_auth_us', 'work_auth']],
  ['Do you require or will you require a work authorization?', ['l_auth_us', 'work_auth'], ['Yes', 'No']],
  ['I am aware that if hired, a Public Trust clearance is required for this role and am willing to obtain it. Are you eligible to work under it?', ['l_auth_us', 'work_auth'], ['Yes', 'No']],
  ['All applicants must be U.S. Citizens or Permanent Residents. Are you legally authorized to work?', ['l_auth_us', 'work_auth'], ['Yes', 'No']],
  ['Are you legally authorized to work in the US?', ['sponsorship']],
  ['Select', ['l_select']],
  ['Do you have a bachelor\'s degree?', ['degree'], ['Yes', 'No']],
  ['Email me about future openings?', ['email']],
  ['Website', ['l_site_feedback']],
  ['(Job 1) Employer Website', ['l_site_feedback', 'website']],
  ['If yes, please provide the full name of the person who referred you.', ['l_referred']],
  ['What is your target hourly rate for this contract position (in USD)?', ['salary']],
  ['Desired hourly pay', ['salary']],
  ['Where are you previously employed? (Company Name)', ['l_former']],
  ['What is your current immigration status in the United States?', ['sponsorship']],
  ['GridUnity does not provide Visa sponsorship.', ['sponsorship']],
  ['Search', ['l_search_location']],
  ['How many years of experience do you have in .NET development?', ['years_experience']],
  ['If you are under 18 years of age, can you provide required proof of your eligibility to work?', ['over_18'], ['Yes', 'No', 'Not Applicable']],
  ['We recognize that people may experience the workplace differently based on their gender, race and other parts of who they are, and we invite you to share how you identify below if you wish to.', ['gender', 'race']],
];

let failures = 0;
const check = (ok, msg) => { if (!ok) { failures++; console.log('FAIL', msg); } };
for (const [q, want, options] of MUST) {
  const m = M.matchQuestion(q, bank, 0.6, { options });
  check(m && [].concat(want).includes(m.entry.id), `"${q}" should match ${want}, got ${m ? m.entry.id + ' (' + (m.topic || m.kind) + ')' : 'nothing'}`);
}
for (const [q, banned, options] of MUST_NOT) {
  const m = M.matchQuestion(q, bank, 0.6, { options });
  // Like content.js: a non-exact answer must fit one of a choice question's options.
  const fits = !m || !options || m.kind === 'exact' || M.bestOption(options, m.entry.answer, m.entry.hints) >= 0;
  check(!(m && fits && banned.includes(m.entry.id)), `"${q}" must not match ${m && m.entry.id}`);
}
for (const q of ['Start date month', 'End date year', 'Start Date - Date Month', 'Month', 'Graduation year']) check(M.isDatePart(q), `"${q}" is a date part`);
for (const q of ['Earliest start date', 'How many years of experience?', 'Start date']) check(!M.isDatePart(q), `"${q}" is not a date part`);
for (const q of ["Driver's License Number", 'Drivers license', 'DL number', 'Driver license #', 'Do you have a driver license? If yes, enter the number', 'Social Security Number', 'SSN', 'Date of birth', 'Passport number', 'Bank account']) check(M.SENSITIVE.test(q), `"${q}" is sensitive`);
for (const q of ['Have you ever held a license with a regulatory agency?', 'Software license compliance experience', 'Do you hold a CPA license?', "Do you have a valid driver's license?", 'Do you possess a current driver license?']) check(!M.SENSITIVE.test(q), `"${q}" is not sensitive`);
// Phone country pickers: "United States" must pick the US, not "U.S. Virgin Islands", in either style of list.
const PHONE_GH = ['American Samoa+1', 'Canada+1', 'U.S. Virgin Islands+1', 'United Kingdom+44', 'United States+1'];
const PHONE_WD = ['American Samoa (+1)', 'U.S. Virgin Islands (+1)', 'United States of America (+1)'];
for (const [opts, answer, want] of [[PHONE_GH, 'United States', 'United States+1'], [PHONE_GH, 'United States of America', 'United States+1'], [PHONE_GH, '+1', 'United States+1'],
  [PHONE_WD, 'United States', 'United States of America (+1)'], [['Afghanistan', 'United States', 'U.S. Virgin Islands'], 'United States', 'United States'], [PHONE_GH, 'Canada', 'Canada+1']]) {
  check(opts[M.bestOption(opts, answer, [])] === want, `"${answer}" should pick ${want}, got ${opts[M.bestOption(opts, answer, [])]}`);
}
check(M.isJunkEntry(bank.l_select), '"Select" should be a junk entry');
check(!M.isJunkEntry(bank.email), 'email should not be a junk entry');

// A saved "Yes" never picks a "Yes, ..." option that adds something you never saved (work item
// 20261123-yes-option-adds-claim). When two or more options say "Yes, ..." and none is just "Yes", none is picked; a
// saved "No" still picks the one "No, ..." option. Real lists, word for word from public Greenhouse forms on 2026-11-23
// (smart-filler/test/fixtures/greenhouse-yes-options.json), then the intent's reproduction. [options, what "No" picks]
const YES_LISTS = [
  [['Yes, no restriction.', 'Yes, but I will need sponsorship in the future.', 'No, I need sponsorship now.'], 'No, I need sponsorship now.'], // Datadog
  [['No', 'Yes, Netherlands Highly Skilled Migrant Visa', 'Yes, Ireland Highly Skilled Worker Visa', 'Yes, EU Blue Card',
    'Yes, USMCA Professional (TN) Visa (USA)', 'Yes, F-1 Visa OPT (USA)', 'Yes, but not one of the visas listed here'], 'No'], // GitLab
  [['No, I am not a current or former Government Official', 'Yes, I am a current Government Official', 'Yes, I am a former Government Official'],
    'No, I am not a current or former Government Official'], // Coinbase
  [['Yes, I will require immigration sponsorship now to legally work in the country where the job is located.',
    'Yes, I will require immigration sponsorship in the future to legally work in the country where the job is located.',
    'No, I do not and will not require immigration sponsorship to legally work in the country where the job is located.'],
    'No, I do not and will not require immigration sponsorship to legally work in the country where the job is located.'], // Airbnb
  [['Yes, I am based in Tokyo.', 'Yes, I am based in Kanto region.', 'Yes, I am based in Japan outside of Tokyo/Kanto region', 'No, I am based outside of Japan'],
    'No, I am based outside of Japan'], // Airbnb, Japan
  [['Yes, former employee', 'Yes, former contingent worker or vendor', 'No, I have not previously worked for Dropbox'], 'No, I have not previously worked for Dropbox'], // Dropbox
  [['No', 'Yes - I currently work at Databricks', 'Yes - Previous Full-Time Employee', 'Yes - Previous Contractor', 'Yes - Previous Intern'], 'No'], // Databricks
  [['Yes, I live here', 'Yes, I plan to relocate', 'No'], 'No'], // Brex
  [['Yes, I’m currently located here', 'Yes, I’d relocate prior to the start of the role', 'No, I’m not located nearby'], 'No, I’m not located nearby'], // Brex, in office
  [['Yes, but I will require sponsorship now or in the future', 'Yes, and I will not require sponsorship', 'No'], 'No'], // the intent's steps
];
for (const [opts, noPick] of YES_LISTS) {
  const y = M.bestOption(opts, 'Yes', []);
  check(y === -1, `"Yes" should pick nothing from ${JSON.stringify(opts)}, got ${opts[y]}`);
  check(opts[M.bestOption(opts, 'No', [])] === noPick, `"No" should pick ${noPick}, got ${opts[M.bestOption(opts, 'No', [])]}`);
}
// Plain answers still pick as before; the last one is the same rule on the "No" side. [options, saved answer, pick or null]
const PLAIN_PICKS = [
  [['Yes', 'No'], 'Yes', 'Yes'], [['Yes, I agree', 'No'], 'Yes', 'Yes, I agree'], [['Y', 'N'], 'Yes', 'Y'], [['Yes.', 'No.'], 'Yes', 'Yes.'],
  [['Yes', 'Yes, but I will need sponsorship', 'No'], 'Yes', 'Yes'],
  [['Yes', 'No, I am a U.S. citizen', 'No, I have a green card'], 'No', null],
];
for (const [opts, answer, want] of PLAIN_PICKS) {
  const got = opts[M.bestOption(opts, answer, [])] ?? null;
  check(got === want, `"${answer}" should pick ${want === null ? 'nothing' : want} from ${JSON.stringify(opts)}, got ${got}`);
}

console.log(failures ? `${failures} failure(s)` : `All ${MUST.length + MUST_NOT.length + 31 + 2 * YES_LISTS.length + PLAIN_PICKS.length} checks passed.`);
process.exit(failures ? 1 : 0);
