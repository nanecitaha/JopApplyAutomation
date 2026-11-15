// Every fill is checked against what the page then holds. Small pages that misbehave on purpose: a box that wipes the
// first value (a redraw), one that never keeps a value, an upload that never shows the file. No real site is opened.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { M } from '../src/answers.js';
import { fillApplication, holds, withoutDialCode } from '../src/engine.js';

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
  const add = (id, q, answer) => { b[id] = { id, q, aliases: [M.normalize(q)], notAliases: [], answer, hints: [], verify: false, options: [], uses: 1 }; };
  add('t_country', 'Country', 'United States of America');
  return b;
}

// One form page with the given fields: the last one (Submit) unless next is set (a Next button, then a Review page).
// Records whether Submit or Next was clicked.
async function fill(fields, opts = {}, { next = false } = {}) {
  const page = await browser.newPage();
  try {
    await page.route('http://test.local/**', (r) => r.fulfill({ contentType: 'text/html', body: r.request().url().endsWith('/review')
      ? '<!doctype html><h2>Review</h2><button type=button onclick="window.__submitted=true">Submit</button>'
      : `<!doctype html><meta charset=utf-8><h2>Apply</h2><form onsubmit="return false">${fields}${next
        ? '<button type=button onclick="sessionStorage.next=1;location.href=\'/review\'">Next</button>'
        : '<button type=button onclick="sessionStorage.submitted=1">Submit</button>'}</form>` }));
    const r = await fillApplication(page, { url: 'http://test.local/form', bank: bank(), resume, ...opts });
    const rows = r.pages.flatMap((p) => p.fields);
    const values = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('input[id]')].map((i) => [i.id, i.value])));
    const clicked = await page.evaluate(() => ({ submitted: !!sessionStorage.submitted || !!window.__submitted, next: !!sessionStorage.next }));
    return { r, rows, values, clicked };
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
  assert.match(up.reason, /never listed/);
});

test('a resume the file box holds but the site never lists counts as failed (chosen is not uploaded)', async () => {
  const { rows } = await fill(`<div data-automation-id="formField-resume"><label>Resume *</label><input type=file id=cv aria-required=true><div id=files></div></div>`);
  const up = rows.find((f) => f.source === 'resume');
  assert.equal(up.status, 'failed');
  assert.match(up.reason, /never listed/);
});

test('a resume the site refuses counts as failed, with the site\'s reason', async () => {
  const { rows } = await fill(`<div data-automation-id="formField-resume"><label>Resume *</label><input type=file id=cv aria-required=true
    onchange="document.getElementById('files').innerHTML='<div role=alert>Upload failed: file type not supported</div>'"><div id=files></div></div>`);
  const up = rows.find((f) => f.source === 'resume');
  assert.equal(up.status, 'failed');
  assert.match(up.reason, /not supported/);
});

test('a value the site swaps for another (Springfield to Wrongville) fails and stops the run before Next', async () => {
  const { r, rows, values } = await fill(`<label for=city>City</label><input id=city>
    <script>document.getElementById('city').addEventListener('blur', (e) => setTimeout(() => { e.target.value = 'Wrongville'; }, 50));</script>`);
  assert.equal(values.city, '', 'the wrong value is cleared before the run stops');
  assert.equal(row(rows, 'City').status, 'failed');
  assert.equal(r.status, 'needs_human');
  assert.match(r.reason, /City \(shows "Wrongville"\)/);
});

test('a dropdown the site switches to another choice (Canada) fails and stops the run', async () => {
  const { r, rows } = await fill(`<label for=country>Country *</label><select id=country required><option value="">Select One</option><option>United States of America</option><option>Canada</option></select>
    <script>document.getElementById('country').addEventListener('change', (e) => setTimeout(() => { e.target.value = 'Canada'; }, 50));</script>`);
  assert.equal(row(rows, 'Country').status, 'failed');
  assert.equal(r.status, 'needs_human');
  assert.match(r.reason, /Country \(shows "Canada"\)/);
});

