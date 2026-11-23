// Job-site accounts for Smart Filler (docs/site-accounts.md): passwords kept encrypted, each person's own, handed out
// only when they turned it on. Test data and test keys only.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { saveFillerSettings } from '../src/extCrawl.js';
import { createRunner } from '../src/runner.js';
import { HEADER } from '../src/shared/accessKey.js';
import { loadAccountsKey, open, seal } from '../src/siteAccounts.js';
import { createApp } from '../src/ui.js';
import { addPerson, ADMIN, KEY, OTHER, OTHER_KEY, openTestDb } from './helpers.js';

const SITE = 'cotality.wd1.myworkdayjobs.com';

test('a sealed password opens only with its key and for its own person and site', () => {
  const key = randomBytes(32);
  const sealed = seal(key, 'S3cret!pass', 'site-account:a:x.test:me@example.test');
  assert.ok(!sealed.includes('S3cret'));
  assert.equal(open(key, sealed, 'site-account:a:x.test:me@example.test'), 'S3cret!pass');
  assert.equal(open(randomBytes(32), sealed, 'site-account:a:x.test:me@example.test'), null);
  assert.equal(open(key, sealed, 'site-account:b:x.test:me@example.test'), null); // moved to another person's row
  const parts = sealed.split('.');
  parts[3] = Buffer.from('tampered').toString('base64url');
  assert.equal(open(key, parts.join('.'), 'site-account:a:x.test:me@example.test'), null);
});

test('the key file is made once and read back the same', () => {
  const root = mkdtempSync(join(tmpdir(), 'site-accounts-key-'));
  const first = loadAccountsKey(root);
  assert.equal(first.length, 32);
  assert.deepEqual(loadAccountsKey(root), first);
});

async function app() {
  const mine = await openTestDb(':memory:');
  const theirs = addPerson(mine, OTHER, { key: OTHER_KEY, name: 'Other Person', email: 'other@example.test' });
  const dir = mkdtempSync(join(tmpdir(), 'site-accounts-'));
  const runner = createRunner({ config: { root: '/proj' }, cliPath: '/proj/src/cli.js', historyPath: join(dir, 'runs.jsonl'), spawnImpl: () => { throw new Error('no runs'); } });
  const key = randomBytes(32);
  const server = createApp({ db: mine.raw, config: { root: '/proj', dbPath: join(dir, 'jobs.db') }, runner, schedule: async () => '', readPage: () => '',
    accessKey: KEY, gatewaySecret: 'g', accountsKey: key });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const as = (k) => async (path, body) => {
    const res = await fetch(base + path, body === undefined ? { headers: { [HEADER]: k } } : { method: 'POST', headers: { 'Content-Type': 'application/json', [HEADER]: k }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  return { mine, theirs, key, other: as(OTHER_KEY), admin: as(KEY), close: () => server.close() };
}

// On by default since work item 20261123-workday-account-creator (the owner's decision): off is what the person saved.
test('off when the person saved it off: no password is handed out and none can be saved', async () => {
  const f = await app();
  try {
    saveFillerSettings(f.theirs, { siteAccounts: false });
    const r = await f.other(`/ext/accounts/site?site=${SITE}`);
    assert.deepEqual(r.data, { enabled: false, email: 'other@example.test', password: null, status: null, site: SITE });
    assert.equal((await f.other('/ext/accounts/save', { site: SITE, password: 'Abcdef12!x', status: 'created' })).status, 409);
    assert.equal(f.mine.raw.prepare('SELECT COUNT(*) AS n FROM accounts').get().n, 0);
  } finally {
    f.close();
  }
});

test('on: a password is kept encrypted, given back to its person only, and the email is theirs or the one they chose', async () => {
  const f = await app();
  try {
    saveFillerSettings(f.theirs, { siteAccounts: true });
    assert.deepEqual((await f.other('/ext/accounts/save', { site: `www.${SITE.toUpperCase()}`, password: 'Abcdef12!xYz', status: 'created', reason: 'Form sent.' })).data,
      { saved: true, status: 'created', passwordSaved: true });
    const row = f.mine.raw.prepare('SELECT user_id, site_key, email, password, secret, status FROM accounts').get();
    assert.deepEqual({ ...row, secret: undefined }, { user_id: OTHER, site_key: SITE, email: 'other@example.test', password: null, secret: undefined, status: 'created' });
    assert.ok(row.secret.startsWith('v1.') && !row.secret.includes('Abcdef'));
    assert.deepEqual((await f.other(`/ext/accounts/site?site=${SITE}`)).data,
      { enabled: true, email: 'other@example.test', password: 'Abcdef12!xYz', status: 'created', site: SITE });
    // A later status keeps the password; the admin gets nothing of theirs.
    await f.other('/ext/accounts/save', { site: SITE, status: 'verified' });
    assert.equal((await f.other(`/ext/accounts/site?site=${SITE}`)).data.password, 'Abcdef12!xYz');
    saveFillerSettings(f.mine, { siteAccounts: true });
    assert.equal((await f.admin(`/ext/accounts/site?site=${SITE}`)).data.password, null);
    // Their chosen email is a different account: none saved for it yet.
    saveFillerSettings(f.theirs, { accountEmail: 'jobs@example.test' });
    assert.deepEqual((await f.other(`/ext/accounts/site?site=${SITE}`)).data, { enabled: true, email: 'jobs@example.test', password: null, status: null, site: SITE });
    assert.throws(() => saveFillerSettings(f.theirs, { accountEmail: 'not an email' }), /doesn't look like an email/);
    // Turned off again: nothing is handed out.
    saveFillerSettings(f.theirs, { siteAccounts: false, accountEmail: '' });
    assert.equal((await f.other(`/ext/accounts/site?site=${SITE}`)).data.password, null);
    assert.equal((await f.other('/ext/accounts/site?site=bad site')).status, 400);
    // The activity log never holds a password.
    assert.ok(!JSON.stringify(f.mine.raw.prepare('SELECT * FROM user_activity').all()).includes('Abcdef'));
  } finally {
    f.close();
  }
});

test('an admin\'s account made by the server\'s account creator is found as it was', async () => {
  const f = await app();
  try {
    saveFillerSettings(f.mine, { siteAccounts: true, accountEmail: 'admin-jobs@example.test' });
    f.mine.raw.prepare(`INSERT INTO accounts (user_id, site_key, site, email, password, status, created_at, updated_at)
      VALUES (?, ?, 'workday', 'admin-jobs@example.test', 'Plain0ld!pw', 'verified', 'x', 'x')`).run(ADMIN, SITE);
    assert.equal((await f.admin(`/ext/accounts/site?site=${SITE}`)).data.password, 'Plain0ld!pw');
  } finally {
    f.close();
  }
});
