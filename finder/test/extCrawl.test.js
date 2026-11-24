// Searches run in each person's own Smart Filler (docs/phase-2-extension.md, section 4): the website asks, the
// extension reads and sends, and the dashboard keeps the rules and saves for that person only. Test data only; the
// extension is played by plain requests here, as the gateway forwards them.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { saveSearch } from '../src/db.js';
import { RULES } from '../src/extCrawl.js';
import { createRunner } from '../src/runner.js';
import { HEADER } from '../src/shared/accessKey.js';
import { createApp } from '../src/ui.js';
import { addPerson, ADMIN, KEY, OTHER, OTHER_KEY, openTestDb } from './helpers.js';

const GATEWAY = 'test-gateway-secret';
const SEARCH = 'https://www.linkedin.com/jobs/search/?keywords=engineer';
const card = (n) => ({ url: `https://www.linkedin.com/jobs/view/${n}/`, title: `Engineer ${n}`, company: 'Acme', location: 'Remote', workMode: 'Remote', posted: '1 day ago', postedDate: null });
const cards = (from, count) => Array.from({ length: count }, (_, i) => card(from + i));
const lever = (n) => ({ url: `https://jobs.lever.co/acme/${n}`, applyUrl: `https://jobs.lever.co/acme/${n}/apply`, externalId: String(n), company: null,
  title: `Lever job ${n}`, location: 'Remote', country: 'US', workplace: 'remote', postedAt: '2026-11-01T00:00:00Z', text: `About job ${n}`, ats: 'lever', slug: 'acme', board: 'acme' });