test('a field redrawn into two alike boxes is not counted as filled when neither holds the answer', async () => {
  const { rows } = await fill(`<div id=wrap><label for=city>City</label><input id=city></div>
    <script>document.getElementById('city').addEventListener('blur', () => setTimeout(() => {
      document.getElementById('wrap').innerHTML = '<label for=c1>City</label><input id=c1><label for=c2>City</label><input id=c2>'; }, 50));</script>`);
  assert.equal(row(rows, 'City').status, 'failed');
});

test('a resume that shows up in the upload box counts as filled', async () => {
  const { rows } = await fill(`<div data-automation-id="formField-resume"><label>Resume *</label><input type=file id=cv aria-required=true
    onchange="document.getElementById('files').innerHTML='<div data-automation-id=file-upload-item>'+this.files[0].name+'</div>'"><div id=files></div></div>`);
  assert.equal(rows.find((f) => f.source === 'resume').status, 'filled');
});

test('what counts as the page holding the answer', () => {
  const t = (value, answer, o = {}) => holds('text', value, answer, o);
  // Text: the same words, any case and spacing.
  assert.ok(t('Testy ', 'testy'));
  assert.ok(!t('', 'Testy') && !t('Test', 'Testy'));
  // A phone number in the site's own format, only in a phone field.
  assert.ok(t('(555) 555-0123', '5555550123', { question: 'Phone Number' }));
  assert.ok(t('+1 555 555 0123', '(555) 555-0123', { type: 'tel' }));
  assert.ok(t('(555) 555-0123', '+1 555 555 0123', { type: 'tel' }));
  // Another country's code is another number.
  assert.ok(!t('+44 555 555 0123', '+1 555 555 0123', { type: 'tel' }));
  assert.ok(!t('+44 555 555 0123', '(555) 555-0123', { type: 'tel' }));
  assert.ok(!t('(555) 555-0123', '5555550123', { question: 'Employee ID' }));
  assert.ok(!t('555', '5555550123', { question: 'Phone Number' }));
  // A plain number with separators is the same number; a range is not its digits run together.
  assert.ok(t('150,000', '150000'));
  assert.ok(!t('100200', '100-200') && !t('100-200', '100200'));
  // Cut text only counts when the box's own limit cut it.
  assert.ok(t('I build .NET services', 'I build .NET services like these.', { maxLength: 21 }));
  assert.ok(!t('I build .NET services', 'I build .NET services like these.'));
  assert.ok(!t('I build .NET', 'I build .NET services like these.', { maxLength: 21 }));
  // Dates: the same numbers in order, leading zeros or not.
  assert.ok(holds('date', '11/9/2026', '11/09/2026') && holds('date', '07/2023', '07/2023'));
  assert.ok(!holds('date', '', '07/2023') && !holds('date', '08/2023', '07/2023'));
  // Choices: what the field shows is the option the fill clicked; a changed choice is not enough.
  assert.ok(holds('listbox', 'Mobile', 'Mobile', { expect: { picked: ['Mobile'] } }));
  assert.ok(!holds('listbox', 'Home', 'Mobile', { expect: { picked: ['Mobile'] } }));
  assert.ok(!holds('listbox', 'Home', 'Mobile'));
  assert.ok(!holds('listbox', '', 'Mobile'));
  assert.ok(holds('checkgroup', 'I do not wish to answer.', "I don't wish to answer", { expect: { picked: ['I do not wish to answer.'] } }));
  // Every requested box in a group, not just one of them.
  assert.ok(!holds('checkgroup', 'Asian', 'Asian; White', { expect: { picked: ['Asian', 'White'] } }));
  // "How did you hear": a site that settles on another job site than the one clicked still holds a true answer.
  const heard = { alts: ['Other Job Board', 'Indeed', 'LinkedIn', 'Job Board'], listed: true, question: 'How Did You Hear About Us?' };
  assert.ok(holds('multiselect', 'Indeed', 'Other Job Board', { ...heard, expect: { picked: ['Job Board'] } }));
  assert.ok(!holds('multiselect', 'Friend or Family Member', 'Other Job Board', { ...heard, expect: { picked: ['Job Board'] } }));
  // Anywhere else, a different option than the one clicked is not kept, even when it says the answer too.
  assert.ok(!holds('multiselect', 'Indeed', 'Indeed', { alts: ['Indeed'], question: 'Source', expect: { picked: ['LinkedIn'] } }));
});

