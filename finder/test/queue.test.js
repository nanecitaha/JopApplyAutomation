import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb, recordCrawled, recordPoll, saveDescription, setStatus } from '../src/db.js';
import { moveJob } from '../src/queue.js';
import { createApp } from '../src/ui.js';
import { KEY, openTestDb } from './helpers.js';
import { HEADER } from '../src/shared/accessKey.js';

const ctx = { now: new Date('2026-11-07T12:00:00Z'), bigTech: [] };
const url = (n) => `https://job-boards.greenhouse.io/acme/jobs/${n}`;
const job = (n, postedAt, extra = {}) => ({ url: url(n), title: `Engineer ${n}`, company: 'Acme', source: 'test', searchUrl: 's', postedAt, ...extra });

// The apply order of one group, as job numbers.
const order = (db, status = 'New') =>
  db.prepare('SELECT url FROM my_jobs WHERE status = ? AND closed_at IS NULL ORDER BY queue_position').all(status).map((r) => Number(r.url.split('/').pop()));

async function queueOf(...days) {
  const db = await openTestDb(':memory:');
  recordCrawled(db, days.map((day, i) => job(i + 1, day && `2026-11-${String(day).padStart(2, '0')}T12:00:00Z`)), ctx);
  return db;
}

test('crawled jobs are placed newest posted first; a job with no date goes last', async () => {
  const db = await queueOf(3, 5, null, 1);
  assert.deepEqual(order(db), [2, 1, 4, 3]);
  recordCrawled(db, [job(5, '2026-11-04T00:00:00Z'), job(6, '2026-11-06T00:00:00Z'), job(7, null)], ctx);
  assert.deepEqual(order(db), [6, 2, 5, 1, 4, 3, 7]);
});

test('a job posted at the same time as another goes above it (newest found first)', async () => {
  const db = await queueOf(3);
  recordCrawled(db, [job(2, '2026-11-03T12:00:00Z')], ctx);
  assert.deepEqual(order(db), [2, 1]);
});

test('Move to top: the last job moved goes first; ReadyToApply jobs stay in their own group', async () => {
  const db = await queueOf(5, 4, 3, 2, 1);
  moveJob(db, { url: url(4), to: 'top' });
  moveJob(db, { url: url(5), to: 'top' });
  assert.deepEqual(order(db), [5, 4, 1, 2, 3]);
  setStatus(db, url(3), 'ReadyToApply');
  moveJob(db, { url: url(2), to: 'top' });
  assert.deepEqual(order(db), [2, 5, 4, 1]);
  assert.deepEqual(order(db, 'ReadyToApply'), [3]);
});

test('a new posting goes above moved jobs posted before it, and below ones posted after it', async () => {
  // Jobs 1-3 are from Nov 1-3. Move the Nov 1 job to the top, then the crawler finds Nov 5 and Nov 2 jobs.
  const db = await queueOf(3, 2, 1);
  moveJob(db, { url: url(3), to: 'top' });
  assert.deepEqual(order(db), [3, 1, 2]);
  recordCrawled(db, [job(4, '2026-11-05T12:00:00Z'), job(5, '2026-11-02T06:00:00Z')], ctx);
  // Nov 5 goes above the moved Nov 1 job. Walking down from the top, the moved Nov 1 job is the first one posted before
  // Nov 2, so the Nov 2 job lands right above it too.
  assert.deepEqual(order(db), [4, 5, 3, 1, 2]);
});

test('dragging puts a job before or after another, only inside its group', async () => {
  const db = await queueOf(5, 4, 3, 2);
  moveJob(db, { url: url(4), before: url(2) });
  assert.deepEqual(order(db), [1, 4, 2, 3]);
  moveJob(db, { url: url(1), after: url(3) });
  assert.deepEqual(order(db), [4, 2, 3, 1]);
  setStatus(db, url(3), 'ReadyToApply');
  assert.throws(() => moveJob(db, { url: url(1), before: url(3) }), /ReadyToApply jobs always stay above New jobs/);
  setStatus(db, url(2), 'NeedsHuman');
  assert.throws(() => moveJob(db, { url: url(2), to: 'top' }), /Only New and ReadyToApply/);
  assert.throws(() => moveJob(db, { url: url(1), before: url(2) }), /no longer in the queue/);
});

test('many moves into the same gap still keep the order (positions are spread out again when needed)', async () => {
  const db = await queueOf(3, 2, 1);
  // Each move halves the gap after job 1, so after about 40 moves the positions have to be spread out again.
  for (let i = 0; i < 80; i++) moveJob(db, { url: url(i % 2 ? 2 : 3), after: url(1) });
  assert.deepEqual(order(db), [1, 2, 3]);
  recordCrawled(db, [job(4, '2026-11-04T00:00:00Z')], ctx);
  assert.deepEqual(order(db), [4, 1, 2, 3]);
});

