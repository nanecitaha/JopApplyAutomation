// Live acceptance test for work item 20261220-wait-signin-chooser (work/20261220-wait-signin-chooser/spec.md, AC-1).
//
// The bug: Accenture's Workday site opens with "Sign in with Google" / "Sign in with email". That page has no password
// box, so "Waiting for you to sign in" took it for signed in, said "Signed in: filling…", and the run went round and
// round at sign-in.
//
// `npm run test:workday-live` looks at that real page, signed out (signin-chooser.js: nothing typed or clicked), and
// then runs this file with WORKDAY_LIVE_RUN set to its run record. This test only reads that record. Without
// WORKDAY_LIVE_RUN it fails at once. If the page didn't show the chooser, it fails and says so: it never passes on a
// page that wasn't the chooser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

function chooserLook() {
  const file = process.env.WORKDAY_LIVE_RUN;
  if (!file) {
    throw new Error('WORKDAY_LIVE_RUN is not set, so there is no live run to check: run npm run test:workday-live in smart-filler/. '
      + 'This test only reads that run\'s record; it never opens a site or starts a browser.');
  }
  if (!existsSync(file)) throw new Error(`The run record named by WORKDAY_LIVE_RUN is missing (${file}): run npm run test:workday-live again.`);
  const look = JSON.parse(readFileSync(file, 'utf8')).signInChooser;
  assert.ok(look, 'the run record has no look at the sign-in chooser (signInChooser): run npm run test:workday-live again');
  assert.ok(!look.check?.missing, 'the engine has no signedIn(page) check yet, so the chooser still counts as signed in');
  assert.equal(look.error, undefined, `the Accenture page could not be read: ${look.error}`);
  for (const when of ['before', 'after']) {
    assert.ok(look[when].chooserButtons.some((label) => /^sign in with email$/i.test(label)),
      `the Accenture page did not show its "Sign in with email" choice (${when} the check), so it can't show the bug: ${look.finalUrl}`);
    assert.equal(look[when].visiblePasswordBoxes, 0, `the Accenture page showed a password box (${when} the check), so it can't show the bug`);
  }
  return look;
}

test('test_ac1_live_accenture_sign_in_chooser_is_still_waiting', () => {
  const { check } = chooserLook();
  assert.equal(check.threw, undefined, `the check failed on the Accenture page: ${check.threw}`);
  assert.equal(check.signedIn, false, 'signed out on "Sign in with Google / Sign in with email", the check says you are signed in');
});
