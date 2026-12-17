// Two people on one dashboard (docs/multi-user.md, "Keeping people apart"): each one sees and changes only their own
// list, searches, settings, applications, answers and queue orders, and the other's ids reach nothing. Test data only.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { recordCrawled, saveSearch } from '../src/db.js';
import { createRunner } from '../src/runner.js';
import { HEADER } from '../src/shared/accessKey.js';
import { saveQueueOrder } from '../src/queueOrders.js';
import { createApp, saveSettings } from '../src/ui.js';
import { addPerson, ADMIN, KEY, OTHER, OTHER_KEY, openTestDb } from './helpers.js';

const NOW = new Date('2026-11-15T12:00:00Z');
const gh = (n) => `https://job-boards.greenhouse.io/acme/jobs/${n}`;
const crawled = (n) => ({ url: gh(n), title: `Engineer ${n}`, company: 'Acme', location: 'Austin, TX', source: 'test', searchUrl: 'https://my.greenhouse.io/jobs/search?query=a' });
const GATEWAY = 'test-gateway-secret';

async function twoPeople() {
  const mine = await openTestDb(':memory:');
  const theirs = addPerson(mine, OTHER, { key: OTHER_KEY, name: 'Other Person' });
  // The admin found 1, 2 and 3; the other person found 3 and 4 (3 is one shared posting, with each one's own state).
  recordCrawled(mine, [crawled(1), crawled(2), crawled(3)], { now: NOW, bigTech: [] });
  recordCrawled(theirs, [crawled(3), crawled(4)], { now: NOW, bigTech: [] });
  saveSearch(mine, { label: 'Mine', url: 'https://my.greenhouse.io/jobs/search?query=mine', maxJobs: 10 }, NOW);
  saveSettings(mine, { titleInclude: 'admin words' });
  const order = saveQueueOrder(mine, { name: 'My order' }, NOW);
  mine.prepare("INSERT INTO applications (id, user_id, job_url, company, status, started_at) VALUES (1, ?, ?, 'Acme', 'needs_human', 'x')").run(ADMIN, gh(1));
  mine.prepare("INSERT INTO application_answers (id, user_id, application_id, question, answer, source, review, created_at) VALUES (1, ?, 1, 'Why us?', 'Mine', 'ai', 'pending', 'x')").run(ADMIN);
  mine.prepare("INSERT INTO answer_bank (user_id, id, q, answer, data, updated_at) VALUES (?, 'why', 'Why us?', 'Mine', '{}', 'x')").run(ADMIN);

  const dir = mkdtempSync(join(tmpdir(), 'auto-apply-people-'));
  const runner = createRunner({ config: { root: '/proj' }, cliPath: '/proj/src/cli.js', historyPath: join(dir, 'runs.jsonl'), spawnImpl: () => { throw new Error('no runs in this test'); }, now: () => NOW });
  const app = createApp({ db: mine.raw, config: { root: '/proj', dbPath: join(dir, 'jobs.db') }, runner, schedule: async () => 'Daily discovery: OFF (time 07:30)',
    readPage: () => '<html></html>', now: () => NOW, accessKey: KEY, gatewaySecret: GATEWAY });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  const as = (headers) => async (path, body) => {
    const res = await fetch(base + path, body === undefined ? { headers } : { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  return { mine, theirs, order, admin: as({ [HEADER]: KEY }), other: as({ [HEADER]: OTHER_KEY }), as, close: () => app.close() };
}

const urls = (r) => r.data.jobs.map((j) => Number(j.url.split('/').pop())).sort();

test('each person sees only their own jobs, searches, settings, applications, answers and queue orders', async () => {
  const f = await twoPeople();
  try {
    assert.deepEqual((await f.other('/api/me')).data, { id: OTHER, name: 'Other Person', role: 'user', via: 'dashboard' });
    assert.deepEqual(urls(await f.admin('/api/jobs')), [1, 2, 3]);
    assert.deepEqual(urls(await f.other('/api/jobs')), [3, 4]);
    assert.equal((await f.other('/api/summary')).data.open, 2);
    assert.deepEqual((await f.other('/api/searches')).data, []);
    assert.deepEqual((await f.other('/api/apply')).data.settings.title_include, []);
    // Their prepaid AI credit: none added yet; the admin has no wallet.
    assert.deepEqual((await f.other('/api/apply')).data.wallet, { added: 0, charged: 0, left: 0 });
    assert.equal((await f.admin('/api/apply')).data.wallet, null);
    f.mine.raw.prepare("INSERT INTO wallet_credits (user_id, amount_usd, at, by_user) VALUES (?, 10, 'x', ?)").run(OTHER, ADMIN);
    f.mine.raw.prepare("INSERT INTO billing (user_id, month, ai_calls, cost_usd, charge_usd) VALUES (?, '2026-11', 2, 1, 1.5)").run(OTHER);
    assert.deepEqual((await f.other('/api/apply')).data.wallet, { added: 10, charged: 1.5, left: 8.5 });
    // Their spending limit is held to their wallet, and the AI model isn't theirs to change; the admin's is neither.
    const saved = (await f.other('/api/settings', { spendLimit: 20, model: 'some-other-model' })).data;
    assert.deepEqual(saved.limitCapped, { asked: 20, set: 8.5 });
    assert.equal(saved.spend_limit_usd, 8.5);
    assert.equal(saved.ai_model, 'claude-haiku-5-5');
    assert.equal((await f.other('/api/settings', { spendLimit: 3 })).data.limitCapped, undefined);
    const mine = (await f.admin('/api/settings', { spendLimit: 50 })).data;
    assert.equal(mine.spend_limit_usd, 50);
    assert.equal(mine.limitCapped, undefined);
    assert.deepEqual((await f.other('/api/applications')).data, []);
    assert.equal((await f.other('/api/review')).status, 404); // the review list was removed
    assert.deepEqual((await f.other('/api/queue/orders')).data, []);
    assert.equal((await f.admin('/api/applications')).data.length, 1);
    assert.equal((await f.admin('/api/queue/orders')).data.length, 1);
  } finally {
    f.close();
  }
});

test("one person's ids reach none of the other's rows, and nothing of theirs changes", async () => {
  const f = await twoPeople();
  try {
    assert.equal((await f.other(`/api/job?url=${encodeURIComponent(gh(1))}`)).status, 404);
    assert.equal((await f.other('/api/application?id=1')).status, 404);
    assert.equal((await f.other('/api/application/resume?id=1')).status, 404);
    assert.equal((await f.other('/api/review', { id: 1, action: 'approve' })).status, 404);
    assert.equal((await f.other('/api/answer', { id: 1, answer: 'Theirs' })).status, 404);
    assert.equal((await f.other('/api/reapply', { id: 1 })).status, 404);
    assert.equal((await f.other('/api/status', { url: gh(1), status: 'Skipped' })).status, 400);
    assert.equal((await f.other('/api/queue/move', { url: gh(1), to: 'top' })).status, 404);
    assert.equal((await f.other('/api/queue/orders/restore', { id: f.order.id })).status, 404);
    assert.equal((await f.other('/api/queue/orders/delete', { id: f.order.id })).status, 404);
    const search = (await f.admin('/api/searches')).data[0];
    assert.equal((await f.other('/api/searches/delete', { id: search.id })).status, 404);
    assert.equal((await f.other('/api/run', { task: 'crawl', searchId: search.id, url: search.url })).status, 404);
    // The shared posting 3: their status is theirs alone.
    assert.equal((await f.other('/api/status', { url: gh(3), status: 'Skipped' })).status, 200);
    const status = (db, url) => db.prepare('SELECT status FROM user_jobs WHERE user_id = ? AND url = ?').get(db.uid, url).status;
    assert.equal(status(f.theirs, gh(3)), 'Skipped');
    assert.equal(status(f.mine, gh(3)), 'New');
    // Nothing of the admin's changed.
    assert.equal(status(f.mine, gh(1)), 'New');
    assert.equal(f.mine.prepare("SELECT review FROM application_answers WHERE id = 1").get().review, 'pending');
    assert.equal(f.mine.prepare('SELECT COUNT(*) AS n FROM saved_searches').get().n, 1);
    assert.equal(f.mine.prepare('SELECT COUNT(*) AS n FROM queue_orders').get().n, 1);
    assert.equal(f.mine.prepare("SELECT COUNT(*) AS n FROM answer_bank WHERE user_id = ?").get(OTHER).n, 0);
    // Who did what is recorded for the person who did it, by path and the URL or id it was about.
    const theirActivity = f.mine.raw.prepare('SELECT action, target FROM user_activity WHERE user_id = ? ORDER BY id').all(OTHER).map((r) => [r.action, r.target]);
    assert.ok(theirActivity.some(([action, target]) => action === 'dashboard/api/status' && target === gh(3)), JSON.stringify(theirActivity));
    assert.equal(f.mine.raw.prepare('SELECT COUNT(*) AS n FROM user_activity WHERE user_id = ?').get(ADMIN).n, 0);
  } finally {
    f.close();
  }
});

test('the shared boards, the schedule and closing the app are for the admin only', async () => {
  const f = await twoPeople();
  try {
    // Someone else's board is their own (their Smart Filler reads it); the shared list the server polls is unchanged.
    const followed = await f.other('/api/boards', { url: 'https://jobs.lever.co/acme' });
    assert.equal(followed.status, 200);
    assert.deepEqual(followed.data.boards.map((b) => b.label), ['lever/acme']);
    assert.deepEqual((await f.admin('/api/boards')).data, []);
    assert.equal((await f.other('/api/boards/delete', { ats: 'lever', slug: 'other' })).status, 404);
    assert.equal((await f.other('/api/schedule', { action: 'on' })).status, 403);
    assert.equal((await f.other('/api/app/close', {})).status, 403);
    assert.equal((await f.other('/api/app')).status, 403); // the app's processes and setup checks
    assert.equal((await f.admin('/api/app')).status, 200);
    assert.equal((await f.other('/api/boards')).status, 200); // seeing them is fine
    assert.equal((await f.admin('/api/boards', { url: 'https://jobs.lever.co/acme' })).status, 200);
  } finally {
    f.close();
  }
});

test('a request is only ever the person it proves, never someone else', async () => {
  const f = await twoPeople();
  try {
    assert.equal((await f.as({})('/api/me')).status, 401);
    assert.equal((await f.as({ [HEADER]: 'wrong-key' })('/api/me')).status, 401);
    // The gateway names the person only with its secret; a wrong or missing secret is no one, not a fallback.
    assert.equal((await f.as({ 'X-Job-Apply-Gateway': 'nope', 'X-Job-Apply-User': ADMIN })('/api/me')).status, 401);
    assert.equal((await f.as({ 'X-Job-Apply-User': ADMIN })('/api/me')).status, 401);
    assert.equal((await f.as({ 'X-Job-Apply-Gateway': GATEWAY, 'X-Job-Apply-User': OTHER })('/api/me')).data.id, OTHER);
    assert.deepEqual((await f.as({ 'X-Job-Apply-Gateway': GATEWAY, 'X-Job-Apply-User': ADMIN })('/api/me')).data, { id: ADMIN, name: 'Test Admin', role: 'admin', via: 'gateway' });
    assert.equal((await f.as({ 'X-Job-Apply-Gateway': GATEWAY, 'X-Job-Apply-User': 'nobody' })('/api/me')).status, 401);
    // A person who is removed, or not approved yet, is no one, whatever key or gateway header they bring.
    f.mine.raw.prepare("UPDATE users SET status = 'removed' WHERE id = ?").run(OTHER);
    assert.equal((await f.other('/api/me')).status, 401);
    assert.equal((await f.as({ 'X-Job-Apply-Gateway': GATEWAY, 'X-Job-Apply-User': OTHER })('/api/me')).status, 401);
  } finally {
    f.close();
  }
});

test('a crawl from the dashboard runs for the person who started it, and only they see or stop it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-apply-people-run-'));
  const spawned = [];
  const runner = createRunner({ config: { root: '/proj', crawl: { maxJobs: 200 } }, cliPath: '/proj/src/cli.js', historyPath: join(dir, 'runs.jsonl'), now: () => NOW,
    spawnImpl: (command, args, options) => {
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => child.emit('close', null, 'SIGTERM') });
      spawned.push({ args, env: options.env, child });
      return child;
    } });
  runner.start('crawl', { url: 'https://my.greenhouse.io/jobs/search?query=a' }, { user: OTHER });
  assert.equal(spawned[0].env.JOB_APPLY_USER, OTHER);
  assert.equal(runner.snapshot(OTHER).running, true);
  assert.deepEqual({ running: runner.snapshot(ADMIN).running, busy: runner.snapshot(ADMIN).busy, lines: runner.snapshot(ADMIN).lines }, { running: false, busy: true, lines: [] });
  assert.throws(() => runner.stop(ADMIN), /Nothing of yours/);
  assert.throws(() => runner.start('describe', {}, { user: ADMIN }), /Someone else's search/);
  runner.stop(OTHER);
  assert.equal(runner.recent(8, ADMIN).length, 0);
  assert.equal(runner.recent(8, OTHER).length, 1);
});

