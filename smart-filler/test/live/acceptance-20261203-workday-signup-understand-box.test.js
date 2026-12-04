// Live acceptance test for work item 20261203-workday-signup-understand-box (work/20261203-workday-signup-understand-box/spec.md,
// AC-10 and the Real-world check). Owner's rule, 2026-11-24: Workday behaviour is checked only here, on the real
// postings, with the owner's real account and the real AI, stopping at Review (never --submit).
//
// The bug: on 2026-12-03 the account creator left Acxiom's "I understand" box empty, clicked Create Account, and the
// site answered "Error: Please check the box to continue"; the posting stopped as Needs you before the application.
//
// `npm run test:workday-live` fills each posting in postings.json and then runs this file with WORKDAY_LIVE_RUN set to
// its run record. This test only reads that record and each posting's log. It opens no site, starts no browser and
// submits nothing. Without WORKDAY_LIVE_RUN it fails at once. If the run made no Acxiom account (one was already saved),
// the sign-up can't be shown, so the Acxiom check is skipped with that reason (the verifier marks it UNVERIFIED).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const ACXIOM_SITE = 'acxiomllc.wd5.myworkdayjobs.com'; // the live posting this bug was found on (postings.json)
const CHECK_THE_BOX = /please check the box|check the box to continue/i;
const MADE_ACCOUNT = /No account on \S+ yet: creating one/;              // smart-filler/src/cli.js
const WAITS_FOR_EMAIL = /Open the verification link|Type the code \S+ emailed to|Nobody verified the account|Nobody typed the code|No verification email arrived in time|Waiting for the verification email|wants the account verified/;

function liveRun() {
  const file = process.env.WORKDAY_LIVE_RUN;
  if (!file) {
    throw new Error('WORKDAY_LIVE_RUN is not set, so there is no live run to check: run npm run test:workday-live in smart-filler/. '
      + 'This test only reads that run\'s record; it never opens a site or starts a browser.');
  }
  if (!existsSync(file)) throw new Error(`The run record named by WORKDAY_LIVE_RUN is missing (${file}): run npm run test:workday-live again.`);
  const run = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(Array.isArray(run.postings), 'the run record has no list of postings');
  return run;
}
const siteOf = (p) => (p.site || new URL(p.url).hostname).toLowerCase();
const logOf = (p) => (typeof p.log === 'string' && existsSync(p.log) ? readFileSync(p.log, 'utf8') : '');

test('test_ac10_live_acxiom_account_is_made_past_the_i_understand_box_and_the_posting_reaches_review', (t) => {
  const run = liveRun();
  assert.equal(run.submitMode, false, 'this check is for a run without --submit');
  const p = run.postings.find((x) => siteOf(x) === ACXIOM_SITE);
  assert.ok(p, `the run did not include the Acxiom posting (${ACXIOM_SITE})`);
  const log = logOf(p);
  assert.ok(log, `Acxiom (${ACXIOM_SITE}): the posting's log is missing`);
  if (!MADE_ACCOUNT.test(log)) {
    t.skip(`Acxiom (${ACXIOM_SITE}): the run made no account (an account was already saved: ${p.accountBefore}), so the sign-up form could not be checked`);
    return;
  }
  const said = `${p.status} ${p.reason || ''} ${p.message || ''}\n${log}`;
  assert.ok(!CHECK_THE_BOX.test(said), `Acxiom (${ACXIOM_SITE}): the site still refused the sign-up with "Please check the box to continue"`);
  assert.notEqual(p.accountAfter, 'failed', `Acxiom (${ACXIOM_SITE}): the account creator failed: ${p.reason}`);
  if (p.status !== 'ready') {
    // Allowed only when the site asked for email verification after the sign-up form was accepted.
    assert.ok(WAITS_FOR_EMAIL.test(said), `Acxiom (${ACXIOM_SITE}): stopped as ${p.status}, not at Review: ${p.reason}`);
  }
});

test('test_ac10_no_posting_in_the_live_run_was_refused_for_an_unticked_sign_up_box', () => {
  const run = liveRun();
  for (const p of run.postings) {
    const said = `${p.reason || ''} ${p.message || ''}\n${logOf(p)}`;
    assert.ok(!CHECK_THE_BOX.test(said), `${p.company} (${siteOf(p)}): the site refused the sign-up with "Please check the box to continue"`);
  }
});
