// One blocker list (blockersOf) for recovery, every Next and Submit. Small pages, no real site: each kind of blocker
// stops Next and Submit; a flag the site keeps until Next is clicked doesn't stop Next after a verified repair; the run
// report keeps the list with its codes. (Cases on Workday-shaped pages were deleted: Workday is tested live only.)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { M } from '../src/answers.js';
import { fillApplication } from '../src/engine.js';

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

const resume = join(mkdtempSync(join(tmpdir(), 'sf-')), 'Testy_Resume.pdf');
writeFileSync(resume, '%PDF-1.4 test');
function bank() {
  const b = M.seedBank().entries;
  b.first_name.answer = 'Testy';
  return b;
}
// A saved Amount for the repairs to adapt (the filler leaves the pre-filled box alone, so only a repair uses it).
function withAmount() {
  const b = bank();
  b.t_amount = { id: 't_amount', q: 'Amount', aliases: [M.normalize('Amount')], notAliases: [], answer: '12', hints: [], verify: false, options: [], uses: 1 };
  return b;
}

const REVIEW = '<h2>Review</h2><form onsubmit="return false"><button type=button onclick="sessionStorage.submitted=1">Submit</button></form>';
// A form page (Next goes to Review) or a one-page form (Submit). Returns the result, what was clicked, and the log.
async function run(fields, { review = REVIEW, next = true, ...opts } = {}) {
  const page = await browser.newPage();
  const log = [];
  try {
    await page.route('http://test.local/**', (r) => r.fulfill({ contentType: 'text/html', body: r.request().url().endsWith('/review')
      ? `<!doctype html><meta charset=utf-8>${review}`
      : `<!doctype html><meta charset=utf-8><h2>Apply</h2><form onsubmit="return false">${fields}${next
        ? '<button type=button onclick="sessionStorage.next=1;location.href=\'/review\'">Next</button>'
        : '<button type=button onclick="sessionStorage.submitted=1">Submit</button>'}</form>` }));
    const r = await fillApplication(page, { url: 'http://test.local/form', bank: bank(), resume, log: (t) => log.push(t), ...opts });
    const clicked = await page.evaluate(() => ({ next: !!sessionStorage.next, submitted: !!sessionStorage.submitted }));
    return { r, clicked, log };
  } finally { await page.close(); }
}
const codes = (r) => r.blockers.map((b) => b.code);

const FLAGGED = {
  invalid: '<label for=amt>Amount</label><input id=amt value="12x" aria-invalid=true>',
};
for (const [code, html] of Object.entries(FLAGGED)) {
  test(`${code}: a field the site flags stops Next`, async () => {
    const { r, clicked } = await run(html);
    assert.equal(r.status, 'needs_human', r.reason);
    assert.equal(clicked.next, false);
    assert.deepEqual(codes(r), [code]);
    assert.match(r.reason, /Amount/);
  });
  test(`${code}: a field the site flags stops Submit, even with --submit`, async () => {
    const { r, clicked } = await run(html, { next: false, submit: true });
    assert.equal(r.status, 'needs_human', r.reason);
    assert.equal(clicked.submitted, false);
    assert.deepEqual(codes(r), [code]);
  });
}

test('required_empty and not_kept are reported with their codes', async () => {
  const { r, clicked } = await run(`<label for=req>Badge Number *</label><input id=req required>
    <label for=city>City</label><input id=city>
    <script>document.getElementById('city').addEventListener('blur', (e) => setTimeout(() => { e.target.value = 'Wrongville'; }, 50));</script>`,
  { bank: { ...bank(), city: { ...M.seedBank().entries.city, answer: 'Springfield' } } });
  assert.equal(r.status, 'needs_human', r.reason);
  assert.equal(clicked.next, false);
  assert.deepEqual(codes(r).sort(), ['not_kept', 'required_empty']);
  const kept = r.blockers.find((b) => b.code === 'not_kept');
  assert.equal(kept.question, 'City');
  assert.equal(kept.shows, 'Wrongville');
  assert.ok(r.blockers.every((b) => !('id' in b)), 'no in-page ids in the report');
});

const STALE = `<label for=amt>Amount</label><input id=amt value="12x" aria-invalid=true aria-describedby=amt-err>
  <p id=amt-err role=alert>Enter numbers only.</p>`;
const digits = { bank: withAmount(), repair: async (p) => ({ action: 'fill', target: p.target, value: '12', reason: 'digits only' }) };
test('a flag the site keeps until Next is clicked does not stop Next after a verified repair', async () => {
  // This site checks the field again only on Next: the flag outlives the fix until then.
  const { r, clicked } = await run(STALE, digits);
  assert.equal(clicked.next, true);
  assert.equal(r.status, 'ready', r.reason);
});

test('the same leftover flag stops Submit, even with --submit, and the report says it is waiting', async () => {
  const { r, clicked } = await run(STALE, { ...digits, next: false, submit: true });
  assert.equal(clicked.submitted, false);
  assert.equal(r.status, 'needs_human', r.reason);
  assert.deepEqual(r.blockers.map((b) => [b.code, b.waiting, b.shows]), [['invalid', true, '12']]);
});

test('a repair the site answers with a new message is not a leftover: Next stays blocked', async () => {
  // Digits fix "Enter numbers only", but this site then says the amount is too small; the page keeps 12.
  const { r, clicked } = await run(`<label for=amt>Amount</label><input id=amt value="12x" aria-invalid=true aria-describedby=amt-err>
    <p id=amt-err role=alert>Enter numbers only.</p>
    <script>document.getElementById('amt').addEventListener('input', (e) => { if (/^\\d+$/.test(e.target.value)) document.getElementById('amt-err').textContent = 'Amount must be at least 50.'; });</script>`, digits);
  assert.equal(clicked.next, false);
  assert.equal(r.status, 'needs_human', r.reason);
  assert.match(r.reason, /at least 50/);
  const amt = r.blockers.find((b) => b.question === 'Amount');
  assert.equal(amt.code, 'invalid');
  assert.ok(!amt.waiting, JSON.stringify(amt));
});
