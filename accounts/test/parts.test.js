import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGmail, extractCode, extractLink, waitForVerification } from '../src/gmail.js';
import { generatePassword, readRules } from '../src/passwords.js';
import { findAccount, profileFromBank, saveAccount, siteKeyOf } from '../src/store.js';
import { ADMIN, OTHER, addPerson, openTestDb } from '../../finder/test/helpers.js';

test('codes and links are read out of verification emails', () => {
  assert.equal(extractCode('Your verification code is: 482913'), '482913');
  assert.equal(extractCode('Enter the one-time passcode 7F3K9Q to continue.'), '7F3K9Q');
  assert.equal(extractCode('Use this code\n\n  123456\n\nIt expires soon.'), '123456');
  assert.equal(extractCode('Thanks for creating your account at Acme.'), null);
  assert.equal(extractCode('Your code is ACCOUNT'), null, 'a word is not a code');
  assert.equal(extractLink('<a href="https://x.com/unsubscribe">u</a><a href="https://acme.wd5.myworkdayjobs.com/en-US/verify?token=1&amp;a=2">Verify</a>', '', 'acme.wd5.myworkdayjobs.com'),
    'https://acme.wd5.myworkdayjobs.com/en-US/verify?token=1&a=2');
  assert.equal(extractLink('', 'Confirm here: https://other.example/confirm?t=9 and https://acme.com/activate/7', 'careers.acme.com'), 'https://acme.com/activate/7');
  // Workday writes the link out as text in the HTML, with no <a> and no plain-text part.
  assert.equal(extractLink('<div>Click this link to confirm your email<br>https://acme.wd1.myworkdayjobs.com/site/activate/abc123/?redirect=x%2Fy<br>The link will expire.</div>', '', 'acme.wd1.myworkdayjobs.com'),
    'https://acme.wd1.myworkdayjobs.com/site/activate/abc123/?redirect=x%2Fy');
  assert.equal(extractLink('<a href="https://acme.com/jobs">Jobs</a>', ''), null);
});

const b64 = (s) => Buffer.from(s).toString('base64url');

