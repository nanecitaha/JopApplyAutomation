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

const DISABILITY_OPTIONS = ['Yes, I have a disability, or have had one in the past',
  'No, I do not have a disability and have not had one in the past', 'I do not want to answer'];

test('Slate disability (saved page): one required group with its legend as the question, not three questions', async () => {
  // The run stopped with "required field(s) left for you: Yes, I have a disability…": each box was read as its own field.
  const page = await browser.newPage();
  try {
    await page.setContent(fixture('slate-disability.html'));
    const { fields } = await page.evaluate(readPage);
    assert.equal(fields.length, 1, JSON.stringify(fields.map((f) => [f.kind, f.question])));
    const [g] = fields;
    assert.equal(g.kind, 'checkgroup');
    assert.equal(g.question, 'Please check one of the boxes below:');
    assert.equal(g.required, true);
    assert.deepEqual(g.options, DISABILITY_OPTIONS);
  } finally { await page.close(); }
});

test('Slate disability (saved page): the box saved as Yes is ticked, and only that one', async () => {
  // Saved box by box, the way the extension saves Workday's disability boxes. The test answer is the decline box,
  // not the owner's.
  const bank = M.seedBank().entries;
  const decline = 'I do not want to answer';
  bank.t_decline_box = { id: 't_decline_box', q: decline, aliases: [M.normalize(decline)], notAliases: [], answer: 'Yes', hints: [], verify: false, options: [], uses: 1 };
  const page = await browser.newPage();
  try {
    await page.route('http://test.local/**', (r) => r.fulfill({ contentType: 'text/html', body: fixture('slate-disability.html') }));
    const r = await fillApplication(page, { url: 'http://test.local/form', bank, dryRun: true });
    const ticked = await page.evaluate(() => [...document.querySelectorAll('input[type=checkbox]:checked')]
      .map((i) => document.querySelector(`label[for="${i.id}"]`).textContent));
    assert.deepEqual(ticked, ['I do not want to answer'], JSON.stringify(r.pages));
    assert.equal(r.status, 'dry_run', r.reason);
  } finally { await page.close(); }
});

test('WEX My Experience (saved page): Skills is an empty search list, Field of Study already shows its choice', async () => {
  // What the engine decides from this: fill Skills from experience.json, and keep the Field of Study choice instead of
  // typing a second one. The search itself and option picking are the mock Workday tests.
  const page = await browser.newPage();
  try {
    await page.setContent(fixture('wex-skills-field-of-study.html'));
    const { fields } = await page.evaluate(readPage);
    assert.deepEqual(fields.map((f) => [f.kind, f.question, f.value, f.required]), [
      ['multiselect', 'Type to Add Skills', '', false],
      ['multiselect', 'Field of Study', 'Mathematics', false],
    ]);
  } finally { await page.close(); }
});