test('a phone number goes in without the code its own country-code box already shows', () => {
  const phone = { id: '224', kind: 'text', question: 'Phone Number' };
  const code = (value) => ({ id: '220', kind: 'multiselect', question: 'Country / Territory Phone Code', value });
  const us = [code('United States of America (+1)'), phone];
  assert.equal(withoutDialCode('+1 224-509-2130', phone, us), '224-509-2130');
  assert.equal(withoutDialCode('+12245092130', phone, us), '2245092130');
  assert.equal(withoutDialCode('+1 (224) 509-2130', phone, us), '(224) 509-2130');
  assert.equal(withoutDialCode('001 224 509 2130', phone, us), '224 509 2130');
  // No country-code box, an empty one, or another country's code: left as it is.
  assert.equal(withoutDialCode('+1 224-509-2130', phone, [phone]), '+1 224-509-2130');
  assert.equal(withoutDialCode('+1 224-509-2130', phone, [code(''), phone]), '+1 224-509-2130');
  assert.equal(withoutDialCode('+44 20 7946 0958', phone, us), '+44 20 7946 0958');
  assert.equal(withoutDialCode('+1 224-509-2130', phone, [code('Antigua and Barbuda (+1268)'), phone]), '+1 224-509-2130');
  assert.equal(withoutDialCode('224-509-2130', phone, us), '224-509-2130');
  // Only a phone number box: not the extension, not the code box itself, not another question.
  assert.equal(withoutDialCode('+1 22', { id: '9', kind: 'text', question: 'Phone Extension' }, us), '+1 22');
  assert.equal(withoutDialCode('+1 5', { id: '9', kind: 'text', question: 'Employee ID' }, us), '+1 5');
  assert.ok(holds('checkgroup', 'Asian; White', 'Asian; White', { expect: { picked: ['Asian', 'White'] } }));
  // Boxes: ticked for yes, unticked for no.
  assert.ok(holds('checkbox', 'on', 'Yes') && holds('checkbox', '', 'No'));
  assert.ok(!holds('checkbox', '', 'Yes') && !holds('checkbox', 'on', 'No'));
});

const failedUpload = `<div data-automation-id="formField-resume"><label>Resume *</label><input type=file id=cv aria-required=true><div id=files></div></div>`;

test('a failed required upload stops the run before Submit, even with --submit', async () => {
  const { r, clicked } = await fill(failedUpload, { submit: true });
  assert.equal(r.status, 'needs_human', r.reason);
  assert.match(r.reason, /Resume.*never listed/);
  assert.equal(clicked.submitted, false);
});

test('a failed required upload stops the run before Next', async () => {
  const { r, clicked } = await fill(failedUpload, {}, { next: true });
  assert.equal(r.status, 'needs_human', r.reason);
  assert.match(r.reason, /Resume/);
  assert.equal(clicked.next, false);
});

const twoWrongCities = `<div id=wrap><label for=city>City</label><input id=city></div>
  <script>document.getElementById('city').addEventListener('blur', () => setTimeout(() => {
    document.getElementById('wrap').innerHTML = '<label for=c1>City</label><input id=c1 value=Wrongville><label for=c2>City</label><input id=c2 value=Elsewhere>'; }, 50));</script>`;

test('a redraw into two alike boxes with wrong values stops the run before Submit', async () => {
  const { r, clicked } = await fill(twoWrongCities, { submit: true });
  assert.equal(r.status, 'needs_human', r.reason);
  assert.match(r.reason, /City/);
  assert.equal(clicked.submitted, false);
});

test('a redraw into two alike boxes with wrong values stops the run before Next', async () => {
  const { r, clicked } = await fill(twoWrongCities, {}, { next: true });
  assert.equal(r.status, 'needs_human', r.reason);
  assert.equal(clicked.next, false);
});

