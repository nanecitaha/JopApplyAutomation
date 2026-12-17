// Acceptance test for work item 20261214-never-save-ai-answers, AC-7. It re-checks existing behaviour, so it passes
// before the change too: an AI-filled field you didn't change is never sent to the answer bank on Next or Submit.
// The real filler/lib/match.js and filler/content.js run in a real browser page. Only Chrome's extension APIs are
// faked, because the script runs in a plain page: chrome.storage (an empty bank) and chrome.runtime (messages).
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { chromium } = require('playwright');

const EXT = path.join(__dirname, '..');
const FORM = `<form>
  <label for="why">Why this team?</label><textarea id="why"></textarea>
  <label for="shift">Preferred shift</label><select id="shift"><option value="">Select</option><option>Day</option><option>Night</option></select>
  <label for="tool">Favourite tool</label><input id="tool" type="text">
  <button type="button">Next</button><button type="button">Submit</button></form>`;
const FILLED = [['Why this team?', 'AI words', 'ai'], ['Preferred shift', 'Day', 'default'], ['Favourite tool', 'Playwright', 'ai_generic']];

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { if (browser) await browser.close(); });

async function aiFilledForm() {
  const p = await browser.newPage();
  await p.setContent(FORM);
  await p.evaluate(() => {
    window.sent = []; let listener;
    window.chrome = { storage: { local: { get: async () => ({ bank: { entries: {} } }), set: async () => {} } },
      runtime: { sendMessage: (m) => { window.sent.push(m); return Promise.resolve(); }, onMessage: { addListener: (f) => { listener = f; } } } };
    window.callContent = (msg) => new Promise((res) => listener({ target: 'content', ...msg }, {}, res));
  });
  await p.addScriptTag({ path: path.join(EXT, 'lib', 'match.js') });
  await p.addScriptTag({ path: path.join(EXT, 'content.js') });
  await p.evaluate(() => window.callContent({ type: 'fill', threshold: 0.6 }));
  const { items } = await p.evaluate(() => window.callContent({ type: 'state' }));
  for (const [question, answer, source] of FILLED) {
    const field = items.find((i) => i.question === question);
    assert.ok(field, `the form has ${question}: ${JSON.stringify(items)}`);
    const r = await p.evaluate((m) => window.callContent(m), { type: 'fillAi', fid: field.fid, answer, source });
    assert.equal(r.ok, true, `${question} was filled`);
  }
  return p;
}
const sent = (p) => p.evaluate(() => window.sent.filter((m) => m.type === 'saveItems').flatMap((m) => m.items).map((i) => [i.question, i.answer]));

for (const button of ['Next', 'Submit']) {
  test(`test_ac7_unchanged_ai_fields_are_not_saved_on_${button.toLowerCase()}`, async () => {
    const p = await aiFilledForm();
    try {
      await p.selectOption('#shift', 'Night'); // changed by hand, so this one is the person's; it also proves saving runs
      await p.getByRole('button', { name: button }).click();
      await p.waitForTimeout(200);
      assert.deepEqual(await sent(p), [['Preferred shift', 'Night']]);
    } finally { await p.close(); }
  });
}
