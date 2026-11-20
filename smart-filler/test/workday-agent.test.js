// The Workday field agent (src/agent.js, docs/workday-field-agent.md): observe -> act -> verify on one dropdown.
// Units for the policy (what may be left in a field), then mock Workday dropdowns that draw their list late, set the
// value late (like React after a server round trip), ignore clicks, and open nested lists. The AI is a script here.
// Regressions from Nov 17: SHI (a category that opens a sub-list), Duck Creek (a prefilled ethnicity and a click
// Workday ignored), M&T Bank (a browser error on a page that says the posting is gone).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { agentPolicy, difference, fieldAgent, preferred, shows } from '../src/agent.js';
import { M, isConsent, isPrivateId } from '../src/answers.js';
import { holds } from '../src/engine.js';
import { fillApplication } from '../src/engine.js';

const bank = (entries) => Object.fromEntries(Object.entries(entries).map(([q, answer], i) => [`k${i}`, { q, answer }]));
// A saved answer as the bank keeps one (with its alias), so it reaches the policy even when no top-level option
// resembles it (a nested Field of Study list). Without the alias the loose match is dropped and nothing is saved.
const savedEntry = (q, answer) => ({ s0: { id: 's0', q, aliases: [M.normalize(q)], notAliases: [], answer, hints: [], options: [] } });
const NO_DECLINE = ['Asian (Not Hispanic or Latino)', 'Black or African American (Not Hispanic or Latino)'];
const ETHNICITY = ['American Indian or Alaska Native (Not Hispanic or Latino) (United States of America)', 'Asian (Not Hispanic or Latino) (United States of America)',
  "I don't want to disclose. (United States of America)", 'White (Not Hispanic or Latino) (United States of America)'];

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

// NCR Atleos, Nov 20 (live): with no saved answer the agent chose "No, the most common default" for two family-member
// questions, and it clicked the saved US "Yes" on "country of hire" after the fill had refused it as out of scope.
const YN = ['Select One', 'Yes', 'No'];
const FAMILY_GOV = 'Is any Family member currently employed by any department, agency or instrumentality of any national, regional, state or local government?';
const FAMILY_CO = 'Do you have any family members who are currently employed by NCR Atleos?';
const HIRE = 'Are you authorized to work in the country of hire?';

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

// ---- Mock Workday dropdowns -------------------------------------------------------------------------------------
// window.OPTS: [{ label, children? }]. The list draws 300 ms after a click; a pick sets the button 500 ms later (React
// after a server round trip); window.IGNORE swallows that many picks. Escape closes the list.
const widget = (question, shown, opts, ignore = 0) => `<!doctype html><body>
<div data-automation-id="formField-q" style="margin:20px"><label>${question}</label>
<button id=btn data-sf="f1" aria-haspopup="listbox" aria-controls="lst" style="width:320px;height:36px">${shown}</button></div>
<input type=hidden value="secret-token"><script>
const OPTS = ${JSON.stringify(opts)}; let ignore = ${ignore};
const close = () => document.getElementById('lst')?.remove();
btn.onclick = () => { if (!document.getElementById('lst')) setTimeout(render, 300, OPTS); };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
function render(list) {
  let l = document.getElementById('lst');
  if (!l) { l = document.createElement('ul'); l.id = 'lst'; l.setAttribute('role', 'listbox'); l.style.cssText = 'margin:0 20px;width:320px'; document.body.appendChild(l); }
  l.innerHTML = '';
  for (const o of list) {
    const li = document.createElement('li'); li.setAttribute('role', 'option'); li.tabIndex = -1; li.textContent = o.label; li.className = 'css-x1'; li.id = 'u' + Math.random();
    if (o.children && !o.unmarked) { const s = document.createElement('span'); s.setAttribute('data-automation-id', 'promptParentNode'); li.appendChild(s); }
    const pick = () => { if (o.children) return setTimeout(render, 300, o.children); if (ignore > 0) { ignore--; return; } setTimeout(() => { btn.textContent = o.label; close(); }, 500); };
    li.onclick = pick; li.onkeydown = (e) => { if (e.key === 'Enter') pick(); };
    l.appendChild(li);
  }
}
</script></body>`;

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });
async function on(html, fn) {
  const page = await browser.newPage();
  try { await page.setContent(html); return await fn(page); } finally { await page.close(); }
}
const field = (question, kind = 'listbox') => ({ id: 'f1', kind, question });
const ref = (p, label) => p.options.find((o) => o.label.startsWith(label))?.ref;
// The AI as a script: round(packet, n) -> steps. Every packet is kept.
const brain = (round) => { const packets = []; return { packets, ask: async (p) => { packets.push(p); return { steps: round(p, packets.length), reason: 'test' }; } }; };

