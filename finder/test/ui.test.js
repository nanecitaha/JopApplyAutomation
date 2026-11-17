import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDb, recordCrawled, saveDescription } from '../src/db.js';
import { buildArgs, createRunner } from '../src/runner.js';
import { createApp } from '../src/ui.js';
import { HEADER, sign } from '../src/shared/accessKey.js';
import { ADMIN, openTestDb } from './helpers.js';

const config = { root: '/proj', crawl: { maxJobs: 200 } };
const NOW = new Date('2026-11-03T12:00:00Z');
const KEY = 'test-key';

// A fake child process whose output and exit the test controls.
function fakeSpawn() {
  const spawned = [];
  const impl = (command, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), killed: false });
    child.kill = () => {
      child.killed = true;
      child.emit('close', null, 'SIGTERM');
    };
    spawned.push({ command, args, child });
    return child;
  };
  return { impl, spawned };
}

async function fixture() {
  const db = await openTestDb(':memory:');
  const items = [
    { url: 'https://job-boards.greenhouse.io/acme/jobs/1', title: 'SDET', company: 'Acme', location: 'Austin, TX', workplace: 'remote', source: 'test', searchUrl: 'https://my.greenhouse.io/jobs/search?query=QA' },
    { url: 'https://job-boards.greenhouse.io/acme/jobs/2', title: 'QA Engineer', company: 'Acme', location: 'Berlin, Germany', workplace: 'onsite', source: 'test', searchUrl: 'https://my.greenhouse.io/jobs/search?query=QA' },
    { url: 'https://job-boards.greenhouse.io/meta/jobs/3', title: 'Test Lead', company: 'Meta', location: 'Menlo Park, CA', workplace: 'hybrid', source: 'test', searchUrl: 'https://my.greenhouse.io/jobs/search?query=QA' },
  ];
  recordCrawled(db, items, { now: new Date('2026-11-03T10:00:00Z'), bigTech: JSON.parse(readFileSync(new URL('../bigTech.json', import.meta.url), 'utf8')) });
  saveDescription(db, 'https://job-boards.greenhouse.io/acme/jobs/1', { text: 'Write tests in <b>Playwright</b>.' });

  const dir = mkdtempSync(join(tmpdir(), 'auto-apply-ui-'));
  const spawn = fakeSpawn();
  const runner = createRunner({ config, cliPath: '/proj/src/cli.js', historyPath: join(dir, 'runs.jsonl'), spawnImpl: spawn.impl, now: () => NOW });
  const scheduleCalls = [];
  let on = false;
  const schedule = async (args) => {
    scheduleCalls.push(args);
    if (args[0] === 'on') on = true;
    if (args[0] === 'off') on = false;
    return `Daily discovery: ${on ? 'ON' : 'OFF'} (time ${args[1] ?? '07:30'})\nLast run: none logged yet`;
  };
  const clock = { now: NOW };
  const app = createApp({ db, config, runner, schedule, readPage: () => '<html>page</html>', now: () => clock.now, accessKey: KEY });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  const call = async (path, body, headers = {}) => {
    headers = { [HEADER]: KEY, ...headers };
    const res = await fetch(base + path, body === undefined ? { headers } : { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null), res };
  };
  return { db, app, base, call, spawn, scheduleCalls, dir, clock, close: () => app.close() };
}

test('serves the page with a locked-down content security policy', async () => {
  const f = await fixture();
  const res = await fetch(`${f.base}/`, { headers: { [HEADER]: KEY } });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /page/);
  assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
  f.close();
});

test('summary counts open jobs, the queue, special care and descriptions', async () => {
  const f = await fixture();
  const { data } = await f.call('/api/summary');
  assert.equal(data.open, 3);
  assert.equal(data.manual, 1);
  assert.equal(data.queue, 2);
  assert.equal(data.described, 1);
  assert.equal(data.newToday, 3);
  assert.deepEqual(data.byStatus, { New: 3 });
  assert.equal(data.byPlatform.Greenhouse, 3);
  f.close();
});

test('jobs can be filtered by queue, text, region and description, and paged', async () => {
  const f = await fixture();
  const titles = async (query) => (await f.call(`/api/jobs?${query}`)).data.jobs.map((j) => j.title).sort();
  assert.deepEqual(await titles(''), ['QA Engineer', 'SDET', 'Test Lead']);
  assert.deepEqual(await titles('scope=queue'), ['QA Engineer', 'SDET']);
  assert.deepEqual(await titles('scope=manual'), ['Test Lead']);
  assert.deepEqual(await titles('q=berlin'), ['QA Engineer']);
  assert.deepEqual(await titles('described=yes'), ['SDET']);
  assert.deepEqual(await titles('described=no'), ['QA Engineer', 'Test Lead']);
  assert.deepEqual(await titles('q=%25'), []); // a literal percent sign is not a wildcard
  const page = (await f.call('/api/jobs?limit=2&offset=2')).data;
  assert.equal(page.total, 3);
  assert.equal(page.jobs.length, 1);
  assert.equal((await f.call('/api/jobs?status=Bogus')).status, 400);
  f.close();
});

