import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { fillApplication } from '../src/engine.js';
import { M } from '../src/answers.js';

for (const sample of [
  { label: 'What is your desired annual salary?', original: '101000-120000', expected: '110000', error: 'The number entered is too large.', bankId: 'salary' },
  { label: 'Phone Number', original: '+1 (555) 555-0123', expected: '5555550123', error: 'Enter 10 digits without country code.', bankId: 'phone' },
  // A repair that proposes the value already tried is skipped, and the next one is used. (This was LinkedIn's sample;
  // a LinkedIn link now goes in as https://www.linkedin.com/... from the start, see the test below.)
  { label: 'Mobile Phone', original: '+1 (555) 555-0124', expected: '5555550124', error: 'Enter 10 digits without country code.', bankId: 'phone', repeat: true },
  { label: 'Phone Number', original: '1234', expected: '9999999999', error: 'Invalid value.', bankId: 'phone', fail: true },
]) test(`generic recovery ${sample.bankId} ${!!sample.fail}${sample.repeat ? ' repeated' : ''}`, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('http://test.local/**', route => route.fulfill({ contentType: 'text/html', body: route.request().url().endsWith('/done')
      ? '<h2>Review</h2><button>Submit</button>' : `<h2>Application Questions</h2><label for=v>${sample.label}</label>
      <input id=v ${sample.repeat ? '' : `oninput="this.value=this.value.replace(/[^0-9]/g,'')"`} aria-describedby=err>
      <p id=err role=alert></p><button onclick="if(v.value !== '${sample.expected}') {v.setAttribute('aria-invalid','true');err.textContent='${sample.error}'} else {location.href='/done'}">Next</button>` }));
    const bank = M.seedBank().entries; bank[sample.bankId].answer = sample.original;
    const packets = [];
    const r = await fillApplication(page, { url: 'http://test.local/form', bank, repair: async evidence => {
      packets.push(evidence); return { action: 'set', target: evidence.target, value: sample.fail ? '123' : sample.repeat && packets.length === 1 ? sample.original : sample.expected };
    } });
    assert.equal(r.status, sample.fail ? 'needs_human' : 'ready', r.reason);
    // The failing sample's repair ("123" for the saved "1234") drops a digit: refused before anything is typed (step 4).
    assert.equal(packets.length, sample.repeat ? 2 : 1);
    if (sample.repeat) {
      assert.ok(packets.every((packet) => packet.history.some((entry) => entry.value === sample.original && entry.error.includes(sample.error))));
      assert.deepEqual(r.recovery.find((entry) => entry.question === sample.label).attempts.map((attempt) => attempt.verdict), ['skipped', 'accepted']);
    }
    if (sample.fail) assert.equal(r.pages.flatMap((p) => p.fields).find((f) => f.source === 'ai-repair')?.status, 'refused');
    assert.equal(packets[0].original, sample.original);
    // The evidence is the site's error after Next, or (when the fill's own check already saw the site change the value,
    // as "101000-120000" becoming "101000120000") the field showing something other than the saved answer.
    assert.ok(packets[0].error.includes(sample.error) || (packets[0].value && packets[0].value !== packets[0].original), JSON.stringify(packets[0]));
    assert.ok(!JSON.stringify(packets[0]).includes('<input'));
  } finally { await browser.close(); }
});

test('a LinkedIn link goes in as https://www.linkedin.com/... without asking the AI', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const expected = 'https://www.linkedin.com/in/example-profile';
    await page.route('http://test.local/**', route => route.fulfill({ contentType: 'text/html', body: route.request().url().endsWith('/done')
      ? '<h2>Review</h2><button>Submit</button>' : `<h2>Application Questions</h2><label for=v>LinkedIn</label><input id=v aria-describedby=err>
      <p id=err role=alert></p><button onclick="if(v.value !== '${expected}') {v.setAttribute('aria-invalid','true');err.textContent='Invalid LinkedIn URL.'} else {location.href='/done'}">Next</button>` }));
    const bank = M.seedBank().entries; bank.linkedin.answer = 'https://linkedin.com/in/example-profile';
    const packets = [];
    const r = await fillApplication(page, { url: 'http://test.local/form', bank, repair: async (evidence) => { packets.push(evidence); return { action: 'stop' }; } });
    assert.equal(r.status, 'ready', r.reason);
    assert.equal(packets.length, 0);
  } finally { await browser.close(); }
});
