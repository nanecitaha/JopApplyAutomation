// Plain checks around the Workday filler: which addresses are Workday's, the Apply Manually address, and that the
// extension's copies of the engine and the account creator match their sources. No page, browser or AI.
// Restored from extension-workday, engine and acceptance-20261123-workday-account-creator tests (20261123-workday-real-url-tests review).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyManuallyUrl } from '../src/engine.js';

createRequire(import.meta.url)('../../filler/lib/match.js');
globalThis.SFExtension = true; // the extension's copy loads as the extension does (src/answers.js)
const { isWorkday } = await import('../../filler/workday/run.js');
const { ENGINE, FROM, TO } = await import('../../filler/workday/sync-engine.mjs');

test('Workday addresses are told apart from others', () => {
  assert.ok(isWorkday('https://acme.wd5.myworkdayjobs.com/en-US/careers/job/x'));
  assert.ok(isWorkday('https://wd3.myworkdaysite.com/recruiting/acme/x'));
  assert.ok(!isWorkday('https://job-boards.greenhouse.io/acme/jobs/1'));
  assert.ok(!isWorkday('https://myworkdayjobs.com.evil.test/x'));
});

test('the extension\'s copy of the engine matches smart-filler/src', () => {
  for (const file of ENGINE) assert.equal(readFileSync(join(TO, file), 'utf8'), readFileSync(join(FROM, file), 'utf8'), `${file}: run node filler/workday/sync-engine.mjs`);
});

test("Workday's Apply Manually address comes from the posting's address", () => {
  const job = 'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/Remote-USA/Senior-Engineer_R123';
  assert.equal(applyManuallyUrl(job), `${job}/apply/applyManually`);
  assert.equal(applyManuallyUrl(`${job}/?source=LinkedIn`), `${job}/apply/applyManually?source=LinkedIn`);
  assert.equal(applyManuallyUrl(`${job}/apply/applyManually`), null);
  assert.equal(applyManuallyUrl('https://acme.wd5.myworkdayjobs.com/en-US/careers'), null);
  assert.equal(applyManuallyUrl('https://boards.greenhouse.io/acme/jobs/123'), null);
});

test('test_ac12_copies_match: the extension\'s copies of the account creator are the same as accounts/src, as finished by this change', async () => {
  const { ACCOUNTS, ACCOUNTS_FROM, ACCOUNTS_TO } = await import('../../filler/workday/sync-engine.mjs');
  assert.deepEqual([...ACCOUNTS].sort(), ['passwords.js', 'signup.js'], 'both files are copied');
  for (const file of ACCOUNTS) {
    assert.equal(readFileSync(join(ACCOUNTS_TO, file), 'utf8'), readFileSync(join(ACCOUNTS_FROM, file), 'utf8'),
      `filler/workday/accounts/${file} differs from accounts/src/${file}: run node filler/workday/sync-engine.mjs`);
  }
  // The finished account creator (plan, Interface): both copies say when a code box is asked for, and why Gmail found
  // nothing, in the same words.
  const source = await import('../../accounts/src/signup.js');
  const copy = await import('../../filler/workday/accounts/signup.js');
  for (const [name, m] of [['accounts/src/signup.js', source], ['filler/workday/accounts/signup.js', copy]]) {
    assert.equal(typeof m.codeAsked, 'function', `${name} has codeAsked(page)`);
    assert.equal(m.NO_EMAIL, 'No verification email arrived in time.', `${name} has NO_EMAIL`);
  }
});

test('a list search falls back to the words that tell the saved answer apart', async () => {
  const { searchCore } = await import('../src/engine.js');
  assert.equal(searchCore('Lakeside University'), 'Lakeside');
  assert.equal(searchCore('College of Charleston'), 'Charleston');
  assert.equal(searchCore('Northwestern University, Feinberg School of Medicine'), 'Northwestern Feinberg Medicine');
  assert.equal(searchCore('Computer Science'), 'Computer Science', 'nothing common to drop: the answer stays whole');
  assert.equal(searchCore('University'), 'University', 'only common words: the answer is kept whole');
});