test('the Gmail reader refreshes its token, lists recent mail and decodes it', async () => {
  const calls = [];
  const now = Date.now();
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), auth: init.headers?.Authorization });
    if (String(url).includes('oauth2')) return new Response(JSON.stringify({ access_token: 'tok' }));
    if (String(url).includes('/messages?')) return new Response(JSON.stringify({ messages: [{ id: 'a' }, { id: 'old' }] }));
    const id = String(url).split('/messages/')[1].split('?')[0];
    return new Response(JSON.stringify({ internalDate: String(id === 'old' ? now - 3600_000 : now), payload: {
      headers: [{ name: 'Subject', value: 'Verify your account' }, { name: 'From', value: 'Acme <no-reply@myworkday.com>' }],
      mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/plain', body: { data: b64('Your code is 482913') } }] } }));
  };
  const mails = await createGmail({ client_id: 'c', client_secret: 's', refresh_token: 'r' }, { fetchImpl }).recent(new Date(now - 60_000));
  assert.equal(mails.length, 1, 'mail from before the sign-up is ignored');
  assert.equal(mails[0].plain, 'Your code is 482913');
  assert.ok(calls.filter((c) => c.url.includes('gmail.googleapis.com')).every((c) => c.auth === 'Bearer tok'));
  assert.ok(calls.every((c) => !/send|modify|delete|trash/.test(c.url)), 'read-only calls only');
});

test('waiting for the email prefers the one from this site', async () => {
  const mail = (from, subject, plain) => ({ from, subject, plain, html: '', date: Date.now() });
  const gmail = { recent: async () => [mail('Other <no-reply@other.com>', 'Your verification code', 'Code: 111111'), mail('Acme Careers <x@acme.com>', 'Acme: verify your email', 'Code: 222222')] };
  const r = await waitForVerification(gmail, { since: new Date(), hostHint: 'acme.wd5.myworkdayjobs.com', want: 'code', timeoutMs: 100, pause: async () => {} });
  assert.equal(r.code, '222222');
  const none = await waitForVerification({ recent: async () => [] }, { since: new Date(), timeoutMs: 30, pollMs: 5, pause: (ms) => new Promise((x) => setTimeout(x, ms)) });
  assert.equal(none, null);
});

test('each password is random and fits the rules a site states', () => {
  const kinds = (p) => [/[A-Z]/, /[a-z]/, /\d/, /[!@#$%]/].map((re) => re.test(p));
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const p = generatePassword();
    assert.equal(p.length, 16);
    assert.deepEqual(kinds(p), [true, true, true, true], p);
    assert.doesNotMatch(p, /(.)\1\1|[^A-Za-z0-9!@#$%]/, p);
    seen.add(p);
  }
  assert.equal(seen.size, 200, 'no two alike');
  const plain = generatePassword({ noSpecial: true, max: 12 });
  assert.equal(plain.length, 12);
  assert.match(plain, /^[A-Za-z0-9]+$/);
  assert.equal(generatePassword({ min: 20 }).length, 20);
  assert.equal(generatePassword({ max: 10 }).length, 10);
  // What sites say, Workday's list included.
  const workday = 'Password Requirements: An uppercase character An alphabetic character A lowercase character A special character A numeric character A minimum of 8 characters';
  assert.deepEqual(readRules(workday), { min: 8 });
  assert.deepEqual(readRules('Must be between 8 and 12 characters and must not contain special characters'), { min: 8, max: 12, noSpecial: true });
  assert.deepEqual(readRules('Password: no more than 14 characters'), { max: 14 });
  assert.deepEqual(readRules('', { minLength: 10, maxLength: 20 }), { min: 10, max: 20 });
  assert.deepEqual(readRules('Welcome to our careers site'), {});
});

test('accounts are kept per site with their password, which a later failed try does not erase', async () => {
  const db = await openTestDb(':memory:');
  assert.equal(siteKeyOf('https://www.Acme.wd5.myworkdayjobs.com/en-US/External/login'), 'acme.wd5.myworkdayjobs.com');
  saveAccount(db, { siteKey: 'acme.wd5.myworkdayjobs.com', site: 'workday', company: 'Acme', email: 'me@example.com', password: 'Pw-One-1!', status: 'needs_human', reason: 'No email yet' });
  const a = saveAccount(db, { siteKey: 'acme.wd5.myworkdayjobs.com', email: 'me@example.com', status: 'verified', reason: 'ok' });
  assert.equal(a.status, 'verified');
  assert.equal(a.company, 'Acme', 'an update keeps what it does not change');
  assert.equal(a.password, 'Pw-One-1!', 'no password given keeps the saved one');
  assert.ok(a.verified_at);
  assert.equal(saveAccount(db, { siteKey: 'acme.wd5.myworkdayjobs.com', email: 'me@example.com', password: 'Pw-Two-2!', status: 'verified' }).password, 'Pw-Two-2!');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n, 1);
  assert.equal(findAccount(db, 'other.example', 'me@example.com'), null);
  db.prepare("INSERT INTO answer_bank (user_id, id, q, answer, data, updated_at) VALUES (?, 'first_name', 'First name', 'Testy', '{}', 'x')").run(ADMIN);
  assert.deepEqual(profileFromBank(db), { firstName: 'Testy', lastName: '', phone: '' });
  // Another person has their own accounts and their own name: none of these.
  const other = addPerson(db, OTHER);
  assert.equal(findAccount(other, 'acme.wd5.myworkdayjobs.com', 'me@example.com'), null);
  assert.deepEqual(profileFromBank(other), { firstName: '', lastName: '', phone: '' });
  saveAccount(other, { siteKey: 'acme.wd5.myworkdayjobs.com', email: 'me@example.com', status: 'created' });
  assert.equal(findAccount(db, 'acme.wd5.myworkdayjobs.com', 'me@example.com').password, 'Pw-Two-2!');
  assert.equal(findAccount(other, 'acme.wd5.myworkdayjobs.com', 'me@example.com').password, null);
});

test('verification recovery rejects another tenant email link', async () => {
  const mail = host => ({ from: 'workday@example.com', subject: 'Verify account', html: '', plain: `Verify account https://${host}/verify?token=test` });
  const wanted = 'acme.wd5.myworkdayjobs.com';
  const result = await waitForVerification({ recent: async () => [mail('other.wd5.myworkdayjobs.com'), mail(wanted)] },
    { since: new Date(), want: 'link', expectedHost: wanted, timeoutMs: 100 });
  assert.equal(new URL(result.link).hostname, wanted);
});
