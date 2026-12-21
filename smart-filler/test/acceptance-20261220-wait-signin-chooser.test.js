// Acceptance tests for work item 20261220-wait-signin-chooser (work/20261220-wait-signin-chooser/spec.md, AC-2): sites
// without a sign-in chooser behave as before. signedIn(page) is the check "Waiting for you to sign in" asks every
// 2 seconds, in batch runs (smart-filler/src/engine.js) and in the extension (its copy in filler/workday/engine/).
//
// The pages here are small, plain, made-up pages of no particular site, in a real browser. There is no Workday page and
// no sign-in chooser here: the chooser (AC-1) is checked only on the real Accenture page, in test/live/.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import * as engine from '../src/engine.js';

let browser;
before(async () => { browser = await chromium.launch({ headless: true, channel: 'chrome' }); });
after(async () => { await browser?.close(); });

const FORM = '<h1>My Information</h1><label>First name <input name="first"></label><button>Save and Continue</button>';
const SIGN_IN = '<h1>Welcome back</h1><label>Email <input type="email"></label><label>Password <input type="password"></label><button>Log in</button>';

const hasCheck = () => assert.equal(typeof engine.signedIn, 'function', 'the engine has no signedIn(page) check yet');
const signedIn = (page) => { hasCheck(); return engine.signedIn(page); };
const on = async (html, check) => {
  const page = await browser.newPage();
  try { await page.setContent(html); await check(page); } finally { await page.close(); }
};

test('test_ac2_page_past_sign_in_counts_as_signed_in', () => on(FORM, async (page) => {
  assert.equal(await signedIn(page), true, 'no password box and no sign-in chooser: the wait must end');
}));

test('test_ac2_wait_ends_when_the_password_box_goes_away', () => on(SIGN_IN, async (page) => {
  assert.equal(await signedIn(page), false, 'a visible password box: still waiting, as before');
  await page.setContent(FORM);
  assert.equal(await signedIn(page), true, 'the person signed in and the form is up: the wait must end');
}));

test('test_ac2_hidden_password_box_does_not_keep_the_wait_going', () =>
  on(`${FORM}<div style="display:none">${SIGN_IN}</div>`, async (page) => {
    assert.equal(await signedIn(page), true, 'a password box nobody can see does not count, as before');
  }));

test('test_ac2_unreadable_page_is_still_waiting', async () => {
  const page = await browser.newPage();
  await page.close();
  assert.equal(await signedIn(page), false, 'a page that cannot be read is not signed in, as before');
});

// Node can't load the extension's copy on its own (its imports are the extension's), so its check is proved by being
// the same file as the one tested here.
test('test_ac2_extension_has_the_same_check', () => {
  hasCheck();
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
  assert.ok(read('../../filler/workday/engine/engine.js') === read('../src/engine.js'),
    'the extension\'s engine differs from smart-filler/src/engine.js: run node filler/workday/sync-engine.mjs');
});