test('jobs can be filtered and sorted by site; any site outside the four is uncommon', async () => {
  const f = await fixture();
  const bigTech = JSON.parse(readFileSync(new URL('../bigTech.json', import.meta.url), 'utf8'));
  recordCrawled(f.db, [
    { url: 'https://acme.wd5.myworkdayjobs.com/Acme/job/Austin-TX/Dev_R1', title: 'Workday Dev', company: 'Acme', source: 'test', searchUrl: null },
    { url: 'https://www.linkedin.com/jobs/view/123', title: 'LinkedIn Dev', company: 'Acme', source: 'linkedin', searchUrl: null },
    { url: 'https://careers.example.com/job/9', title: 'Careers Dev', company: 'Example', source: 'test', searchUrl: null },
  ], { now: new Date('2026-11-03T10:00:00Z'), bigTech });
  const titles = async (query) => (await f.call(`/api/jobs?${query}`)).data.jobs.map((j) => j.title);
  assert.deepEqual(await titles('site=workday'), ['Workday Dev']);
  assert.deepEqual((await titles('site=greenhouse')).sort(), ['QA Engineer', 'SDET', 'Test Lead']);
  assert.deepEqual(await titles('site=lever'), []);
  assert.deepEqual((await titles('site=uncommon')).sort(), ['Careers Dev', 'LinkedIn Dev']);
  const bySite = await titles('sort=site');
  assert.equal(bySite[0], 'Workday Dev');
  assert.deepEqual(bySite.slice(1, 4).sort(), ['QA Engineer', 'SDET', 'Test Lead']);
  assert.deepEqual(bySite.slice(4).sort(), ['Careers Dev', 'LinkedIn Dev']);
  assert.equal((await f.call('/api/jobs?site=bogus')).status, 400);
  f.close();
});

test('job detail returns the description text; an unknown URL is a 404', async () => {
  const f = await fixture();
  const { data } = await f.call(`/api/job?url=${encodeURIComponent('https://job-boards.greenhouse.io/acme/jobs/1')}`);
  assert.equal(data.description, 'Write tests in <b>Playwright</b>.');
  assert.equal(data.platform, 'Greenhouse');
  assert.equal((await f.call('/api/job?url=https://nope.example/x')).status, 404);
  f.close();
});

test('changing a status is stored, and a bad status or URL is refused', async () => {
  const f = await fixture();
  const url = 'https://job-boards.greenhouse.io/acme/jobs/1';
  assert.equal((await f.call('/api/status', { url, status: 'Applied' })).data.status, 'Applied');
  assert.equal(f.db.prepare('SELECT status FROM my_jobs WHERE url = ?').get(url).status, 'Applied');
  assert.equal((await f.call('/api/status', { url, status: 'Nope' })).status, 400);
  assert.equal((await f.call('/api/status', { url: 'https://x.example/1', status: 'Applied' })).status, 400);
  f.close();
});

test('refuses other hosts, foreign origins and non-JSON posts', async () => {
  const f = await fixture();
  const url = 'https://job-boards.greenhouse.io/acme/jobs/1';
  const rebinding = await new Promise((resolve) => {
    import('node:http').then(({ request }) => {
      request({ host: '127.0.0.1', port: f.app.address().port, path: '/api/summary', headers: { Host: 'evil.example', [HEADER]: KEY } }, (res) => resolve(res.statusCode)).end();
    });
  });
  assert.equal(rebinding, 403);
  assert.equal((await f.call('/api/status', { url, status: 'Applied' }, { Origin: 'https://evil.example' })).status, 403);
  const plain = await fetch(`${f.base}/api/status`, { method: 'POST', headers: { 'Content-Type': 'text/plain', [HEADER]: KEY }, body: '{}' });
  assert.equal(plain.status, 415);
  assert.equal(f.db.prepare('SELECT status FROM my_jobs WHERE url = ?').get(url).status, 'New');
  f.close();
});

test('buildArgs only allows the three known tasks and validates their values', () => {
  assert.deepEqual(buildArgs('discover', {}, config), ['discover']);
  assert.deepEqual(buildArgs('describe', { limit: '25', all: true }, config), ['describe', '--limit', '25', '--all']);
  assert.deepEqual(buildArgs('crawl', { url: 'https://my.greenhouse.io/jobs/search?query=SDET', maxJobs: '30', headless: true }, config), ['crawl', 'https://my.greenhouse.io/jobs/search?query=SDET', '--max-jobs', '30', '--headless']);
  assert.throws(() => buildArgs('rm', {}, config), /Unknown task/);
  assert.throws(() => buildArgs('describe', { limit: '0' }, config), /Limit/);
  assert.throws(() => buildArgs('crawl', { url: 'javascript:alert(1)' }, config), /https/);
  assert.throws(() => buildArgs('crawl', { url: 'https://example.com/jobs' }, config), /No crawler/);
});