test('Duck Creek: a prefilled ethnicity is replaced by the equal decline, through a click Workday ignored', async () => {
  const opts = ETHNICITY.map((label) => ({ label }));
  await on(widget('Please provide your ethnicity.', 'Asian (Not Hispanic or Latino) (United States of America)', opts, 1), async (page) => {
    const policy = agentPolicy(field('Please provide your ethnicity.'), ETHNICITY, bank({ 'Please provide your ethnicity.': 'I do not wish to answer' }));
    const b = brain((p, n) => {
      if (!p.open) return [{ action: 'open' }, { action: 'wait', ms: 500 }, { action: 'reread' }];
      return [{ action: 'click', ref: ref(p, "I don't want") }, { action: 'wait', ms: 900 }, { action: 'reread' }];
    });
    const r = await fieldAgent(page, field('Please provide your ethnicity.'), { ask: b.ask, policy });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.match(r.value, /^I don't want to disclose/);
    // What the AI was sent: options with refs, the field's value, cleaned HTML and a picture.
    const first = b.packets[0];
    assert.match(first.selected, /^Asian/);
    assert.match(first.image, /^data:image\/jpeg;base64,/);
    assert.match(first.html, /data-sf="f1"/);
    assert.doesNotMatch(first.html, /secret-token|class=|<script|\sid=/);
    // The ignored click is in what the AI saw next.
    assert.ok(b.packets.some((p) => /still shows "Asian/.test(p.result)), b.packets.map((p) => p.result).join(' | '));
  });
});

test('Duck Creek: when the AI stops, the filler picks the decline itself (mouse, then keyboard)', async () => {
  const opts = ETHNICITY.map((label) => ({ label }));
  await on(widget('Please provide your ethnicity.', 'Asian (Not Hispanic or Latino) (United States of America)', opts, 2), async (page) => {
    const policy = agentPolicy(field('Please provide your ethnicity.'), ETHNICITY, bank({ 'Please provide your ethnicity.': 'Decline To Self Identify' }));
    const b = brain(() => [{ action: 'stop' }]);
    const r = await fieldAgent(page, field('Please provide your ethnicity.'), { ask: b.ask, policy });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.how, 'fallback');
    assert.match(await page.textContent('#btn'), /^I don't want to disclose/);
  });
});

test('race with no decline offered: the first real option, by the filler', async () => {
  await on(widget('Race', 'Select One', NO_DECLINE.map((label) => ({ label }))), async (page) => {
    const policy = agentPolicy(field('Race'), NO_DECLINE, bank({ Race: 'Decline to self-identify' }));
    const r = await fieldAgent(page, field('Race'), { ask: brain(() => [{ action: 'stop' }]).ask, policy });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(await page.textContent('#btn'), 'Asian (Not Hispanic or Latino)');
  });
});

const I9 = 'I agree to submit the Employment Verification Form (I-9) within three business days of employment, providing documentation for identity and eligibility. A valid social security number is required for reporting wages to state and federal governments.';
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

test('Pennant: "Job Boards" opens a sub-list Workday does not mark; the filler takes Indeed, not Craigslist, without the AI', async () => {
  const top = ['Agency', 'Career Site', 'College/University', 'Job Boards', 'Networking Event', 'Other', 'Referral', 'Social Media'];
  const opts = top.map((label) => label === 'Job Boards' ? { label, unmarked: true, children: [{ label: 'Craigslist' }, { label: 'Dice' }, { label: 'Indeed' }, { label: 'LinkedIn' }] } : { label });
  await on(widget('How Did You Hear About Us?', 'Select One', opts), async (page) => {
    const policy = agentPolicy(field('How Did You Hear About Us?', 'multiselect'), top, bank({ 'How did you hear about us?': 'Other Job Board' }));
    assert.equal(policy.mode, 'source');
    const b = brain((p) => [{ action: 'click', ref: ref(p, 'Craigslist') || p.options[0].ref }]);
    const r = await fieldAgent(page, field('How Did You Hear About Us?', 'multiselect'), { ask: b.ask, policy });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.value, 'Indeed');
    assert.equal(r.how, 'preferred');
    assert.equal(b.packets.length, 0, 'the AI was not needed');
  });
});

test('Ambient: a field that already shows Indeed is kept, and nothing is clicked (a click would remove the chip)', async () => {
  assert.equal(holds('multiselect', 'Indeed', 'Other Job Board', { alts: ['Other Job Board', 'Indeed', 'LinkedIn', 'Job Sites'], listed: true, question: 'How Did You Hear About Us?' }), true);
  const top = ['Agency', 'Job Sites', 'Other'];
  const opts = top.map((label) => label === 'Job Sites' ? { label, unmarked: true, children: [{ label: 'Craigslist' }, { label: 'Indeed' }] } : { label });
  await on(widget('How Did You Hear About Us?', 'Indeed', opts), async (page) => {
    const policy = agentPolicy(field('How Did You Hear About Us?', 'multiselect'), top, bank({ 'How did you hear about us?': 'Other Job Board' }));
    const b = brain(() => [{ action: 'stop' }]);
    const r = await fieldAgent(page, field('How Did You Hear About Us?', 'multiselect'), { ask: b.ask, policy });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.value, 'Indeed');
    assert.equal(r.history.length, 0, 'nothing was clicked');
    assert.equal(b.packets.length, 0);
  });
});

test('a nested list on an ordinary question: the AI goes one level deeper and the child is verified', async () => {
  const opts = [{ label: 'Engineering' }, { label: 'Science', children: [{ label: 'Physics' }, { label: 'Biology' }, { label: 'Chemistry' }] }, { label: 'Arts' }];
  await on(widget('Field of Study', 'Select One', opts), async (page) => {
    const policy = agentPolicy(field('Field of Study'), ['Engineering', 'Science', 'Arts'], savedEntry('Field of study', 'Applied Physics'));
    const b = brain((p) => {
      if (!p.open) return [{ action: 'open' }, { action: 'wait', ms: 500 }];
      const parent = p.options.find((o) => o.parent);
      if (parent) return [{ action: 'click', ref: parent.ref }, { action: 'wait', ms: 500 }];
      return [{ action: 'click', ref: ref(p, 'Physics') }, { action: 'wait', ms: 900 }, { action: 'done' }];
    });
    const r = await fieldAgent(page, field('Field of Study'), { ask: b.ask, policy });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.value, 'Physics');
    assert.ok(b.packets.some((p) => /the list changed/.test(p.result)), 'the AI was told the list changed');
  });
});

