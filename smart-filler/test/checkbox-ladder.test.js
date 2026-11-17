// Check boxes in the page-by-page filler (docs/no-stop-filler.md, step 4): a required box or group the bank doesn't
// answer word for word goes to the answer ladder (the AI) instead of stopping the run; an optional one stays empty.
// Every page is served by the test itself (no site, no server, no port); the data is made up.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { M } from '../src/answers.js';
import { fillApplication } from '../src/engine.js';

let browser;
before(async () => { browser = await chromium.launch({ headless: true, channel: 'chrome' }); });
after(async () => { await browser?.close(); });

const group = (id, label, options, required) => `<div data-automation-id="formField-${id}"><fieldset><legend>${label}${required ? ' *' : ''}</legend>
  ${options.map((o, i) => `<div><input id="${id}${i}" name="${id}${i}" type="checkbox"${required ? ' aria-required="true"' : ''}><label for="${id}${i}">${o}</label></div>`).join('')}</fieldset></div>`;
const box = (id, label, required) => `<div data-automation-id="formField-${id}"><input id="${id}" type="checkbox"${required ? ' required' : ''}><label for="${id}">${label}${required ? ' *' : ''}</label></div>`;

async function run(fields, ai) {
  const page = await browser.newPage();
  try {
    await page.route('http://test.local/**', (r) => r.fulfill({ contentType: 'text/html', body: r.request().url().endsWith('/review')
      ? '<!doctype html><div data-automation-id=progressBarActiveStep><label>step 2 of 2</label><label>Review</label></div><form onsubmit="return false"><button type=button>Submit</button></form>'
      : `<!doctype html><meta charset=utf-8><div data-automation-id=progressBarActiveStep><label>step 1 of 2</label><label>Apply</label></div><form onsubmit="return false">${fields}
        <button type=button onclick="sessionStorage.ticked=JSON.stringify([...document.querySelectorAll('input:checked')].map((x) => x.id));location.href='/review'">Next</button></form>` }));
    const asked = [];
    const r = await fillApplication(page, { url: 'http://test.local/form', bank: M.seedBank().entries, ai: async (qs) => { asked.push(...qs); return ai(qs); } });
    const ticked = JSON.parse(await page.evaluate(() => sessionStorage.ticked || 'null'));
    return { r, asked, ticked, rows: r.pages.flatMap((p) => p.fields) };
  } finally { await page.close(); }
}

test('a required group of boxes is answered by the ladder and its options are ticked', async () => {
  const { r, asked, ticked } = await run(group('shift', 'Which shifts can you work?', ['Day', 'Night', 'Weekend'], true) + box('opt', 'Send me job alerts', false),
    (qs) => Object.fromEntries(qs.map((q) => [q.id, { status: 'answered', answer: q.options.length > 1 ? 'Day; Weekend' : 'Yes', source: 'ai' }])));
  assert.deepEqual(asked.map((q) => [q.question, q.kind]), [['Which shifts can you work?', 'checkgroup']], JSON.stringify(asked));
  assert.deepEqual(ticked, ['shift0', 'shift2'], r.reason);
  assert.equal(r.status, 'ready', r.reason);
});

test('a required box the bank answers only loosely goes to the ladder; an optional one is left', async () => {
  const { r, asked, ticked, rows } = await run(box('avail', 'I can start within 30 days', true) + box('news', 'Subscribe to our newsletter', false),
    (qs) => Object.fromEntries(qs.map((q) => [q.id, { status: 'answered', answer: 'Yes', source: 'default' }])));
  assert.deepEqual(asked.map((q) => [q.question, q.kind]), [['I can start within 30 days', 'check1']], JSON.stringify(asked));
  assert.deepEqual(ticked, ['avail'], r.reason);
  assert.equal(rows.find((f) => f.question === 'I can start within 30 days').source, 'default');
  assert.equal(rows.find((f) => /newsletter/.test(f.question)).status, 'left');
});