test('runs one command at a time, streams its output, and records the result', async () => {
  const f = await fixture();
  const started = await f.call('/api/run', { task: 'describe', limit: 5 });
  assert.equal(started.data.running, true);
  assert.deepEqual(f.spawn.spawned[0].args.slice(0, 3), ['/proj/src/cli.js', 'describe', '--limit']);

  const second = await f.call('/api/run', { task: 'discover' });
  assert.equal(second.status, 409);

  const { child } = f.spawn.spawned[0];
  child.stdout.emit('data', Buffer.from('Fetched 1\nFetch'));
  child.stdout.emit('data', Buffer.from('ed 2\n'));
  child.emit('close', 0, null);

  const done = (await f.call('/api/run')).data;
  assert.equal(done.running, false);
  assert.equal(done.result.code, 0);
  assert.ok(done.lines.includes('Fetched 1') && done.lines.includes('Fetched 2') && done.lines.includes('Finished.'));
  assert.equal((await f.call('/api/summary')).data.runs[0].task, 'describe');
  assert.equal((await f.call('/api/run', { task: 'discover' })).data.running, true); // free again
  f.close();
});

test('Stop ends the running command; stopping when idle is refused', async () => {
  const f = await fixture();
  assert.equal((await f.call('/api/run/stop', {})).status, 409);
  await f.call('/api/run', { task: 'discover' });
  await f.call('/api/run/stop', {});
  assert.equal(f.spawn.spawned[0].child.killed, true);
  const state = (await f.call('/api/run')).data;
  assert.equal(state.running, false);
  assert.equal(state.result.stopped, true);
  f.close();
});

test('schedule: reads status, turns on with a time, turns off, and rejects bad actions', async () => {
  const f = await fixture();
  assert.deepEqual((await f.call('/api/schedule')).data, { on: false, time: '07:30', text: 'Daily discovery: OFF (time 07:30)\nLast run: none logged yet' });
  const on = (await f.call('/api/schedule', { action: 'on', time: '06:15' })).data;
  assert.equal(on.on, true);
  assert.deepEqual(f.scheduleCalls.find((c) => c[0] === 'on'), ['on', '06:15']);
  assert.equal((await f.call('/api/schedule', { action: 'off' })).data.on, false);
  assert.equal((await f.call('/api/schedule', { action: 'reboot' })).status, 400);
  f.close();
});

const SEARCH = 'https://my.greenhouse.io/jobs/search?query=SDET';

test('saved searches: add, list, edit, reject bad ones, delete', async () => {
  const f = await fixture();
  assert.deepEqual((await f.call('/api/searches')).data, []);
  const added = (await f.call('/api/searches', { url: SEARCH, maxJobs: '30' })).data;
  assert.equal(added.length, 1);
  assert.deepEqual({ label: added[0].label, maxJobs: added[0].maxJobs, url: added[0].url }, { label: 'SDET', maxJobs: 30, url: SEARCH });

  assert.equal((await f.call('/api/searches', { url: SEARCH })).status, 400); // duplicate
  assert.equal((await f.call('/api/searches', { url: 'https://example.com/jobs' })).status, 400); // no crawler
  assert.equal((await f.call('/api/searches', { url: 'not a url' })).status, 400);
  assert.equal((await f.call('/api/searches', { url: SEARCH + '2', maxJobs: '0' })).status, 400);

  const edited = (await f.call('/api/searches', { id: added[0].id, url: SEARCH, label: 'QA search', maxJobs: 10 })).data;
  assert.deepEqual({ label: edited[0].label, maxJobs: edited[0].maxJobs }, { label: 'QA search', maxJobs: 10 });
  assert.deepEqual((await f.call('/api/searches/delete', { id: added[0].id })).data, []);
  assert.equal((await f.call('/api/searches/delete', { id: 999 })).status, 404);
  f.close();
});

test('run all saved searches crawls each in turn, one log, and stamps their last run', async () => {
  const f = await fixture();
  assert.equal((await f.call('/api/run', { task: 'searches' })).status, 400); // nothing saved
  await f.call('/api/searches', { url: SEARCH, maxJobs: 5 });
  await f.call('/api/searches', { url: 'https://my.greenhouse.io/jobs/search?query=QA', maxJobs: 7 });

  assert.equal((await f.call('/api/run', { task: 'searches' })).data.label, '2 saved searches');
  assert.equal(f.spawn.spawned.length, 1);
  assert.deepEqual(f.spawn.spawned[0].args.slice(1, 5), ['crawl', SEARCH, '--max-jobs', '5']);
  f.spawn.spawned[0].child.emit('close', 0, null);
  assert.equal(f.spawn.spawned.length, 2); // the second starts only after the first ends
  assert.deepEqual(f.spawn.spawned[1].args.slice(3, 5), ['--max-jobs', '7']);
  assert.equal((await f.call('/api/run')).data.running, true);
  f.spawn.spawned[1].child.emit('close', 0, null);
  assert.deepEqual(f.spawn.spawned[2].args.slice(1, 4), ['describe', '--limit', '500']); // descriptions come last
  f.spawn.spawned[2].child.emit('close', 0, null);

  const done = (await f.call('/api/run')).data;
  assert.equal(done.running, false);
  assert.equal(done.result.code, 0);
  assert.ok((await f.call('/api/searches')).data.every((s) => s.lastRunAt === NOW.toISOString()));
  f.close();
});

