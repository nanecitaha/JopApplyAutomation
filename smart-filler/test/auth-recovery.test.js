import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needsEmailVerification, plainUrl } from '../src/auth-recovery.js';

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
