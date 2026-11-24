// Acceptance tests for work item 20261123-workday-account-creator (work/20261123-workday-account-creator/spec.md):
// with no accept_terms in the config, batch runs accept a site's terms and privacy boxes, and never a marketing,
// newsletter or text-message box. The account creator runs in a real headless browser against a hand-made sign-up form
// on localhost, laid out like Workday's Create Account form (no saved real Workday sign-up page exists, spec "Real-world
// check"). No real site is opened and no real account is made.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { loadConfig } from '../src/config.js';
import { createAccount } from '../src/signup.js';

const page = (body) => `<!doctype html><meta charset=utf-8><title>Create Account</title>${body}`;
// Workday's Create Account form: email, password twice, the Candidate Home agreement, and below it the kind of opt-in
// boxes some companies add (marketing email and job alerts, text messages). Only the agreement is required.
const SIGNUP = (action) => page(`<h2>Create Account</h2><form method=post action=${action}>
  <div data-automation-id="formField-email"><label for=e>Email Address*</label><input id=e name=email type=email required></div>
  <div data-automation-id="formField-password"><label for=p>Password*</label><input id=p name=password type=password required></div>
  <div data-automation-id="formField-verifyPassword"><label for=p2>Verify New Password*</label><input id=p2 name=password2 type=password required></div>
  <div data-automation-id="formField-createAccountCheckbox"><input type=checkbox id=agree name=terms required>
    <label for=agree>Yes, I have read and understood the Terms and Conditions and the Privacy Policy above and agree to create a Candidate Home account.</label></div>
  <div data-automation-id="formField-marketing"><input type=checkbox id=news name=marketing>
    <label for=news>Yes, send me marketing emails, newsletters and job alerts from Acme.</label></div>
  <div data-automation-id="formField-sms"><input type=checkbox id=sms name=sms>
    <label for=sms>I agree to receive text messages (SMS) from Acme about job opportunities. Message and data rates may apply.</label></div>
  <button type=submit data-automation-id="createAccountSubmitButton">Create Account</button></form>`);

const posts = {};
let server, base, browser;
before(async () => {
  server = createServer((req, res) => {
    const route = req.url.split('?')[0];
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (req.method !== 'POST') return res.end(SIGNUP(route));
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      (posts[route] ||= []).push(new URLSearchParams(body));
      res.end(page('<h1>Account created</h1><p>You are signed in.</p><a href=/x>Sign out</a>'));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); server?.close(); });

// A config file as the owner keeps it in private/config.json, here in a temp folder.
function configWith(accounts) {
  const dir = mkdtempSync(join(tmpdir(), 'acc-config-'));
  const file = join(dir, 'config.json');
  writeFileSync(file, JSON.stringify({ db_path: join(dir, 'jobs.db'), ...(accounts === undefined ? {} : { accounts }) }));
  return file;
}

async function signUp(route, opts, creator = createAccount) {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  try {
    return await creator(p, { url: base + route, email: 'testy@example.com', password: null, profile: { firstName: 'Testy', lastName: 'Tester', phone: '5555550123' }, ...opts });
  } finally {
    await ctx.close();
  }
}

test('test_ac4_accept_terms_on_when_not_set: with no accept_terms in the config a batch run accepts the terms box; an explicit false still stops there', async () => {
  // Not set, in each way a config can leave it out.
  for (const accounts of [undefined, {}, { email: 'testy@example.com' }]) {
    assert.equal(loadConfig(configWith(accounts)).acceptTerms, true, `accept_terms counts as on when it isn't set (accounts: ${JSON.stringify(accounts)})`);
  }
  assert.equal(loadConfig(configWith({ email: 'testy@example.com', accept_terms: true })).acceptTerms, true);
  assert.equal(loadConfig(configWith({ email: 'testy@example.com', accept_terms: false })).acceptTerms, false, 'an explicit false stays off');

  // The batch run's account creator with the default config: the form is sent with the agreement ticked.
  const made = await signUp('/default-config', { acceptTerms: loadConfig(configWith({ email: 'testy@example.com' })).acceptTerms });
  assert.ok(['verified', 'created'].includes(made.status), `${made.status}: ${made.reason}`);
  assert.equal(posts['/default-config']?.length, 1, 'the sign-up form was sent');
  assert.equal(posts['/default-config'][0].get('terms'), 'on', 'the terms and privacy box was ticked');
  assert.equal(posts['/default-config'][0].get('email'), 'testy@example.com');
  assert.equal(posts['/default-config'][0].get('password'), made.password, 'a new password was sent and given back for saving');

  // An explicit false: nothing is sent, and the reason names the terms box.
  const off = await signUp('/explicit-false', { acceptTerms: loadConfig(configWith({ email: 'testy@example.com', accept_terms: false })).acceptTerms });
  assert.equal(off.status, 'needs_human');
  assert.match(off.reason, /terms/i);
  assert.equal(posts['/explicit-false'], undefined, 'nothing was sent');
});

test('test_ac10_terms_only: marketing, newsletter and text-message boxes on the sign-up form are left unticked, in batch runs and in the extension', async () => {
  // Batch runs: the account creator with the default config (no accept_terms), no AI.
  const batch = await signUp('/batch-signup', { acceptTerms: loadConfig(configWith({ email: 'testy@example.com' })).acceptTerms, repair: null });
  assert.ok(['verified', 'created'].includes(batch.status), `${batch.status}: ${batch.reason}`);
  const sent = posts['/batch-signup']?.[0];
  assert.ok(sent, 'the sign-up form was sent');
  assert.equal(sent.get('terms'), 'on', 'the terms and privacy box was ticked');
  assert.equal(sent.get('marketing'), null, 'the marketing / newsletter / job alerts box was left unticked');
  assert.equal(sent.get('sms'), null, 'the text-message box was left unticked, even though its label says "I agree"');

  // The extension: its copy of the account creator, with accepting on (as filler/workday/run.js calls it), no AI.
  const { createAccount: extensionCopy } = await import('../../filler/workday/accounts/signup.js');
  const ext = await signUp('/extension-signup', { acceptTerms: true, repair: null }, extensionCopy);
  assert.ok(['verified', 'created'].includes(ext.status), `${ext.status}: ${ext.reason}`);
  const extSent = posts['/extension-signup']?.[0];
  assert.ok(extSent, 'the sign-up form was sent');
  assert.equal(extSent.get('terms'), 'on');
  assert.equal(extSent.get('marketing'), null, 'the marketing box was left unticked');
  assert.equal(extSent.get('sms'), null, 'the text-message box was left unticked');
});
