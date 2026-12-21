// Review of PR #81 (20261220-signup-marketing-i-agree): opt-in wording and box names the first version missed, beside
// privacy wording that must still be ticked. One local form on localhost holds every box; no real site, no AI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { createAccount } from '../src/signup.js';

const OPT_IN = 'By ticking this box, I agree to receive information about the company and new job opportunities.';
const LEFT = [
  'Keep me informed of job opportunities.',
  'I want to be notified of new job opportunities.',
  'I would like to hear about future openings.',
  'I consent to receiving communications and updates from Example Co.',
  'I agree to receive email updates from Example Co.',
];
const TICKED = [
  'Privacy notice: we process your personal data in consideration of job opportunities you apply for.',
  'Privacy policy: I consent to receiving communications and updates about my application.',
  'Privacy policy: I agree to receive updates on the status of my application.',
  'Privacy notice: tell us how you came to hear about us. We use your personal data to assess you.',
  'Privacy policy: I consent to receiving updates about my candidacy.',
  'Terms of Use: By creating an account you consent to receiving electronic communications from Example Co.',
  'Privacy notice: we collect how you came to hear about this position.',
  'Privacy notice: We process your personal data so that you can be informed of the status of job opportunities you applied for.',
];
const TERMS_LABEL = 'I agree to the Terms of Use and Privacy Policy and consent to receiving communications about my account.';
const wrap = (text, box) => `<div><p>${text}</p><div>${box}</div></div>`;
const linked = (name, label) => `<input type=checkbox id=${name} name=${name}><label for=${name}>${label}</label>`;
const FORM = `<!doctype html><meta charset=utf-8><h1>Create Account</h1><form method=post action=/>
  <label for=e>Email Address*</label><input id=e name=email type=email>
  <label for=p>Password*</label><input id=p name=password type=password>
  <label for=p2>Verify New Password*</label><input id=p2 name=password2 type=password>
  ${LEFT.map((t, i) => wrap(t, linked(`left${i}`, 'I agree'))).join('')}
  ${TICKED.map((t, i) => wrap(t, linked(`ticked${i}`, 'I agree'))).join('')}
  ${wrap('Example Co careers', linked('termsLabel', TERMS_LABEL))}
  ${wrap(OPT_IN, linked('optional', 'I agree (optional)'))}
  ${wrap(OPT_IN, '<input type=checkbox name=aria aria-label="I Agree">')}
  ${wrap(OPT_IN, '<input type=checkbox name=labelledby aria-labelledby=said><span id=said>I Agree</span>')}
  ${wrap('Candidate Privacy Policy - https://careers.example.com/privacy', '<input type=checkbox name=ariaPrivacy aria-label="I Agree">')}
  <button type=submit>Create Account</button></form>`;

test('opt-in wording and box names from the review are left unticked, and privacy boxes are still ticked', async () => {
  let sent = null;
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (req.method !== 'POST') return res.end(FORM);
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => { sent = new URLSearchParams(body); res.end('<!doctype html><h1>Account created</h1><p>You are signed in.</p><a href=/x>Sign out</a>'); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  try {
    const r = await createAccount(await browser.newPage(), { url: `http://127.0.0.1:${server.address().port}/`, email: 'testy@example.com',
      password: 'Test-Only-Pa55!', acceptTerms: true });
    assert.ok(sent, `the sign-up was not sent: ${r.status}: ${r.reason}`);
    const ticked = [...sent.keys()].filter((k) => !/^(email|password)/.test(k));
    assert.deepEqual(ticked, [...TICKED.map((_, i) => `ticked${i}`), 'termsLabel', 'ariaPrivacy']);
  } finally {
    await browser.close();
    server.close();
  }
});
