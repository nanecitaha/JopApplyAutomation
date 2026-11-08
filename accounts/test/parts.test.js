import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGmail, extractCode, extractLink, waitForVerification } from '../src/gmail.js';
import { passwordRef, readPassword } from '../src/secrets.js';
import { findAccount, openDb, profileFromBank, saveAccount, siteKeyOf } from '../src/store.js';

test('codes and links are read out of verification emails', () => {
  assert.equal(extractCode('Your verification code is: 482913'), '482913');
  assert.equal(extractCode('Enter the one-time passcode 7F3K9Q to continue.'), '7F3K9Q');
  assert.equal(extractCode('Use this code\n\n  123456\n\nIt expires soon.'), '123456');
  assert.equal(extractCode('Thanks for creating your account at Acme.'), null);
  assert.equal(extractCode('Your code is ACCOUNT'), null, 'a word is not a code');
  assert.equal(extractLink('<a href="https://x.com/unsubscribe">u</a><a href="https://acme.wd5.myworkdayjobs.com/en-US/verify?token=1&amp;a=2">Verify</a>', '', 'acme.wd5.myworkdayjobs.com'),
    'https://acme.wd5.myworkdayjobs.com/en-US/verify?token=1&a=2');
  assert.equal(extractLink('', 'Confirm here: https://other.example/confirm?t=9 and https://acme.com/activate/7', 'careers.acme.com'), 'https://acme.com/activate/7');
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

test('the password comes from private/.env or the Keychain, and errors never contain it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acct-'));
  writeFileSync(join(dir, '.env'), 'ANTHROPIC_API_KEY=x\nJOB_SITE_PASSWORD="S3cret-pass"\n');
  const envConfig = { passwordSource: 'env', envFile: join(dir, '.env') };
  assert.equal(readPassword(envConfig, { env: {} }), 'S3cret-pass');
  assert.equal(passwordRef(envConfig), 'env:JOB_SITE_PASSWORD');
  assert.throws(() => readPassword({ passwordSource: 'env', envFile: join(dir, 'none') }, { env: {} }), /JOB_SITE_PASSWORD=/);
  const kc = { passwordSource: 'keychain', keychainService: 'job-apply-sites', email: 'me@example.com' };
  let args = null;
  assert.equal(readPassword(kc, { exec: (cmd, a) => { args = [cmd, ...a]; return 'From-Keychain\n'; } }), 'From-Keychain');
  assert.deepEqual(args, ['security', 'find-generic-password', '-s', 'job-apply-sites', '-a', 'me@example.com', '-w']);
  assert.equal(passwordRef(kc), 'keychain:job-apply-sites');
});

test('accounts are kept per site, updated in place, and never hold a password', async () => {
  const db = await openDb(':memory:');
  assert.equal(siteKeyOf('https://www.Acme.wd5.myworkdayjobs.com/en-US/External/login'), 'acme.wd5.myworkdayjobs.com');
  saveAccount(db, { siteKey: 'acme.wd5.myworkdayjobs.com', site: 'workday', company: 'Acme', email: 'me@example.com', passwordRef: 'keychain:job-apply-sites', status: 'needs_human', reason: 'CAPTCHA' });
  const a = saveAccount(db, { siteKey: 'acme.wd5.myworkdayjobs.com', email: 'me@example.com', passwordRef: 'keychain:job-apply-sites', status: 'verified', reason: 'ok' });
  assert.equal(a.status, 'verified');
  assert.equal(a.company, 'Acme', 'an update keeps what it does not change');
  assert.ok(a.verified_at);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n, 1);
  const columns = db.prepare('PRAGMA table_info(accounts)').all().map((c) => c.name);
  assert.ok(!columns.some((c) => c === 'password'), 'no password column');
  assert.equal(findAccount(db, 'other.example', 'me@example.com'), null);
  db.prepare("INSERT INTO answer_bank (id, q, answer, data, updated_at) VALUES ('first_name', 'First name', 'Testy', '{}', 'x')").run();
  assert.deepEqual(profileFromBank(db), { firstName: 'Testy', lastName: '', phone: '' });
});
