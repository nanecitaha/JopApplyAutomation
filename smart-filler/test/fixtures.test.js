// Saved real pages (cut to the field under test, personal data removed): the page reader and the bank must see these
// as the site drew them. Behavior a saved page can't show (late ticks, redraws, search lists) is tested on the mock
// Workday and the small pages in verify.test.js.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { M, bankAnswer } from '../src/answers.js';
import { readPage } from '../src/page.js';
import { fillApplication } from '../src/engine.js';
import { fieldEvidence } from '../src/recovery.js';

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const ETHNICITY = 'Please select the ethnicity (or ethnicities) which most accurately describe(s) how you identify yourself.';

test('Alkami ethnicity (saved page): the group\'s own question, required, and its seven choices', async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(fixture('alkami-ethnicity.html'));
    const { fields } = await page.evaluate(readPage);
    const group = fields.filter((f) => f.kind === 'checkgroup');
    assert.equal(group.length, 1, JSON.stringify(fields.map((f) => [f.kind, f.question])));
    const [g] = group;
    assert.equal(g.question, ETHNICITY);
    assert.equal(g.required, true);
    assert.equal(g.options.length, 7);
    assert.ok(g.options.includes('I do not wish to answer. (United States of America)'), g.options.join(' | '));
    // No single box reads as a question of its own: the options belong to the group.
    assert.equal(fields.filter((f) => f.kind === 'checkbox').length, 0);
    // The saved decline answer is found for this wording.
    const a = bankAnswer(g, M.seedBank().entries);
    assert.ok(a && !a.skip && /decline/i.test(a.answer), JSON.stringify(a));
  } finally { await page.close(); }
});

test('Alkami ethnicity (saved page): the filler ticks "I do not wish to answer" and nothing else', async () => {
  const page = await browser.newPage();
  try {
    await page.route('http://test.local/**', (r) => r.fulfill({ contentType: 'text/html', body: fixture('alkami-ethnicity.html') }));
    const r = await fillApplication(page, { url: 'http://test.local/form', bank: M.seedBank().entries, dryRun: true });
    const row = r.pages.flatMap((p) => p.fields).find((f) => f.question === ETHNICITY);
    assert.equal(row?.status, 'filled', JSON.stringify(r));
    const ticked = await page.evaluate(() => [...document.querySelectorAll('input[type=checkbox]:checked')]
      .map((i) => document.querySelector(`label[for="${i.id}"]`).textContent));
    assert.deepEqual(ticked, ['I do not wish to answer. (United States of America)']);
    assert.equal(r.status, 'dry_run', r.reason);
  } finally { await page.close(); }
});

test('College Board salary (saved page): the site\'s "too large" error belongs to the salary field', async () => {
  // Whether a repaired value then survives to Review is the interactive test in verify.test.js.
  const page = await browser.newPage();
  try {
    await page.setContent(fixture('collegeboard-salary.html'));
    const { fields } = await page.evaluate(readPage);
    assert.equal(fields.length, 1, JSON.stringify(fields.map((f) => [f.kind, f.question])));
    const [salary] = fields;
    assert.equal(salary.kind, 'text');
    assert.equal(salary.question, 'What are your salary expectations?');
    assert.equal(salary.required, false);
    assert.equal(salary.value, '123456789012');
    assert.equal(salary.invalid, true, 'the page marks it invalid, so repair picks it');
    const evidence = await page.locator(`[data-sf="${salary.id}"]`).evaluate(fieldEvidence);
    assert.match(evidence.error, /The number entered is too large/);
    assert.equal(evidence.constraints['aria-invalid'], 'true');
  } finally { await page.close(); }
});