test('a failed optional field left empty does not stop the run', async () => {
  const { r } = await fill(`<label for=city>City</label><input id=city>
    <script>document.getElementById('city').addEventListener('blur', (e) => setTimeout(() => { e.target.value = ''; }, 50));</script>`);
  assert.equal(r.status, 'ready', r.reason);
});

test('two AI repairs, one fixed and one not: neither Next nor Submit is clicked', async () => {
  // First Name must be in capitals for the site; the site adds an X to Last Name, so its repair never takes.
  const page = await browser.newPage();
  try {
    await page.route('http://test.local/**', (r) => r.fulfill({ contentType: 'text/html', body: r.request().url().endsWith('/review')
      ? '<!doctype html><h2>Review</h2><button type=button onclick="sessionStorage.submitted=1">Submit</button>'
      : `<!doctype html><meta charset=utf-8><h2>Apply</h2><form onsubmit="return false">
        <label for=first>First Name *</label><input id=first required aria-describedby=e1><p id=e1 role=alert></p>
        <label for=last>Last Name *</label><input id=last required aria-describedby=e2><p id=e2 role=alert></p>
        <script>document.getElementById('last').addEventListener('blur', (e) => { if (e.target.value === 'TESTER') setTimeout(() => { e.target.value = 'TESTERX'; }, 50); });</script>
        <button type=button onclick="if (first.value !== 'TESTY') { first.setAttribute('aria-invalid','true'); last.setAttribute('aria-invalid','true'); e1.textContent='Use capitals.'; } else { sessionStorage.next=1; location.href='/review'; }">Next</button></form>` }));
    const r = await fillApplication(page, { url: 'http://test.local/form', bank: bank(), resume, submit: true,
      repair: async (p) => ({ action: 'set', target: p.target, value: /first/i.test(p.question) ? 'TESTY' : 'TESTER', reason: 'capitals' }) });
    const clicked = await page.evaluate(() => ({ next: !!sessionStorage.next, submitted: !!sessionStorage.submitted }));
    assert.equal(r.status, 'needs_human', r.reason);
    assert.match(r.reason, /Last Name/);
    assert.deepEqual(clicked, { next: false, submitted: false });
  } finally { await page.close(); }
});

test('a repair that holds is not repaired again in a later round (College Board salary)', async () => {
  // The box takes digits only, so the saved range never holds; the AI's 110000 does. Next then marks a different field
  // (Employee ID) invalid, which starts a second repair round: salary must stay out of it and keep 110000.
  const b = bank();
  b.salary.answer = '$101,000-$120,000';
  // Employee ID's repair adapts a saved answer too (a repair never invents one): "none" becomes the site's "NONE".
  b.t_emp = { id: 't_emp', q: 'Employee ID', aliases: [M.normalize('Employee ID')], notAliases: [], answer: 'none', hints: [], verify: false, options: [], uses: 1 };
  const asked = [];
  const page = await browser.newPage();
  try {
    await page.route('http://test.local/**', (r) => r.fulfill({ contentType: 'text/html', body: r.request().url().endsWith('/review')
      ? '<!doctype html><h2>Review</h2><button type=button onclick="sessionStorage.submitted=1">Submit</button>'
      : `<!doctype html><meta charset=utf-8><h2>Apply</h2><form onsubmit="return false">
        <label for=salary>What are your salary expectations?</label><input id=salary>
        <script>document.getElementById('salary').addEventListener('blur', (e) => { if (!/^\\d+$/.test(e.target.value)) setTimeout(() => { e.target.value = ''; }, 50); });</script>
        <label for=emp>Employee ID</label><input id=emp aria-describedby=e1><p id=e1 role=alert></p>
        <button type=button onclick="if (emp.value !== 'NONE') { emp.setAttribute('aria-invalid','true'); e1.textContent='Enter NONE if you have no ID.'; } else { sessionStorage.salary=salary.value; sessionStorage.next=1; location.href='/review'; }">Next</button></form>` }));
    const r = await fillApplication(page, { url: 'http://test.local/form', bank: b, resume,
      repair: async (p) => { asked.push(p.question); return { action: 'set', target: p.target, value: /salary/i.test(p.question) ? (asked.filter((q) => /salary/i.test(q)).length > 1 ? '101000' : '110000') : 'NONE', reason: 'format' }; } });
    const seen = await page.evaluate(() => ({ next: !!sessionStorage.next, salary: sessionStorage.salary, submitted: !!sessionStorage.submitted }));
    assert.equal(asked.filter((q) => /salary/i.test(q)).length, 1, `salary sent to the AI: ${asked.join(' | ')}`);
    assert.ok(asked.some((q) => /Employee ID/.test(q)), 'the second round ran');
    assert.equal(seen.salary, '110000');
    assert.equal(seen.next, true);
    assert.equal(seen.submitted, false);
    assert.equal(r.status, 'ready', r.reason);
  } finally { await page.close(); }
});

