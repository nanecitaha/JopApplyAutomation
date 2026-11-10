// Every fill is checked against what the page then holds. Small pages that misbehave on purpose: a box that wipes the
// first value (a redraw), one that never keeps a value, an upload that never shows the file. No real site is opened.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { M } from '../src/answers.js';
import { fillApplication, holds } from '../src/engine.js';

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

const resume = join(mkdtempSync(join(tmpdir(), 'sf-')), 'Testy_Resume.pdf');
writeFileSync(resume, '%PDF-1.4 test');

function bank() {
  const b = M.seedBank().entries;
  b.first_name.answer = 'Testy';
  b.last_name.answer = 'Tester';
  b.city.answer = 'Springfield';
  return b;
}

// One form page (the last one: Submit, so the filler stops there) with the given fields.
async function fill(fields, opts = {}) {
  const page = await browser.newPage();
  try {
    await page.route('http://test.local/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset=utf-8>
      <h2>Apply</h2><form onsubmit="return false">${fields}<button type=button>Submit</button></form>` }));
    const r = await fillApplication(page, { url: 'http://test.local/form', bank: bank(), resume, ...opts });
    const rows = r.pages.flatMap((p) => p.fields);
    const values = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('input[id]')].map((i) => [i.id, i.value])));
    return { r, rows, values };
  } finally { await page.close(); }
}

const row = (rows, q) => rows.find((f) => f.question === q);

test('a value the page wipes once (a redraw) is put in again, and counts as filled', async () => {
  const { rows, values } = await fill(`<label for=first>First Name *</label><input id=first required>
    <script>let wiped = false; document.getElementById('first').addEventListener('blur', (e) => { if (!wiped) { wiped = true; setTimeout(() => { e.target.value = ''; }, 50); } });</script>
    <label for=last>Last Name *</label><input id=last required>`);
  assert.equal(values.first, 'Testy');
  assert.equal(row(rows, 'First Name').status, 'filled');
});

test("a value the page never keeps counts as failed, not filled", async () => {
  const { r, rows, values } = await fill(`<label for=city>City *</label><input id=city required>
    <script>document.getElementById('city').addEventListener('blur', (e) => setTimeout(() => { e.target.value = ''; }, 50));</script>`);
  assert.equal(values.city, '');
  assert.equal(row(rows, 'City').status, 'failed');
  assert.equal(r.status, 'needs_human');
  assert.match(r.reason, /City/);
});

test('a resume that never shows up in the upload box counts as failed', async () => {
  const { rows } = await fill(`<div data-automation-id="formField-resume"><label>Resume *</label><input type=file id=cv aria-required=true
    onchange="this.value=''"><div id=files></div></div>`);
  const up = rows.find((f) => f.source === 'resume');
  assert.equal(up.status, 'failed');
  assert.match(up.reason, /did not show up/);
});

test('a resume that shows up in the upload box counts as filled', async () => {
  const { rows } = await fill(`<div data-automation-id="formField-resume"><label>Resume *</label><input type=file id=cv aria-required=true
    onchange="document.getElementById('files').innerHTML='<div data-automation-id=file-upload-item>'+this.files[0].name+'</div>'"><div id=files></div></div>`);
  assert.equal(rows.find((f) => f.source === 'resume').status, 'filled');
});

test('what counts as the page holding the answer', () => {
  // Text: same words; a phone number in the site's own format; text cut at the box's limit.
  assert.ok(holds('text', 'Testy', 'testy'));
  assert.ok(holds('text', '(555) 555-0123', '5555550123'));
  assert.ok(holds('text', '+1 555 555 0123', '(555) 555-0123'));
  assert.ok(holds('textarea', 'I build .NET services like the ones this', 'I build .NET services like the ones this team runs.'));
  assert.ok(!holds('text', '', 'Testy'));
  assert.ok(!holds('text', 'Test', 'Testy'));
  assert.ok(!holds('text', '555', '5555550123'));
  // Dates: the same numbers in order, leading zeros or not; a month-year answer in a full date box.
  assert.ok(holds('date', '11/9/2026', '11/09/2026'));
  assert.ok(holds('date', '07/2023', '07/2023'));
  assert.ok(!holds('date', '', '07/2023'));
  assert.ok(!holds('date', '08/2023', '07/2023'));
  // Choices: something is now chosen that wasn't, or what is chosen is the answer.
  assert.ok(holds('listbox', 'Mobile', 'Mobile', [], [], ''));
  assert.ok(holds('listbox', 'Mobile', 'Mobile', [], [], 'Mobile'));
  assert.ok(!holds('listbox', '', 'Mobile'));
  assert.ok(!holds('listbox', 'Home', 'Mobile', [], [], 'Home'));
  assert.ok(holds('checkgroup', 'I do not wish to answer.', "I don't wish to answer", ['not wish'], [], ''));
  // Boxes: ticked when the answer is yes.
  assert.ok(holds('checkbox', 'on', 'Yes'));
  assert.ok(!holds('checkbox', '', 'Yes'));
  assert.ok(holds('checkbox', '', 'No'));
});
