import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VERIFY_EMAIL_WAIT_MS, needsEmailVerification, plainUrl } from '../src/auth-recovery.js';

test('ambiguous new account failure asks AI without credentials', async () => {
  let packet;
  assert.equal(await needsEmailVerification({ status: 'verification_pending', password: 'secret' }, { ok: false, reason: 'Wrong password or account locked' }, async p => {
    packet = p; return { action: 'set', value: 'verify_email' };
  }), true);
  assert.ok(!JSON.stringify(packet).includes('secret'));
});
test('successful and established accounts do not trigger verification guesses', async () => {
  const ai = () => { throw Error('must not call'); };
  assert.equal(await needsEmailVerification({ status: 'created' }, { ok: true }, ai), false);
  assert.equal(await needsEmailVerification({ status: 'verified' }, { ok: false }, ai), false);
});
test('model cannot request arbitrary account actions', async () => {
  assert.equal(await needsEmailVerification({ status: 'created' }, { ok: false }, async () => ({ action: 'set', value: 'reset_password' })), false);
});
test('pasted markdown links normalize to plain URLs', () => {
  assert.equal(plainUrl('[http://127.0.0.1:5071](http://127.0.0.1:5071)'), 'http://127.0.0.1:5071');
  assert.equal(plainUrl('https://example.com/job'), 'https://example.com/job');
});

test('a refused password from a sign-up that only went back to Sign In means the account likely existed already', async () => {
  const { likelyExisting, LIKELY_EXISTS } = await import('../src/auth-recovery.js');
  const ours = { status: 'verification_pending', reason: 'Signup returned to Sign In; account creation and email verification are unconfirmed.' };
  const refused = { ok: false, reason: 'You may have entered the wrong email address or password or your account might be locked.' };
  assert.equal(likelyExisting(ours, refused), true);
  assert.equal(likelyExisting({ status: 'exists', reason: LIKELY_EXISTS }, refused), true, 'later runs say the same, without a new sign-up');
  assert.match(LIKELY_EXISTS, /already has an account/);
  // Not for: a successful sign-in, a site asking for verification, accounts that worked before, or after a verification link.
  assert.equal(likelyExisting(ours, { ok: true }), false);
  assert.equal(likelyExisting(ours, { ok: false, verify: true }), false);
  assert.equal(likelyExisting({ status: 'verified', reason: 'Signed in successfully.' }, refused), false);
  assert.equal(likelyExisting({ status: 'verification_pending', reason: 'Opened verification link in "Verify".' }, refused), false);
});

test('a new account waits minutes, not seconds, for its verification email before it counts as an existing one', () => {
  // SchoolsFirst and Alight: brand-new accounts were put on hold after 30 seconds without the email.
  assert.ok(VERIFY_EMAIL_WAIT_MS >= 120_000, `${VERIFY_EMAIL_WAIT_MS} ms`);
  const cli = readFileSync(new URL('../src/cli.js', import.meta.url), 'utf8');
  assert.match(cli, /want: 'link', timeoutMs: VERIFY_EMAIL_WAIT_MS/);
  assert.doesNotMatch(cli, /timeoutMs: 30_000/);
});