test('after the run stops at Review, the person\'s own Submit click works (one-page app, no reload)', async () => {
  // Like Workday: Next swaps the page in place, so the guard the filler put on the form page is still there at Review.
  const page = await browser.newPage();
  try {
    await page.route('http://test.local/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset=utf-8>
      <div id=app><div data-automation-id=progressBarActiveStep><label>step 1 of 2</label><label>Apply</label></div><form onsubmit="return false"><label for=first>First Name *</label><input id=first required>
      <button type=button id=go>Next</button></form></div>
      <script>document.getElementById('go').onclick = () => { document.getElementById('app').innerHTML =
        '<div data-automation-id=progressBarActiveStep><label>step 2 of 2</label><label>Review</label></div><form onsubmit="return false"><button type=button onclick="window.__submitted=true">Submit</button></form>'; };</script>` }));
    const r = await fillApplication(page, { url: 'http://test.local/form', bank: bank(), resume });
    assert.equal(r.status, 'ready', r.reason);
    assert.equal(await page.evaluate(() => !!window.__submitted), false, 'the filler did not submit');
    await page.getByRole('button', { name: 'Submit' }).click();
    assert.equal(await page.evaluate(() => !!window.__submitted), true, 'the person\'s click went through');
  } finally { await page.close(); }
});

// A Workday page with its own Cover Letter box above the resume's: each file goes in its own box, and the resume never
// goes into the cover letter's (it used to take the first empty box).
const listed = (id, label) => `<div data-automation-id="formField-${id}"><label>${label}</label><input type=file id=${id}
  onchange="document.getElementById('${id}-files').innerHTML='<div data-automation-id=file-upload-item>'+this.files[0].name+'</div>'"><div id=${id}-files></div></div>`;

test('a cover letter box gets the cover letter, and the resume goes into its own box', async () => {
  const coverLetter = join(mkdtempSync(join(tmpdir(), 'sf-cover-')), 'Testy_Tester_Cover_Letter.pdf');
  writeFileSync(coverLetter, '%PDF-1.4 cover');
  const { rows } = await fill(listed('cover', 'Cover Letter') + listed('cv', 'Resume/CV *'), { coverLetter });
  assert.equal(rows.find((f) => f.source === 'cover letter')?.status, 'filled', JSON.stringify(rows));
  assert.equal(rows.find((f) => f.source === 'cover letter').answer, 'Testy_Tester_Cover_Letter.pdf');
  assert.equal(rows.find((f) => f.source === 'resume')?.status, 'filled', JSON.stringify(rows));
  assert.notEqual(rows.find((f) => f.source === 'resume').question, rows.find((f) => f.source === 'cover letter').question);
});

test('without a cover letter set up, the cover letter box is left alone and the resume still goes in its box', async () => {
  const { rows } = await fill(listed('cover', 'Cover Letter') + listed('cv', 'Resume/CV *'));
  assert.equal(rows.some((f) => f.source === 'cover letter'), false);
  assert.match(rows.find((f) => f.source === 'resume')?.question || '', /resume/i);
});
