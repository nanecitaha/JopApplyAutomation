// Step 5: the run report says, for each blocked field, what recovery did: its blocker code, whether the AI could be
// asked (and why not), each attempt (action, accepted or refused and why, kept or not), and how it ended. A field that
// still needs the person says what to do. Small pages, no real site.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { M } from '../src/answers.js';
import { fillApplication } from '../src/engine.js';

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

function bank(extra = {}) {
  const b = M.seedBank().entries;
  for (const [q, answer] of Object.entries(extra)) b[`t_${q}`] = { id: `t_${q}`, q, aliases: [M.normalize(q)], notAliases: [], answer, hints: [], verify: false, options: [], uses: 1 };
  return b;
}
// A form page with a step bar, Next to a Review page.
async function run(fields, opts = {}) {
  const page = await browser.newPage();
  try {
    await page.route('http://test.local/**', (r) => r.fulfill({ contentType: 'text/html', body: r.request().url().endsWith('/review')
      ? '<!doctype html><div data-automation-id=progressBarActiveStep><label>step 2 of 2</label><label>Review</label></div><form onsubmit="return false"><button type=button onclick="sessionStorage.submitted=1">Submit</button></form>'
      : `<!doctype html><meta charset=utf-8><div data-automation-id=progressBarActiveStep><label>step 1 of 2</label><label>Questions</label></div>
        <form onsubmit="return false">${fields}<button type=button onclick="sessionStorage.next=1;location.href='/review'">Next</button></form>` }));
    const r = await fillApplication(page, { url: 'http://test.local/form', bank: bank(), ...opts });
    return r;
  } finally { await page.close(); }
}
const entry = (r, q) => r.recovery.find((e) => e.question === q);

test('an ineligible blocker: never sent to the AI, with the reason, and what you need to do', async () => {
  let asked = 0;
  const r = await run('<label for=ssn>Social Security Number *</label><input id=ssn required>',
    { repair: async () => { asked++; return { action: 'stop', target: '', value: '', reason: '' }; } });
  assert.equal(asked, 0);
  assert.equal(r.status, 'needs_human', r.reason);
  const e = entry(r, 'Social Security Number');
  assert.equal(e.blocker.code, 'required_empty');
  assert.equal(e.eligible, false);
  assert.match(e.ineligible, /private ID field/);
  assert.deepEqual(e.attempts, []);
  assert.equal(e.status, 'needs_you');
  assert.match(e.todo, /Fill in "Social Security Number".*Not sent to the AI: a private ID field/);
  assert.deepEqual(r.needsYou.map((n) => n.question), ['Social Security Number']);
});

