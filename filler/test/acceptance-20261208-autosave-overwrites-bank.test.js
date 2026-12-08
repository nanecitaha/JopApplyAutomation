// Acceptance tests for work item 20261208-autosave-overwrites-bank (bug fix).
// The owner's State answer changed from "CA" to "Cà Mau": the filler picked "Cà Mau" for the saved answer "CA",
// reported it as a plain "filled", and the auto-save on Submit wrote "Cà Mau" over the bank entry.
//
// Built from the Playwright reproduction in work/20261208-autosave-overwrites-bank/intent.md. The real
// filler/lib/match.js and filler/content.js run in a real browser page. Only what a test can't reach is faked:
// Chrome's extension APIs (chrome.storage holding the answer bank, and chrome.runtime carrying messages to the
// background page). Nothing in the filler itself is replaced.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');

const EXT = path.join(__dirname, '..');

// The State list from the bug report: no option is the saved answer "CA" word for word.
const FORM = `<form><label for="st">State</label><select id="st"><option value="">Select</option><option>Alabama</option>`
  + `<option>California</option><option>Cà Mau</option><option>Cao Bằng</option></select>`
  + `<button type="button">Submit</button></form>`;

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { if (browser) await browser.close(); });

async function openForm() {
  const p = await browser.newPage();
  await p.setContent(FORM);
  await p.evaluate(() => {
    window.sent = []; let listener;
    const bank = { entries: { state: { id: 'state', q: 'State', aliases: ['state'], notAliases: [], answer: 'CA', hints: [], verify: false } } };
    // Fake Chrome extension APIs: the test runs the content script in a plain page, not inside the extension.
    window.chrome = { storage: { local: { get: async () => ({ bank }), set: async () => {} } },
      runtime: { sendMessage: (m) => { window.sent.push(m); return Promise.resolve(); }, onMessage: { addListener: (f) => { listener = f; } } } };
    window.callContent = (msg) => new Promise((res) => listener({ target: 'content', ...msg }, {}, res));
  });
  await p.addScriptTag({ path: path.join(EXT, 'lib', 'match.js') });
  await p.addScriptTag({ path: path.join(EXT, 'content.js') });
  return p;
}

const fill = p => p.evaluate(() => window.callContent({ type: 'fill', threshold: 0.6 }));
const savedOnSubmit = p => p.evaluate(() => window.sent.filter(m => m.type === 'saveItems').flatMap(m => m.items)
  .map(i => ({ question: i.question, answer: i.answer, entryId: i.entryId })));
async function clickSubmit(p) { await p.click('button'); await p.waitForTimeout(200); }

test('test_ac1_submit_does_not_overwrite_saved_state', async () => {
  const p = await openForm();
  try {
    await fill(p);
    const shown = await p.$eval('#st', s => s.value);
    await clickSubmit(p);
    const sent = await savedOnSubmit(p);
    const bad = sent.filter(i => (i.entryId === 'state' || i.question === 'State') && i.answer !== 'CA');
    assert.deepStrictEqual(bad, [], `page showed "${shown}" after fill; Submit sent to the answer bank: ${JSON.stringify(sent)}`);
    // The panel's Save button uses the same list ("save" message); it must not offer the filler's pick either.
    const viaSave = (await p.evaluate(() => window.callContent({ type: 'save' }))).items
      .filter(i => (i.entryId === 'state' || i.question === 'State') && i.answer !== 'CA');
    assert.deepStrictEqual(viaSave.map(i => ({ question: i.question, answer: i.answer, entryId: i.entryId })), [],
      'Save would write the filler\'s own pick over the saved answer "CA"');
  } finally { await p.close(); }
});

test('test_ac2_fill_not_reported_as_plain_filled', async () => {
  const p = await openForm();
  try {
    const r = await fill(p);
    const st = (r.items || []).find(i => i.question === 'State');
    assert.ok(st, `fill reported no State item: ${JSON.stringify(r)}`);
    const shown = await p.$eval('#st', s => s.value);
    assert.notStrictEqual(st.status, 'filled',
      `State was filled with "${shown}" from the saved answer "CA" but reported as plain "filled"`);
  } finally { await p.close(); }
});

test('test_ac3_hand_picked_value_is_saved', async () => {
  const p = await openForm();
  try {
    await fill(p);
    await p.selectOption('#st', 'California'); // the person picks it by hand
    await clickSubmit(p);
    const sent = await savedOnSubmit(p);
    const st = sent.filter(i => i.question === 'State');
    assert.strictEqual(st.length, 1, `expected one State item on Submit, got ${JSON.stringify(sent)}`);
    assert.strictEqual(st[0].answer, 'California');
  } finally { await p.close(); }
});

test('test_ac4_match_checks_still_pass', () => {
  const out = execFileSync(process.execPath, [path.join(EXT, 'test-harness', 'match-tests.js')], { encoding: 'utf8' });
  const m = out.match(/All (\d+) checks passed\./);
  assert.ok(m, `match-tests.js did not report all checks passed:\n${out.slice(-2000)}`);
  assert.ok(Number(m[1]) >= 79, `only ${m[1]} checks ran, expected 79 or more`);
});
