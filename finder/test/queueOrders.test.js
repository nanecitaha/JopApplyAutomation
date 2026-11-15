import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb, recordCrawled, setStatus } from '../src/db.js';
import { moveJob } from '../src/queue.js';
import { applySortToQueue, deleteQueueOrder, listQueueOrders, restoreQueueOrder, saveQueueOrder } from '../src/queueOrders.js';
import { jobSelection } from '../src/ui.js';
import { ADMIN, openTestDb } from './helpers.js';

const NOW = new Date('2026-11-14T12:00:00Z');
const job = (n, site, posted) => ({
  url: site === 'workday' ? `https://acme.wd5.myworkdayjobs.com/Acme/job/Austin-TX/Job-${n}_R${n}` : `https://job-boards.greenhouse.io/acme/jobs/${n}`,
  title: `Job ${n}`, company: 'Acme', source: 'test', searchUrl: null, postedAt: posted,
});
const queue = (db) => db.prepare("SELECT title FROM my_jobs WHERE closed_at IS NULL AND status IN ('ReadyToApply', 'New') ORDER BY CASE status WHEN 'ReadyToApply' THEN 0 ELSE 1 END, queue_position").all().map((r) => r.title);
const select = (params) => jobSelection(new URLSearchParams(params), ADMIN);

async function setup() {
  const db = await openTestDb(':memory:');
  recordCrawled(db, [job(1, 'greenhouse', '2026-11-10'), job(2, 'workday', '2026-11-12'), job(3, 'greenhouse', '2026-11-13'), job(4, 'workday', '2026-11-11')], { now: NOW, bigTech: [] });
  // A hand-made custom order: 1, 2, 3, 4.
  for (const n of [4, 3, 2, 1]) moveJob(db, { url: db.prepare('SELECT url FROM my_jobs WHERE title = ?').get(`Job ${n}`).url, to: 'top' });
  return db;
}

test('applying a filtered sort puts the matching queue jobs on top in that order; the rest keep their custom order', async () => {
  const db = await setup();
  assert.deepEqual(queue(db), ['Job 1', 'Job 2', 'Job 3', 'Job 4']);
  const r = applySortToQueue(db, { ...select({ site: 'workday', sort: 'posted' }), label: 'Date posted, only Workday' }, NOW);
  assert.equal(r.moved, 2);
  assert.deepEqual(queue(db), ['Job 2', 'Job 4', 'Job 1', 'Job 3']);
  const [backup] = listQueueOrders(db);
  assert.equal(backup.kind, 'backup');
  assert.equal(backup.jobs, 4);
  assert.equal(backup.name, 'Before sorting by Date posted, only Workday');
});

test('restoring a saved order brings the custom order back; a job added since is placed by date; the order replaced is kept', async () => {
  const db = await setup();
  const { id } = saveQueueOrder(db, { name: 'My order' }, NOW);
  applySortToQueue(db, { ...select({ sort: 'posted' }), label: 'Date posted' }, NOW);
  assert.deepEqual(queue(db), ['Job 3', 'Job 2', 'Job 4', 'Job 1']);
  recordCrawled(db, [job(5, 'greenhouse', '2026-11-14')], { now: NOW, bigTech: [] }); // newest posting
  setStatus(db, db.prepare("SELECT url FROM my_jobs WHERE title = 'Job 2'").get().url, 'Applied'); // left the queue
  const r = restoreQueueOrder(db, id, NOW);
  assert.deepEqual({ restored: r.restored, placedByDate: r.placedByDate }, { restored: 3, placedByDate: 1 });
  assert.deepEqual(queue(db), ['Job 5', 'Job 1', 'Job 3', 'Job 4']);
  assert.deepEqual(listQueueOrders(db).map((o) => o.name), ['Before restoring: My order', 'Before sorting by Date posted', 'My order']);
  assert.throws(() => restoreQueueOrder(db, 999, NOW), { status: 404 });
});

test('saved orders can be deleted, and only the last 20 backups are kept', async () => {
  const db = await setup();
  const { id } = saveQueueOrder(db, {}, NOW);
  for (let i = 0; i < 25; i++) applySortToQueue(db, { ...select({ sort: 'company' }), label: 'Company' }, NOW);
  const orders = listQueueOrders(db);
  assert.equal(orders.filter((o) => o.kind === 'backup').length, 20);
  assert.ok(orders.some((o) => o.id === id), 'a saved order is never pruned');
  deleteQueueOrder(db, id);
  assert.equal(listQueueOrders(db).some((o) => o.id === id), false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM queue_order_items WHERE order_id = ?').get(id).n, 0);
  assert.throws(() => deleteQueueOrder(db, id), { status: 404 });
});