test('a failing search is logged and the next one still runs; Stop skips the rest', async () => {
  const f = await fixture();
  await f.call('/api/searches', { url: SEARCH });
  await f.call('/api/searches', { url: 'https://my.greenhouse.io/jobs/search?query=QA' });
  await f.call('/api/run', { task: 'searches' });
  f.spawn.spawned[0].child.emit('close', 1, null);
  assert.equal(f.spawn.spawned.length, 2);
  f.spawn.spawned[1].child.emit('close', 0, null);
  assert.deepEqual(f.spawn.spawned[2].args.slice(1, 2), ['describe']); // still runs after a failed search
  f.spawn.spawned[2].child.emit('close', 0, null);
  const state = (await f.call('/api/run')).data;
  assert.equal(state.result.code, 1);
  assert.ok(state.lines.includes('Exited with code 1.'));

  await f.call('/api/run', { task: 'searches' });
  await f.call('/api/run/stop', {});
  assert.equal(f.spawn.spawned.length, 4); // the stopped run's first search was killed; nothing after it started
  assert.equal((await f.call('/api/run')).data.result.stopped, true);
  f.close();
});

test('boards: add from a job-board URL, list with job counts, reject unsupported, remove', async () => {
  const f = await fixture();
  const added = (await f.call('/api/boards', { url: 'https://boards.greenhouse.io/acme' })).data;
  assert.equal(added.added, 1);
  assert.equal(added.boards[0].label, 'greenhouse/acme');
  assert.equal(added.boards[0].openJobs, 2); // the two acme jobs already in the table
  assert.equal((await f.call('/api/boards', { url: 'https://boards.greenhouse.io/acme' })).data.added, 0); // already there
  assert.equal((await f.call('/api/boards', { url: 'https://example.com/careers' })).status, 400);
  assert.equal((await f.call('/api/boards', { url: 'javascript:alert(1)' })).status, 400);
  assert.deepEqual((await f.call('/api/boards/delete', { ats: 'greenhouse', region: '', slug: 'acme' })).data, []);
  assert.equal((await f.call('/api/boards/delete', { ats: 'greenhouse', region: '', slug: 'acme' })).status, 404);
  f.close();
});

/* ---------- applying: settings, spending and answer review ---------- */
test('settings are validated, and the queue line only counts matching US jobs', async () => {
  const { applyView, saveSettings } = await import('../src/ui.js');
  const { openDb } = await import('../src/db.js');
  const db = await openTestDb(':memory:');
  assert.throws(() => saveSettings(db, { spendLimit: -1 }), /Spending limit/);
  assert.throws(() => saveSettings(db, { model: 'gpt' }), /Model must be/);
  const job = (n, title, region, description) => {
    const url = `https://job-boards.greenhouse.io/acme/jobs/${n}`;
    db.prepare(`INSERT INTO jobs (url, ats, board, title, region, apply_url, first_seen, last_seen) VALUES (?, 'greenhouse', 'acme', ?, ?, ?, 'x', 'x')`).run(url, title, region, url);
    db.prepare("INSERT INTO user_jobs (user_id, url, status, added_at, updated_at) VALUES (?, ?, 'New', 'x', 'x')").run(ADMIN, url);
    db.prepare('INSERT INTO job_details (url, description) VALUES (?, ?)').run(url, description);
  };
  job(1, 'Software Engineer', 'us', 'text');
  job(2, 'Software Engineer', 'us', '');
  job(3, 'Software Engineer', 'non_us', 'text');
  job(4, 'Engineering Manager', 'us', 'text');
  job(5, 'Software Engineer, Manager', 'us', 'text');
  assert.equal(applyView(db).queueReady, 3); // no titles set: every US job with a description counts
  saveSettings(db, { titleExclude: 'manager' });
  assert.equal(applyView(db).queueReady, 1); // skip words still apply
  saveSettings(db, { titleInclude: 'software engineer, c#', titleExclude: 'manager', spendLimit: 5 });
  saveSettings(db, { standardAnswers: ' Non-compete: none ' });
  const view = applyView(db);
  assert.equal(view.settings.standard_answers, 'Non-compete: none');
  assert.deepEqual(view.settings.title_include, ['software engineer', 'c#']);
  assert.equal(view.queueReady, 1);
  assert.equal(view.queueNeedsDescription, 1);
});