// Clear queue and Remove selected: jobs become Skipped for that person only, and a later search doesn't bring them back.
test('Clear queue and Remove selected skip only the asker\'s own jobs, and searches don\'t add them back', async () => {
  const f = await twoPeople();
  const status = (db, n) => db.prepare('SELECT status FROM user_jobs WHERE user_id = ? AND url = ?').get(db.uid, gh(n))?.status;
  try {
    f.mine.prepare("UPDATE user_jobs SET status = 'Applied' WHERE user_id = ? AND url = ?").run(ADMIN, gh(2));
    // Remove selected: the other person ticks their 4 and the admin's 1 (not theirs): only 4 changes.
    assert.deepEqual((await f.other('/api/jobs/skip', { urls: [gh(4), gh(1)] })).data, { skipped: 1 });
    assert.equal(status(f.theirs, 4), 'Skipped');
    assert.equal(status(f.mine, 1), 'New');
    assert.equal((await f.other('/api/jobs/skip', { urls: [] })).status, 400);
    // An Applied job stays Applied, even when ticked.
    assert.deepEqual((await f.admin('/api/jobs/skip', { urls: [gh(2)] })).data, { skipped: 0 });
    assert.equal(status(f.mine, 2), 'Applied');
    // Clear queue: every New and ReadyToApply job of the asker, nobody else's.
    f.mine.prepare("UPDATE user_jobs SET status = 'ReadyToApply' WHERE user_id = ? AND url = ?").run(ADMIN, gh(3));
    assert.deepEqual((await f.admin('/api/queue/clear', {})).data, { skipped: 2 }); // 1 New, 3 ReadyToApply
    assert.deepEqual([status(f.mine, 1), status(f.mine, 2), status(f.mine, 3)], ['Skipped', 'Applied', 'Skipped']);
    assert.equal(status(f.theirs, 3), 'New');
    assert.equal((await f.admin('/api/summary')).data.queue, 0); // "My queue"; "Open jobs" counts every open posting
    // The same jobs found again by a search stay Skipped; a new one comes in as New.
    const again = recordCrawled(f.mine, [crawled(1), crawled(3), crawled(9)], { now: NOW, bigTech: [] });
    assert.equal(again.added, 1);
    assert.deepEqual([status(f.mine, 1), status(f.mine, 3), status(f.mine, 9)], ['Skipped', 'Skipped', 'New']);
    // And one can be put back.
    assert.equal((await f.admin('/api/status', { url: gh(1), status: 'New' })).data.status, 'New');
  } finally {
    f.close();
  }
});