async function setUp() {
  const clock = { t: new Date('2026-11-15T12:00:00Z') };
  const mine = await openTestDb(':memory:');
  const theirs = addPerson(mine, OTHER, { key: OTHER_KEY, name: 'Other Person' });
  mine.raw.prepare("INSERT INTO boards (ats, region, slug, first_seen) VALUES ('lever', '', 'acme', 'x')").run();
  const search = saveSearch(theirs, { label: 'Engineers', url: SEARCH, maxJobs: 500 }, clock.t);
  const dir = mkdtempSync(join(tmpdir(), 'auto-apply-ext-'));
  const started = [];
  const runner = createRunner({ config: { root: '/proj' }, cliPath: '/proj/src/cli.js', historyPath: join(dir, 'runs.jsonl'),
    spawnImpl: (cmd, args) => { started.push(args); throw new Error('no runs in this test'); }, now: () => clock.t });
  writeFileSync(join(dir, 'bigTech.json'), '[]');
  const app = createApp({ db: mine.raw, config: { root: '/proj', dbPath: join(dir, 'jobs.db'), bigTechFile: join(dir, 'bigTech.json') }, runner, schedule: async () => '',
    readPage: () => '<html></html>', now: () => clock.t, accessKey: KEY, gatewaySecret: GATEWAY });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  const as = (headers) => async (path, body) => {
    const res = await fetch(base + path, body === undefined ? { headers } : { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const through = (id) => as({ 'X-Job-Apply-Gateway': GATEWAY, 'X-Job-Apply-User': id });
  return { mine, theirs, clock, search, started, other: through(OTHER), admin: through(ADMIN), adminKey: as({ [HEADER]: KEY }), close: () => app.close() };
}

const listOf = (db, id) => db.raw.prepare('SELECT url FROM user_jobs WHERE user_id = ? ORDER BY url').all(id).map((r) => r.url);

test('the website sends searches to the person\'s Smart Filler, never to the server, and one Chrome takes each', async () => {
  const f = await setUp();
  try {
    // No Chrome has Smart Filler yet: the search is kept, and the answer says plainly that nothing can run it yet.
    const asked = await f.other('/api/run', { task: 'crawl', searchId: f.search });
    assert.equal(asked.status, 200);
    assert.deepEqual([asked.data.queued, asked.data.setup], [true, true]);
    assert.match(asked.data.message, /isn't in your Chrome yet/);
    f.mine.raw.prepare("INSERT INTO user_devices (user_id, device, first_seen_at, last_seen_at, signed_in_at) VALUES (?, 'chrome-a', 'x', 'x', 'x')").run(OTHER);
    const again = await f.other('/api/run', { task: 'crawl', searchId: f.search });
    assert.equal(again.data.setup, undefined);
    assert.match(again.data.message, /^Sent to Smart Filler/);
    assert.equal(f.started.length, 0); // nothing started on the server
    const waiting = (await f.other('/ext/crawl/requests')).data;
    assert.deepEqual(waiting.map((r) => [r.kind, r.detail.url]), [['crawl', SEARCH]]);
    assert.deepEqual((await f.admin('/ext/crawl/requests')).data, []); // only theirs
    assert.equal((await f.other('/ext/crawl/requests/taken', { id: waiting[0].id, device: 'chrome-a' })).status, 200);
    assert.equal((await f.other('/ext/crawl/requests/taken', { id: waiting[0].id, device: 'chrome-b' })).status, 409);
    // The server's own work on job sites is for admins only.
    assert.equal((await f.other('/api/run', { task: 'describe' })).status, 403);
    // An admin chooses: "my Chrome" goes to their Smart Filler too.
    assert.equal((await f.admin('/api/run', { task: 'findJobs', where: 'chrome' })).data.queued, true);
    assert.equal(f.started.length, 0);
    const status = (await f.other('/api/ext/status')).data;
    assert.equal(status.admin, false);
    assert.equal(status.devices, 1);
  } finally {
    f.close();
  }
});

test('a crawl is 50 new jobs per search, 4 searches back to back and 200 jobs, then apply and wait 6 hours', async () => {
  const f = await setUp();
  try {
    let crawl = null;
    for (let i = 0; i < RULES.perCrawl; i++) {
      const start = await f.other('/ext/crawl/run/start', { kind: 'search', searchId: f.search, crawl, device: 'chrome-a' });
      assert.equal(start.status, 200, JSON.stringify(start.data));
      assert.equal(start.data.maxNew, 50);
      crawl = start.data.crawl;
      const sent = await f.other('/ext/crawl/jobs', { runId: start.data.runId, jobs: cards(i * 100, 60) });
      assert.deepEqual([sent.data.added, sent.data.refused, sent.data.left, sent.data.needApplyLink.length], [50, 10, 0, 50]);
      assert.equal((await f.other('/ext/crawl/run/finish', { runId: start.data.runId, status: 'ok' })).status, 200);
    }
    assert.equal(listOf(f.mine, OTHER).length, 200);
    assert.equal(listOf(f.mine, ADMIN).length, 0); // nobody else's list
    const fifth = await f.other('/ext/crawl/run/start', { kind: 'search', searchId: f.search, crawl });
    assert.equal(fifth.status, 409);
    // A new crawl: not within 6 hours, and not before an application was started.
    const soon = await f.other('/ext/crawl/run/start', { kind: 'search', searchId: f.search });
    assert.equal(soon.status, 409);
    assert.match(soon.data.error, /6 hours/);
    assert.equal((await f.other('/api/run', { task: 'crawl', searchId: f.search })).status, 409);
    f.clock.t = new Date(f.clock.t.getTime() + 7 * 3600_000);
    const unapplied = await f.other('/ext/crawl/run/start', { kind: 'search', searchId: f.search });
    assert.match(unapplied.data.error, /Start applying/);
    f.mine.raw.prepare("INSERT INTO applications (user_id, job_url, status, started_at) VALUES (?, ?, 'applied', ?)").run(OTHER, card(0).url.replace(/\/$/, ''), f.clock.t.toISOString());
    assert.equal((await f.other('/ext/crawl/run/start', { kind: 'search', searchId: f.search })).status, 200);
  } finally {
    f.close();
  }
});

test('500 open jobs stop searching until some are applied to; admins have no limits', async () => {
  const f = await setUp();
  try {
    const insert = f.mine.raw.prepare("INSERT INTO jobs (url, ats, board, title, first_seen, last_seen) VALUES (?, 'other', 'x', 'Job', 'x', 'x')");
    const mine = f.mine.raw.prepare("INSERT INTO user_jobs (user_id, url, status, added_at, updated_at) VALUES (?, ?, 'New', 'x', 'x')");
    for (let i = 0; i < RULES.maxOpen; i++) {
      insert.run(`https://example.test/job/${i}`);
      mine.run(OTHER, `https://example.test/job/${i}`);
    }
    const refused = await f.other('/ext/crawl/run/start', { kind: 'search', searchId: f.search });
    assert.equal(refused.status, 409);
    assert.match(refused.data.error, /500 jobs waiting/);
    // The admin: a search's own Max jobs, no crawl limit, no waiting.
    saveSearch(f.mine, { label: 'Admin', url: SEARCH, maxJobs: 80 }, f.clock.t);
    const id = (await f.admin('/api/searches')).data[0].id;
    let crawl = null;
    for (let i = 0; i < 6; i++) {
      const start = await f.admin('/ext/crawl/run/start', { kind: 'search', searchId: id, crawl });
      assert.equal(start.status, 200);
      crawl = start.data.crawl;
      assert.equal((await f.admin('/ext/crawl/jobs', { runId: start.data.runId, jobs: cards(1000 + i * 100, 70) })).data.added, 70);
      await f.admin('/ext/crawl/run/finish', { runId: start.data.runId });
    }
    assert.equal((await f.admin('/ext/crawl/run/start', { kind: 'search', searchId: id })).status, 200);
  } finally {
    f.close();
  }
});

test('boards: a person starts with the admin\'s list, reads them in parts, and only their own list gets the jobs', async () => {
  const f = await setUp();
  try {
    const plan = (await f.other('/ext/crawl/plan')).data;
    assert.deepEqual(plan.boards, [{ ats: 'lever', region: '', slug: 'acme' }]);
    assert.equal(plan.admin, false);
    assert.deepEqual(plan.searches.map((s) => s.url), [SEARCH]);
    // An old posting the board no longer lists is closed with the last part.
    f.mine.raw.prepare("INSERT INTO jobs (url, ats, board, title, first_seen, last_seen) VALUES ('https://jobs.lever.co/acme/old', 'lever', 'acme', 'Old', 'x', '2026-01-01')").run();
    const start = await f.other('/ext/crawl/run/start', { kind: 'board', board: { ats: 'lever', slug: 'acme' } });
    assert.equal(start.status, 200);
    const one = await f.other('/ext/crawl/boards', { runId: start.data.runId, jobs: Array.from({ length: 40 }, (_, i) => lever(i)), last: false });
    assert.deepEqual([one.data.added, one.data.closed], [40, 0]);
    const two = await f.other('/ext/crawl/boards', { runId: start.data.runId, jobs: Array.from({ length: 30 }, (_, i) => lever(100 + i)), last: true });
    assert.deepEqual([two.data.added, two.data.closed], [10, 1]); // 50 for one board
    assert.equal(listOf(f.mine, OTHER).length, 50);
    assert.equal(listOf(f.mine, ADMIN).length, 0);
    assert.equal(f.mine.raw.prepare("SELECT description FROM job_details WHERE url = 'https://jobs.lever.co/acme/5'").get().description, 'About job 5');
    // A board that isn't theirs, or a site that isn't the board's: nothing.
    assert.equal((await f.other('/ext/crawl/run/start', { kind: 'board', board: { ats: 'ashby', slug: 'nope' }, crawl: start.data.crawl })).status, 404);
    // Their own boards are theirs only.
    await f.other('/api/boards', { url: 'https://jobs.ashbyhq.com/beta' });
    assert.deepEqual((await f.other('/ext/crawl/plan')).data.boards.map((b) => b.slug).sort(), ['acme', 'beta']);
    assert.deepEqual((await f.admin('/ext/crawl/plan')).data.boards.map((b) => b.slug), ['acme']);
  } finally {
    f.close();
  }
});

test('Apply links and postings are saved for the person\'s own jobs only, and the work left is listed', async () => {
  const f = await setUp();
  try {
    const start = await f.other('/ext/crawl/run/start', { kind: 'search', searchId: f.search });
    const sent = await f.other('/ext/crawl/jobs', { runId: start.data.runId, jobs: cards(1, 3) });
    const [a, b] = sent.data.needApplyLink;
    assert.deepEqual((await f.other('/ext/crawl/work')).data.applyLinks.length, 3);
    const links = await f.other('/ext/crawl/apply-links', { items: [{ url: a, applyUrl: 'https://job-boards.greenhouse.io/acme/jobs/77' }, { url: b, applyUrl: null },
      { url: 'https://www.linkedin.com/jobs/view/999', applyUrl: 'https://evil.test/x' }] });
    assert.deepEqual(links.data, { set: 1, duplicate: 0, none: 1, skipped: 1 });
    assert.equal(f.mine.raw.prepare('SELECT ats FROM jobs WHERE url = ?').get(a).ats, 'greenhouse');
    assert.deepEqual((await f.other('/ext/crawl/work')).data.applyLinks.length, 1);
    // Now a Greenhouse job without a description: read where it is applied to.
    assert.deepEqual((await f.other('/ext/crawl/work')).data.postings, [{ url: a, read: 'https://job-boards.greenhouse.io/acme/jobs/77' }]);
    const postings = await f.other('/ext/crawl/postings', { items: [{ url: a, posting: { text: 'We build things.', location: 'Austin, TX' } },
      { url: 'https://example.test/not-mine', posting: { text: 'x' } }] });
    assert.deepEqual(postings.data, { described: 1, closed: 0, failed: 0, skipped: 1 });
    assert.deepEqual((await f.other('/ext/crawl/work')).data.postings, []);
    // Another person's run can't be used.
    assert.equal((await f.admin('/ext/crawl/jobs', { runId: start.data.runId, jobs: [] })).status, 404);
  } finally {
    f.close();
  }
});

test('Smart Filler\'s settings are kept on the website for each person, checked, and read by the extension', async () => {
  const f = await setUp();
  try {
    // Job-site accounts start on (docs/site-accounts.md; the owner's decision, work item 20261123-workday-account-creator).
    assert.deepEqual((await f.other('/ext/crawl/settings')).data, { resumeMode: 'tailor', tailorTimeout: 180, threshold: 0.6, autoRun: false, displayResumePath: false, useAi: true, autoDelay: 15,
      siteAccounts: true, accountEmail: '' });
    const saved = await f.other('/api/filler-settings', { resumeMode: 'off', threshold: 0.75, useAi: false, autoDelay: 30 });
    assert.equal(saved.status, 200);
    assert.deepEqual((await f.other('/ext/crawl/settings')).data, { resumeMode: 'off', tailorTimeout: 180, threshold: 0.75, autoRun: false, displayResumePath: false, useAi: false, autoDelay: 30,
      siteAccounts: true, accountEmail: '' });
    assert.equal((await f.admin('/ext/crawl/settings')).data.resumeMode, 'tailor'); // each person's own
    assert.equal((await f.other('/api/filler-settings', { threshold: 2 })).status, 400);
    assert.equal((await f.other('/api/filler-settings', { resumeMode: 'somewhere' })).status, 400);
  } finally {
    f.close();
  }
});

test('the extension\'s copy of the finder code is the same as the finder\'s', async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const { SHARED } = await import('../../filler/crawl/sync-finder.mjs');
  for (const file of SHARED) {
    assert.equal(readFileSync(join(here, '..', '..', 'filler', 'crawl', 'finder', file), 'utf8'), readFileSync(join(here, '..', 'src', file), 'utf8'),
      `filler/crawl/finder/${file} differs: run node filler/crawl/sync-finder.mjs`);
  }
});