test('reviewing an AI answer writes it to the bank as a normal entry', async () => {
  const { pendingAnswers, reviewAnswer } = await import('../src/ui.js');
  const { openDb } = await import('../src/db.js');
  const db = await openTestDb(':memory:');
  db.prepare(`INSERT INTO applications (id, user_id, job_url, status, started_at) VALUES (1, ?, 'u', 'applied', 'x')`).run(ADMIN);
  const add = (id, question) => db.prepare(`INSERT INTO application_answers (id, user_id, application_id, question, answer, source, review, created_at) VALUES (?, ?, 1, ?, 'AI text', 'ai', 'pending', 'x')`).run(id, ADMIN, question);
  add(1, 'Why this role?');
  add(2, 'Describe a project?');
  add(3, 'A bad one?');
  assert.equal(pendingAnswers(db).length, 3);
  reviewAnswer(db, { id: 1, action: 'approve' });
  reviewAnswer(db, { id: 2, action: 'correct', answer: 'My words' });
  reviewAnswer(db, { id: 3, action: 'reject' });
  assert.throws(() => reviewAnswer(db, { id: 2, action: 'correct', answer: ' ' }), /corrected answer/);
  const bank = db.prepare('SELECT q, answer, data FROM answer_bank ORDER BY q').all();
  assert.deepEqual(bank.map((r) => [r.q, r.answer]), [['Describe a project?', 'My words'], ['Why this role?', 'AI text']]);
  assert.deepEqual(JSON.parse(bank[1].data).aliases, [globalThis.JAFMatch.normalize('Why this role?')]);
  assert.equal(pendingAnswers(db).length, 0);
});