// The page holds the saved answer and the site still flags it, so the repair is asked. (A page holding another answer
// than the saved one stops before any repair: the "conflict" tests in choices.test.js and repair-actions.test.js.)
test('a refused repair: the proposed action, refused with the reason, and the field needs you', async () => {
  const b = bank();
  b.veteran.answer = 'Decline to self-identify';
  const r = await run(`<div data-automation-id="formField-veteran"><label for=vet>Veteran status</label>
    <select id=vet><option value="">Select One</option><option>I am a protected veteran</option><option>I am not a protected veteran</option>
    <option>I do not wish to answer</option></select><p data-automation-id=inputAlert>Please choose again.</p></div>
    <script>document.getElementById('vet').value = 'I do not wish to answer';</script>`,
  { bank: b, repair: async (p) => ({ action: 'select', target: p.target, value: 'I am not a protected veteran', reason: 'likely' }) });
  const e = entry(r, 'Veteran status');
  assert.equal(e.blocker.code, 'field_error');
  assert.equal(e.eligible, true);
  assert.equal(e.attempts.length, 1);
  assert.deepEqual([e.attempts[0].action, e.attempts[0].verdict, e.attempts[0].verified], ['select', 'refused', false]);
  assert.match(e.attempts[0].reason, /only your saved answer/);
  assert.equal(e.status, 'needs_you');
  assert.match(e.todo, /Fix "Veteran status".*The AI's fix was refused/);
});

test('an accepted repair the page did not keep: verified false, and the field needs you', async () => {
  const r = await run(`<label for=badge>Badge Number *</label><input id=badge required>
    <script>document.getElementById('badge').addEventListener('blur', (e) => setTimeout(() => { e.target.value = ''; }, 30));</script>`,
  { bank: bank({ 'Badge Number': '12345' }), repair: async (p) => ({ action: 'fill', target: p.target, value: '12345', reason: 'same' }) });
  assert.equal(r.status, 'needs_human', r.reason);
  const e = entry(r, 'Badge Number');
  assert.equal(e.eligible, true);
  const a = e.attempts[0];
  assert.deepEqual([a.action, a.value, a.verdict, a.verified], ['fill', '12345', 'accepted', false]);
  assert.match(a.reason, /did not keep/);
  assert.equal(e.status, 'needs_you');
  assert.match(e.todo, /didn't stay/);
});

test('a repair that clears its blocker: resolved, with its attempt kept, and nothing needs you', async () => {
  const r = await run(`<div data-automation-id="formField-amt"><label for=amt>Amount</label>
    <input id=amt value="12x" aria-invalid=true aria-describedby=amt-err><p id=amt-err data-automation-id=inputAlert>Enter numbers only.</p></div>
    <script>document.getElementById('amt').addEventListener('input', (e) => { if (/^\\d+$/.test(e.target.value)) { e.target.removeAttribute('aria-invalid'); document.getElementById('amt-err').remove(); } });</script>`,
  { bank: bank({ Amount: '12' }), repair: async (p) => ({ action: 'fill', target: p.target, value: '12', reason: 'digits' }) });
  assert.equal(r.status, 'ready', r.reason);
  const e = entry(r, 'Amount');
  assert.equal(e.blocker.code, 'invalid');
  assert.equal(e.status, 'resolved');
  assert.deepEqual([e.attempts[0].verdict, e.attempts[0].verified], ['accepted', true]);
  assert.deepEqual(r.needsYou, []);
});

test('repeated fields are told apart by their job box, and the report holds no page HTML or prompt', async () => {
  const r = await run(`<h3>Work Experience 1</h3><label for=t1>Job Title</label><input id=t1 value="Engineer">
    <h3>Work Experience 2</h3><div data-automation-id="formField-t2"><label for=t2>Job Title</label><input id=t2 value="Engineer!!" aria-invalid=true>
    <p data-automation-id=inputAlert>Letters only.</p></div>`);
  const titles = r.recovery.filter((e) => e.question === 'Job Title');
  assert.deepEqual(titles.map((e) => [e.entry, e.status]), [['Work Experience 2', 'needs_you']]);
  assert.match(titles[0].ineligible, /AI repair is off/);
  assert.match(r.needsYou[0].todo, /"Job Title" \(Work Experience 2\)/);
  const text = JSON.stringify(r.recovery);
  assert.ok(!/<input|<div|aria-|"original"|"history"|"constraints"/.test(text), text);
});

test('a later attempt that works: resolved, and the earlier attempt stays in its history', async () => {
  // The site checks on Next: at least 110000. The first repair (101000) is kept by the page but refused on Next;
  // the second (115000) goes through.
  const b = bank();
  b.salary.answer = '$101,000-$120,000';
  const tries = ['101000', '115000'];
  const r = await run(`<label for=sal>What are your salary expectations?</label><input id=sal aria-describedby=sal-err><p id=sal-err role=alert></p>
    <script>document.querySelector('form').addEventListener('click', (e) => { if (e.target.textContent === 'Next' && !(/^\\d+$/.test(sal.value) && Number(sal.value) >= 110000)) {
      e.stopImmediatePropagation(); sal.setAttribute('aria-invalid', 'true'); document.getElementById('sal-err').textContent = 'Enter a whole number of at least 110000.'; } }, true);</script>`,
  { bank: b, repair: async (p) => ({ action: 'fill', target: p.target, value: tries.shift(), reason: 'one number' }) });
  assert.equal(r.status, 'ready', r.reason);
  const e = entry(r, 'What are your salary expectations?');
  assert.equal(e.status, 'resolved');
  assert.deepEqual(e.attempts.map((a) => [a.value, a.verdict, a.verified]), [['101000', 'accepted', true], ['115000', 'accepted', true]]);
  assert.deepEqual(r.needsYou, []);
});

// ---- Regressions from Codex's review of 6702196.

test('two required fields with the same label are two entries, and both need you', async () => {
  const r = await run('<label for=r1>Reference *</label><input id=r1 required><label for=r2>Reference *</label><input id=r2 required>');
  assert.equal(r.status, 'needs_human', r.reason);
  assert.deepEqual(r.blockers.map((b) => [b.code, b.position, b.of]), [['required_empty', 1, 2], ['required_empty', 2, 2]]);
  assert.deepEqual(r.needsYou.map((n) => [n.question, n.position]), [['Reference', 1], ['Reference', 2]]);
  assert.match(r.needsYou[1].todo, /"Reference" \(2 of 2\)/);
});

test('a refused AI reply leaves no trace of its content in the recovery report, the pages report, or the log', async () => {
  const b = bank();
  b.veteran.answer = 'Decline to self-identify';
  const log = [];
  const poison = '<input type="password" name="pw" value="hunter2-secret">';
  const r = await run(`<div data-automation-id="formField-veteran"><label for=vet>Veteran status</label>
    <select id=vet><option value="">Select One</option><option>I am a protected veteran</option><option>I do not wish to answer</option></select>
    <p data-automation-id=inputAlert>Please choose again.</p></div><script>document.getElementById('vet').value = 'I do not wish to answer';</script>`,
  { bank: b, log: (t) => log.push(t), repair: async (p) => ({ action: 'select', target: p.target, value: poison, reason: poison }) });
  const e = entry(r, 'Veteran status');
  assert.deepEqual([e.attempts[0].action, e.attempts[0].verdict], ['select', 'refused']);
  assert.ok(!('value' in e.attempts[0]));
  const everything = JSON.stringify(r) + log.join('\n');
  assert.ok(!/hunter2|<input|password/.test(everything), everything.slice(0, 2000));
  // And an action name that isn't one is reported as "other", not echoed.
  const r2 = await run(`<div data-automation-id="formField-veteran"><label for=vet>Veteran status</label>
    <select id=vet><option value="">Select One</option><option>I am a protected veteran</option><option>I do not wish to answer</option></select>
    <p data-automation-id=inputAlert>Please choose again.</p></div><script>document.getElementById('vet').value = 'I do not wish to answer';</script>`,
  { bank: b, repair: async (p) => ({ action: poison, target: p.target, value: 'x', reason: '' }) });
  assert.equal(entry(r2, 'Veteran status').attempts[0].action, 'other');
  assert.ok(!/hunter2|<input/.test(JSON.stringify(r2)));
});

// ---- Regressions from Codex's review of 9b560b2.

test('two same-label fields that need the same repair are both repaired: history is per field', async () => {
  const fields = [1, 2].map((n) => `<div data-automation-id="formField-r${n}"><label for=r${n}>Reference</label>
    <input id=r${n} value="x2" aria-invalid=true aria-describedby=r${n}-err><p id=r${n}-err data-automation-id=inputAlert>Numbers only.</p></div>
    <script>document.getElementById('r${n}').addEventListener('input', (e) => { if (/^\\d+$/.test(e.target.value)) { e.target.removeAttribute('aria-invalid'); document.getElementById('r${n}-err').remove(); } });</script>`).join('');
  let calls = 0;
  const r = await run(fields, { bank: bank({ Reference: '2' }), repair: async (p) => { calls++; return { action: 'fill', target: p.target, value: '2', reason: 'digits' }; } });
  assert.equal(calls, 2);
  assert.equal(r.status, 'ready', r.reason);
  const refs = r.recovery.filter((e) => e.question === 'Reference');
  assert.deepEqual(refs.map((e) => [e.position, e.status, e.attempts.map((a) => a.verdict).join()]), [[1, 'resolved', 'accepted'], [2, 'resolved', 'accepted']]);
});

test('an AI service error: a fixed message in the log and the report, never the service\'s own text', async () => {
  const log = [];
  const r = await run(`<div data-automation-id="formField-amt"><label for=amt>Amount</label>
    <input id=amt value="12x" aria-invalid=true><p data-automation-id=inputAlert>Enter numbers only.</p></div>`,
  { bank: bank({ Amount: '12' }), log: (t) => log.push(t), repair: async () => { throw new Error('MARKER-7731 upstream said: key sk-test-123 rejected'); } });
  const e = entry(r, 'Amount');
  assert.deepEqual([e.attempts[0].verdict, e.attempts[0].reason], ['unavailable', 'the AI service did not answer']);
  const everything = JSON.stringify(r) + log.join('\n');
  assert.ok(!/MARKER-7731|sk-test|upstream/.test(everything), everything.slice(0, 1500));
  assert.ok(log.some((t) => /Repair unavailable: Amount: the AI service did not answer/.test(t)), log.join('\n'));
});