test('a repost moves the job by its new date; a date read again within a day, or an older one from a search page, does not', async () => {
  const db = await queueOf(5, 3, 1);
  moveJob(db, { url: url(3), to: 'top' });
  assert.deepEqual(order(db), [3, 1, 2]);
  // The description gives the exact time: a few hours off, so the job stays where you put it.
  saveDescription(db, url(3), { text: 'x', postedAt: '2026-11-01T20:00:00Z' });
  assert.deepEqual(order(db), [3, 1, 2]);
  // A search page shows job 3 as older than we know: rough dates never overwrite a known one.
  recordCrawled(db, [job(3, '2026-10-01T00:00:00Z')], ctx);
  assert.equal(db.prepare('SELECT posted_at AS p FROM my_jobs WHERE url = ?').get(url(3)).p, '2026-11-01T20:00:00Z');
  // Reposted on Nov 4: it moves to that date, above Nov 3.
  recordCrawled(db, [job(3, '2026-11-04T00:00:00Z')], ctx);
  assert.deepEqual(order(db), [1, 3, 2]);
  // A board API repost moves it as well.
  recordPoll(db, { ats: 'greenhouse', region: '', slug: 'acme' }, [1, 2, 3].map((n) => ({ url: url(n), ats: 'greenhouse', board: 'acme', company: 'Acme', title: `Engineer ${n}`, location: null, applyUrl: url(n), workplace: 'unknown', postedAt: n === 2 ? '2026-11-06T00:00:00Z' : null })), ctx);
  assert.deepEqual(order(db), [2, 1, 3]);
});

test('a job that joins a group (Needs you set back to New, New set to ReadyToApply) is placed by its posting date', async () => {
  const db = await queueOf(5, 3, 1);
  setStatus(db, url(2), 'NeedsHuman');
  moveJob(db, { url: url(3), to: 'top' });
  setStatus(db, url(2), 'New');
  assert.deepEqual(order(db), [2, 3, 1]); // Nov 3 walks past nothing: the moved Nov 1 job at the top is already earlier
  setStatus(db, url(1), 'ReadyToApply');
  setStatus(db, url(3), 'ReadyToApply');
  assert.deepEqual(order(db, 'ReadyToApply'), [1, 3]);
  // Setting the same status again doesn't move it.
  moveJob(db, { url: url(3), to: 'top' });
  setStatus(db, url(3), 'ReadyToApply');
  assert.deepEqual(order(db, 'ReadyToApply'), [3, 1]);
});

test('the job list: Queue (custom) is the apply order, other sorts only change the view; moves save through the API', async () => {
  const db = await queueOf(3, 5, 1);
  setStatus(db, url(3), 'Applied');
  setStatus(db, url(1), 'ReadyToApply');
  const app = createApp({ db, config: { root: '/proj' }, runner: {}, schedule: async () => '', readPage: () => '', now: () => ctx.now, accessKey: KEY });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  const list = async (sort) => (await (await fetch(`${base}/api/jobs${sort ? `?sort=${sort}` : ''}`, { headers: { [HEADER]: KEY } })).json()).jobs.map((j) => [Number(j.url.split('/').pop()), j.queued]);
  const post = (body) => fetch(`${base}/api/queue/move`, { method: 'POST', headers: { 'Content-Type': 'application/json', [HEADER]: KEY }, body: JSON.stringify(body) });
  try {
    assert.deepEqual(await list(), [[1, true], [2, true], [3, false]]);
    assert.deepEqual(await list('posted'), [[2, true], [1, true], [3, false]]);
    assert.deepEqual(await list('status'), [[2, true], [1, true], [3, false]]);
    assert.equal((await fetch(`${base}/api/jobs?sort=nope`, { headers: { [HEADER]: KEY } })).status, 400);
    recordCrawled(db, [job(4, '2026-11-02T00:00:00Z')], ctx);
    assert.deepEqual((await list()).map(([n]) => n), [1, 2, 4, 3]);
    assert.equal((await post({ url: url(4), to: 'top' })).status, 200);
    assert.deepEqual((await list()).map(([n]) => n), [1, 4, 2, 3]);
    const refused = await post({ url: url(3), to: 'top' });
    assert.equal(refused.status, 409);
    assert.match((await refused.json()).error, /Only New and ReadyToApply/);
    // Viewing by date posted never changes the apply order.
    await list('posted');
    assert.deepEqual(order(db), [4, 2]);
  } finally {
    app.close();
  }
});