test('the audit: rejecting an answer the AI saved by itself takes it out of the bank; approving makes it yours', async () => {
  const { reviewAnswer } = await import('../src/ui.js');
  const db = await openTestDb(':memory:');
  db.prepare(`INSERT INTO applications (id, user_id, job_url, status, started_at) VALUES (1, ?, 'u', 'applied', 'x')`).run(ADMIN);
  const add = (id, question, source) => db.prepare(`INSERT INTO application_answers (id, user_id, application_id, question, answer, source, review, created_at) VALUES (?, ?, 1, ?, 'Yes', ?, 'pending', 'x')`).run(id, ADMIN, question, source);
  const bank = (id, q, auto) => db.prepare('INSERT INTO answer_bank (user_id, id, q, answer, data, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(ADMIN, id, q, 'Yes', JSON.stringify({ id, q, aliases: [globalThis.JAFMatch.normalize(q)], answer: 'Yes', auto }), 'x');
  add(1, 'Willing to travel?', 'ai'); bank('auto_a', 'Willing to travel?', true);
  add(2, 'Weekends?', 'default'); bank('auto_b', 'Weekends?', true);
  add(3, 'Night shift?', 'ai_generic'); bank('mine', 'Night shift?', false);
  assert.deepEqual(reviewAnswer(db, { id: 1, action: 'reject' }), { ok: true, removed: 'auto_a' });
  reviewAnswer(db, { id: 2, action: 'approve' });
  assert.deepEqual(reviewAnswer(db, { id: 3, action: 'reject' }), { ok: true, removed: null }); // their own entry stays
  const rows = Object.fromEntries(db.prepare('SELECT id, data FROM answer_bank').all().map((r) => [r.id, JSON.parse(r.data)]));
  assert.deepEqual(Object.keys(rows).sort(), ['auto_b', 'mine']);
  assert.equal(rows.auto_b.auto, false);
});

test('Find new jobs runs the boards, every saved search, then the descriptions, as one run', async () => {
  const { findJobsCommands } = await import('../src/runner.js');
  const url = 'https://my.greenhouse.io/jobs/search?query=net';
  assert.throws(() => findJobsCommands({ boards: 0, searches: [] }, config), /saved search or a company board/);
  assert.deepEqual(findJobsCommands({ boards: 2, searches: [{ url, maxJobs: 30 }] }, config), [
    ['discover'], ['crawl', url, '--max-jobs', '30'], ['describe', '--limit', '500'],
  ]);
  assert.deepEqual(findJobsCommands({ boards: 0, searches: [{ url, maxJobs: 30 }] }, config).map((c) => c[0]), ['crawl', 'describe']);
  assert.deepEqual(findJobsCommands({ boards: 1 }, config).map((c) => c[0]), ['discover', 'describe']);
});

test('Crawl and Discover fetch descriptions afterwards, and Describe alone does not repeat', async () => {
  for (const [body, first] of [[{ task: 'crawl', url: SEARCH }, 'crawl'], [{ task: 'discover' }, 'discover']]) {
    const f = await fixture();
    await f.call('/api/run', body);
    assert.equal(f.spawn.spawned[0].args[1], first);
    f.spawn.spawned[0].child.emit('close', 0, null);
    assert.deepEqual(f.spawn.spawned[1].args.slice(1, 4), ['describe', '--limit', '500']);
    f.spawn.spawned[1].child.emit('close', 0, null);
    assert.equal((await f.call('/api/run')).data.running, false);
    f.close();
  }
  const f = await fixture();
  await f.call('/api/run', { task: 'describe', limit: 10 });
  f.spawn.spawned[0].child.emit('close', 0, null);
  assert.equal(f.spawn.spawned.length, 1);
  f.close();
});

test('citizen and clearance limits use the same rules as the server, and follow each person\'s settings', async () => {
  const { applyView, requiresCitizenship, requiresClearance, saveSettings } = await import('../src/ui.js');
  const { openDb } = await import('../src/db.js');
  assert.ok(requiresCitizenship('Great job. You must be a U.S. citizen.'));
  assert.ok(!requiresCitizenship('Applicants must be U.S. citizens or permanent residents.'));
  assert.ok(requiresClearance('Must have an active TS/SCI clearance.'));
  assert.ok(!requiresClearance('A security clearance is a plus.'));
  assert.ok(!requiresCitizenship(null));
  const db = await openTestDb(':memory:');
  const job = (n, description) => {
    const url = `https://job-boards.greenhouse.io/acme/jobs/${n}`;
    db.prepare(`INSERT INTO jobs (url, ats, board, title, region, apply_url, first_seen, last_seen) VALUES (?, 'greenhouse', 'acme', 'Software Engineer', 'us', ?, 'x', 'x')`).run(url, url);
    db.prepare("INSERT INTO user_jobs (user_id, url, status, added_at, updated_at) VALUES (?, ?, 'New', 'x', 'x')").run(ADMIN, url);
    db.prepare('INSERT INTO job_details (url, description) VALUES (?, ?)').run(url, description);
  };
  job(1, 'Plain job.');
  job(2, 'You must be a U.S. citizen.');
  job(3, 'Must have an active TS/SCI clearance.');
  saveSettings(db, { titleInclude: 'software engineer' });
  assert.equal(applyView(db).queueReady, 3);
  saveSettings(db, { skipCitizen: true });
  assert.equal(applyView(db).queueReady, 2);
  saveSettings(db, { skipClearance: true });
  assert.equal(applyView(db).queueReady, 1);
});

/* ---------- editing answers and reapplying ---------- */
async function applicationFixture(appStatus, jobStatus, { description = 'text', title = 'Software Engineer' } = {}) {
  const { saveSettings } = await import('../src/ui.js');
  const db = await openTestDb(':memory:');
  saveSettings(db, { titleInclude: 'software engineer' });
  db.prepare(`INSERT INTO jobs (url, ats, board, title, region, apply_url, first_seen, last_seen) VALUES ('u', 'greenhouse', 'a', ?, 'us', 'u', 'x', 'x')`).run(title);
  db.prepare("INSERT INTO user_jobs (user_id, url, status, added_at, updated_at) VALUES (?, 'u', ?, 'x', 'x')").run(ADMIN, jobStatus);
  db.prepare("INSERT INTO job_details (url, description) VALUES ('u', ?)").run(description);
  db.prepare(`INSERT INTO applications (id, user_id, job_url, company, status, started_at) VALUES (1, ?, 'u', 'Acme', ?, 'x')`).run(ADMIN, appStatus);
  return db;
}

test('reapply is refused for anything that reached Submit, even when a later step needs you', async () => {
  const { applicationDetail, listApplications, reapply } = await import('../src/ui.js');
  const db = await applicationFixture('needs_human', 'NeedsHuman');
  db.prepare("UPDATE applications SET reason = 'After Submit: Email verification step: complete it manually.', submitted_at = NULL").run();
  assert.equal(applicationDetail(db, 1).canReapply, true); // before the migration runs
  db.exec(readFileSync(new URL('../../db/migrate.sql', import.meta.url), 'utf8'));
  assert.equal(applicationDetail(db, 1).canReapply, false);
  assert.equal(listApplications(db, new URLSearchParams())[0].canReapply, false);
  assert.ok(applicationDetail(db, 1).submittedAt);
  assert.throws(() => reapply(db, { id: 1 }), /already be with the employer/);
  assert.equal(db.prepare("SELECT status FROM my_jobs WHERE url = 'u'").get().status, 'Unconfirmed');
});

test('reapply puts a job first in the queue, but never one that may already be sent', async () => {
  const { applicationDetail, listApplications, reapply } = await import('../src/ui.js');
  for (const [app, job] of [['needs_human', 'NeedsHuman'], ['skipped', 'Skipped'], ['abandoned', 'New']]) {
    const db = await applicationFixture(app, job);
    assert.equal(applicationDetail(db, 1).canReapply, true, app);
    reapply(db, { id: 1 });
    assert.equal(db.prepare("SELECT status FROM my_jobs WHERE url = 'u'").get().status, 'ReadyToApply');
    assert.equal(listApplications(db, new URLSearchParams())[0].canReapply, false);
  }
  for (const [app, job] of [['applied', 'Applied'], ['unconfirmed', 'Unconfirmed'], ['submitting', 'Unconfirmed'], ['needs_human', 'Applied'], ['needs_human', 'Unconfirmed']]) {
    const db = await applicationFixture(app, job);
    assert.equal(applicationDetail(db, 1).canReapply, false, `${app}/${job}`);
    assert.throws(() => reapply(db, { id: 1 }), /already be with the employer/);
    assert.equal(db.prepare("SELECT status FROM my_jobs WHERE url = 'u'").get().status, job);
  }
});

test('reapply reopens a closed job, refuses citizen-only ones, and warns when batches would ignore it', async () => {
  const { reapply } = await import('../src/ui.js');
  const closed = await applicationFixture('closed', 'New');
  closed.exec("UPDATE jobs SET closed_at = 'x'"); // the posting is gone for everyone
  reapply(closed, { id: 1 });
  assert.equal(closed.prepare("SELECT closed_at FROM my_jobs WHERE url = 'u'").get().closed_at, null);
  const citizen = await applicationFixture('skipped', 'Skipped', { description: 'You must be a U.S. citizen.' });
  (await import('../src/ui.js')).saveSettings(citizen, { skipCitizen: true });
  assert.throws(() => reapply(citizen, { id: 1 }), /U\.S\. citizens/);
  const other = await applicationFixture('skipped', 'Skipped', { title: 'Designer' });
  assert.match(reapply(other, { id: 1 }).warning, /job titles/);
});

test('editing an answer saves it to the bank, but SSN and driver\'s license answers are refused', async () => {
  const { applicationDetail, editAnswer } = await import('../src/ui.js');
  const db = await applicationFixture('needs_human', 'NeedsHuman');
  const add = (id, question, answer = '') => db.prepare(`INSERT INTO application_answers (id, user_id, application_id, question, options, answer, source, required, created_at) VALUES (?, ?, 1, ?, '["Yes","No"]', ?, 'none', 1, 'x')`).run(id, ADMIN, question, answer);
  add(1, 'Have you ever held a license with a regulatory agency?');
  add(2, 'Social Security Number');
  add(3, "Driver's License Number");
  editAnswer(db, { id: 1, answer: ' No ' });
  const entry = JSON.parse(db.prepare('SELECT data FROM answer_bank').get().data);
  assert.equal(entry.answer, 'No');
  assert.deepEqual(entry.aliases, [globalThis.JAFMatch.normalize('Have you ever held a license with a regulatory agency?')]);
  assert.deepEqual(entry.options, ['Yes', 'No']);
  editAnswer(db, { id: 1, answer: 'Yes' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM answer_bank').get().n, 1);
  assert.equal(JSON.parse(db.prepare('SELECT data FROM answer_bank').get().data).answer, 'Yes');
  for (const id of [2, 3]) assert.throws(() => editAnswer(db, { id, answer: '123' }), /never stored/);
  assert.throws(() => editAnswer(db, { id: 1, answer: ' ' }), /Enter an answer/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM answer_bank').get().n, 1);
  const detail = applicationDetail(db, 1);
  assert.equal(detail.answers[0].correctedAnswer, 'Yes');
  assert.equal(detail.answers[1].sensitive, true);
});

test('the app status comes from the launcher, and closing only works when the launcher runs it', async () => {
  const { appStatus, requestClose } = await import('../src/ui.js');
  const { existsSync, writeFileSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'app-status-'));
  assert.deepEqual(appStatus(dir), { managed: false });
  assert.throws(() => requestClose(dir), /started by hand/);
  const now = Date.now();
  writeFileSync(join(dir, 'app-status.json'), JSON.stringify({ updatedAt: now / 1000, services: [{ name: 'Server', pid: 5, state: 'running' }], checks: [] }));
  assert.equal(appStatus(dir, now).services[0].pid, 5);
  assert.equal(appStatus(dir, now).extensionSeenAt, null);
  writeFileSync(join(dir, 'extension-seen'), '123');
  assert.equal(appStatus(dir, now).extensionSeenAt, 123);
  assert.equal(appStatus(dir, now + 60_000).managed, false); // a launcher that died long ago doesn't count
  requestClose(dir, now);
  assert.ok(existsSync(join(dir, 'app-close-request')));
});

test('View resume opens the resume sent with each application in the browser, and only files in the resume folders', async () => {
  const { mkdirSync, writeFileSync: write } = await import('node:fs');
  const { createApp } = await import('../src/ui.js');
  const { openDb } = await import('../src/db.js');
  const db = await openTestDb(':memory:');
  const root = mkdtempSync(join(tmpdir(), 'auto-apply-resume-'));
  const resumes = join(root, 'resumes');
  const privateDir = join(root, 'private');
  const pdf = (folder, text) => {
    mkdirSync(folder, { recursive: true });
    write(join(folder, 'My Resume.pdf'), `%PDF-1.4 ${text}`);
    return folder;
  };
  const first = pdf(join(resumes, 'Acme_Engineer_aaaa1111'), 'first try');
  const second = pdf(join(resumes, 'Acme_Engineer_bbbb2222'), 'second try');
  mkdirSync(privateDir, { recursive: true });
  write(join(privateDir, 'resume-backup.pdf'), '%PDF-1.4 backup');
  const outside = pdf(join(root, 'elsewhere'), 'secret');
  const app = (id, url, started) => db.prepare("INSERT INTO applications (id, user_id, job_url, company, title, status, started_at) VALUES (?, ?, ?, 'Acme', 'Engineer', 'applied', ?)").run(id, ADMIN, url, started);
  const resume = (url, folder, source, created) => db.prepare("INSERT INTO resumes (user_id, job_url, folder_path, source, created_at) VALUES (?, ?, ?, ?, ?)").run(ADMIN, url, folder, source, created);
  app(1, 'u1', '2026-11-05T10:00:00Z'); // applied twice: each attempt gets its own resume
  app(2, 'u1', '2026-11-06T10:00:00Z');
  resume('u1', first, 'tailored', '2026-11-05T09:59:00Z');
  resume('u1', second, 'tailored', '2026-11-06T10:01:00Z');
  app(3, 'u3', '2026-11-05T10:00:00Z');
  resume('u3', join(privateDir, 'resume-backup.pdf'), 'backup', '2026-11-05T10:00:05Z');
  app(4, 'u4', '2026-11-05T10:00:00Z'); // nothing saved
  app(5, 'u5', '2026-11-05T10:00:00Z');
  resume('u5', outside, 'tailored', '2026-11-05T10:00:05Z');

  const server = createApp({ db, config: { dbPath: join(root, 'jobs.db'), root: join(root, 'finder') }, runner: {}, schedule: async () => '', readPage: () => '', accessKey: KEY });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const get = (id) => fetch(`${base}/api/application/resume?id=${id}`, { headers: { [HEADER]: KEY } });
    const one = await get(1);
    assert.equal(one.status, 200);
    assert.equal(one.headers.get('content-type'), 'application/pdf');
    assert.match(one.headers.get('content-disposition'), /^inline; filename="My_Resume\.pdf"$/); // opens in the viewer, not as a download
    assert.match(await one.text(), /first try/);
    assert.match(await (await get(2)).text(), /second try/);
    assert.match(await (await get(3)).text(), /backup/);
    assert.equal((await get(4)).status, 404);
    assert.equal((await get(5)).status, 403); // a row pointing outside the resume folders is never served
    assert.equal((await get(99)).status, 404);
    const detail = await (await fetch(`${base}/api/application?id=3`, { headers: { [HEADER]: KEY } })).json();
    assert.deepEqual(detail.resume, { source: 'backup' });
    assert.equal((await (await fetch(`${base}/api/application?id=4`, { headers: { [HEADER]: KEY } })).json()).resume, null);
  } finally {
    server.close();
  }
});

test('the dashboard answers only a signed-in browser or the gateway', async () => {
  const f = await fixture();
  try {
    const page = await fetch(`${f.base}/`);
    assert.equal(page.status, 401);
    assert.match(await page.text(), /Open Job Apply/);
    assert.doesNotMatch(await (await fetch(`${f.base}/`)).text(), /page<\/html>/);
    assert.equal((await f.call('/api/summary', undefined, { [HEADER]: 'wrong' })).status, 401);
    assert.equal((await f.call('/api/summary', undefined, { [HEADER]: '' })).status, 401);
    assert.equal((await f.call('/api/status', { url: 'x', status: 'Applied' }, { [HEADER]: 'nope' })).status, 401);
    assert.equal((await fetch(`${f.base}/api/application/resume?id=1`)).status, 401);
    assert.equal((await f.call('/api/summary')).status, 200); // the gateway sends the key itself
  } finally {
    f.close();
  }
});

test('the launcher\'s one-time link signs a browser in once, and the sign-in expires', async () => {
  const f = await fixture();
  const cookieFrom = (res) => (res.headers.get('set-cookie') ?? '').split(';')[0];
  const link = (t, key = KEY) => `${f.base}/open?t=${t}&sig=${sign(key, `open:${t}`)}`;
  try {
    const t = NOW.getTime();
    const opened = await fetch(link(t));
    assert.equal(opened.status, 200);
    const setCookie = opened.headers.get('set-cookie');
    assert.match(setCookie, new RegExp(`^ja_dash_${f.app.address().port}=`));
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    const cookie = cookieFrom(opened);
    const withCookie = await fetch(`${f.base}/`, { headers: { Cookie: cookie } });
    assert.equal(withCookie.status, 200);
    assert.equal((await fetch(`${f.base}/api/summary`, { headers: { Cookie: cookie } })).status, 200);

    assert.equal((await fetch(link(t))).status, 401); // used once already
    assert.equal((await fetch(link(t - 121_000))).status, 401); // too old
    assert.equal((await fetch(link(t + 1, 'other-key'))).status, 401); // signed with another copy's key
    assert.equal((await fetch(`${f.base}/open?t=${t + 2}&sig=`)).status, 401);
    const forged = `${cookie.split('=')[0]}=${t}.${sign('other-key', `session:${t}`)}`;
    assert.equal((await fetch(`${f.base}/api/summary`, { headers: { Cookie: forged } })).status, 401);

    f.clock.now = new Date(t + 31 * 24 * 3600_000);
    assert.equal((await fetch(`${f.base}/api/summary`, { headers: { Cookie: cookie } })).status, 401); // a month later
  } finally {
    f.close();
  }
});

test('the dashboard cannot be framed by another site', async () => {
  const f = await fixture();
  try {
    const res = await fetch(`${f.base}/`);
    assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  } finally {
    f.close();
  }
});
