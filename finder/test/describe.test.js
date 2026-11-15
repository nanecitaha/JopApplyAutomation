import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadBigTech, loadConfig } from '../src/config.js';
import { openDb, recordCrawled, setStatus } from '../src/db.js';
import { describeJobs, formatDescribe } from '../src/describe.js';
import { openTestDb } from './helpers.js';

const bigTech = loadBigTech(loadConfig());
const NOW = new Date('2026-11-03T12:00:00Z');
const noSleep = async () => {};
const board = (id) => `https://job-boards.greenhouse.io/acme/jobs/${id}`;

const BODY = `&lt;h2&gt;Requirements&lt;/h2&gt;&lt;ul&gt;${'&lt;li&gt;Experience with C# and .NET test automation frameworks&lt;/li&gt;'.repeat(12)}&lt;/ul&gt;`;
const apiJob = (extra = {}) => ({ title: 'SDET', company_name: 'Acme Corp', location: { name: 'Austin, Texas, United States' }, first_published: '2026-10-30T00:00:00Z', updated_at: '2026-11-01T00:00:00Z', content: BODY, ...extra });

// Fake Greenhouse API keyed by job id; records which ids were requested.
function fakeApi(byId) {
  const requested = [];
  const fetchImpl = async (url) => {
    const id = url.split('/').pop();
    requested.push(id);
    const reply = byId[id] ?? { status: 404 };
    return { ok: !reply.status || reply.status < 400, status: reply.status ?? 200, json: async () => reply.body ?? reply };
  };
  return { fetchImpl, requested };
}

// 101-104 are in the queue; 105 you marked Applied; 106 is a special-care company (manualOnly).
async function seeded(dbPath = ':memory:') {
  const db = await openTestDb(dbPath);
  const item = (id, title, extra = {}) => ({ url: board(id), title, company: null, location: 'Austin, TX', workplace: 'unknown', source: 'my.greenhouse.io', searchUrl: 's', postedAt: '2026-10-31T00:00:00.000Z', ...extra });
  recordCrawled(db, [item(101, 'SDET'), item(102, 'SDET II'), item(103, 'QA Engineer'), item(104, 'Software Engineer in Test'), item(105, 'Hotel Manager'), item(106, 'SDET', { company: 'Amazon Web Services' })], { now: NOW, bigTech });
  setStatus(db, board(105), 'Applied');
  return db;
}

test('describe fills the queue only: stores text, refines fields, closes 404s, records other failures', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-apply-desc-'));
  const db = await seeded(join(dir, 'jobs.db'));
  const { fetchImpl, requested } = fakeApi({ 101: apiJob(), 102: { status: 404 }, 103: { status: 500 }, 104: apiJob({ content: '&lt;p&gt;too short&lt;/p&gt;' }) });
  const outcome = await describeJobs({ db, fetchImpl, sleep: noSleep, now: () => NOW });

  assert.deepEqual(requested.sort(), ['101', '102', '103', '104']); // not the Applied job, not the manualOnly one
  assert.deepEqual({ described: outcome.described, closed: outcome.closed, failed: outcome.failed.length }, { described: 1, closed: 1, failed: 2 });

  const job = db.prepare('SELECT company, location, region, posted_at FROM my_jobs WHERE url = ?').get(board(101));
  assert.deepEqual({ ...job }, { company: 'Acme Corp', location: 'Austin, Texas, United States', region: 'us', posted_at: '2026-10-30T00:00:00Z' }); // the API's exact date replaces the card's approximate one
  const details = db.prepare('SELECT description, description_file, describe_error, updated_at FROM job_details WHERE url = ?').get(board(101));
  assert.match(details.description, /^Requirements\n\n\* Experience with C# and \.NET/);
  assert.equal(details.describe_error, null);
  assert.equal(details.updated_at, '2026-11-01T00:00:00Z');
  assert.equal(readFileSync(join(dir, details.description_file), 'utf8'), `${details.description}\n`);
  assert.match(details.description_file, /^descriptions\/Greenhouse_acme_101\.txt$/);

  assert.ok(db.prepare('SELECT closed_at FROM my_jobs WHERE url = ?').get(board(102)).closed_at);
  assert.match(db.prepare('SELECT describe_error FROM job_details WHERE url = ?').get(board(103)).describe_error, /HTTP 500/);
  assert.match(db.prepare('SELECT describe_error FROM job_details WHERE url = ?').get(board(104)).describe_error, /Could not read the full posting/);
  assert.equal(db.prepare('SELECT description FROM job_details WHERE url = ?').get(board(105)).description, null);
  assert.ok(!existsSync(join(dir, 'descriptions', 'Greenhouse_acme_105.txt')));
  assert.match(formatDescribe(outcome), /Described 1 jobs .* 1 found closed, 2 failed\./);
});

test('a second run retries only what failed; --all also covers Applied and manualOnly jobs; --limit caps a run', async () => {
  const db = await seeded();
  const first = fakeApi({ 101: apiJob(), 102: apiJob(), 103: { status: 500 }, 104: apiJob() });
  await describeJobs({ db, fetchImpl: first.fetchImpl, sleep: noSleep, now: () => NOW });

  const second = fakeApi({ 103: apiJob() });
  const retry = await describeJobs({ db, fetchImpl: second.fetchImpl, sleep: noSleep, now: () => NOW });
  assert.deepEqual(second.requested, ['103']);
  assert.equal(retry.described, 1);

  const third = fakeApi({ 105: apiJob({ title: 'Hotel Manager' }), 106: apiJob() });
  const all = await describeJobs({ db, all: true, fetchImpl: third.fetchImpl, sleep: noSleep, now: () => NOW });
  assert.deepEqual(third.requested.sort(), ['105', '106']);
  assert.equal(all.described, 2);
  assert.equal(db.prepare('SELECT status FROM my_jobs WHERE url = ?').get(board(105)).status, 'Applied'); // describing never touches status

  const fresh = await seeded();
  const capped = fakeApi({ 101: apiJob(), 102: apiJob(), 103: apiJob(), 104: apiJob() });
  const limited = await describeJobs({ db: fresh, limit: 2, fetchImpl: capped.fetchImpl, sleep: noSleep, now: () => NOW });
  assert.equal(limited.described, 2);
  assert.equal(capped.requested.length, 2);
});

test('describe stops politely on a rate limit and says how many jobs were left', async () => {
  const db = await seeded();
  const { fetchImpl } = fakeApi({ 101: apiJob(), 102: { status: 429 }, 103: apiJob(), 104: apiJob() });
  const outcome = await describeJobs({ db, fetchImpl, sleep: noSleep, now: () => NOW });
  assert.equal(outcome.stoppedEarly, true);
  assert.equal(outcome.described, 1);
  assert.equal(outcome.remaining, 2);
  assert.match(formatDescribe(outcome), /Stopped early after a rate limit; 2 jobs were not tried/);
});