test('refused: an option outside the policy, and a ref a redraw removed', async () => {
  const opts = ['Male', 'Female', 'I prefer not to say'].map((label) => ({ label }));
  await on(widget('Gender', 'Select One', opts), async (page) => {
    const policy = agentPolicy(field('Gender'), opts.map((o) => o.label), bank({ Gender: 'Decline to self-identify' }));
    const b = brain((p, n) => {
      if (!p.open) return [{ action: 'open' }, { action: 'wait', ms: 500 }];
      if (n === 2) return [{ action: 'click', ref: ref(p, 'Male') }];
      if (n === 3) return [{ action: 'click', ref: '99999' }];
      return [{ action: 'stop' }];
    });
    const r = await fieldAgent(page, field('Gender'), { ask: b.ask, policy });
    assert.match(b.packets[2].result, /refused: "Male" is not allowed/);
    assert.match(b.packets[3].result, /not in the current view/);
    // The filler then picks the one decline itself.
    assert.equal(r.ok, true);
    assert.equal(await page.textContent('#btn'), 'I prefer not to say');
  });
});

test('M&T Bank: a browser error on a page that says the posting is gone is a closed job', async () => {
  const page = await browser.newPage();
  try {
    await page.route('http://test.local/**', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>Engineer</h1><p>About the job.</p><button data-automation-id="adventureButton">Apply</button>' }));
    const r = await fillApplication(page, { url: 'http://test.local/job', bank: {}, dryRun: true, diagnose: async () => ({ action: 'stop', reason: 'x' }),
      onJobPage: async () => { await page.setContent("<p>The page you are looking for doesn't exist.</p>"); throw new Error('locator.click: Target crashed'); } });
    assert.equal(r.status, 'closed', r.reason);
  } finally { await page.close(); }
});
