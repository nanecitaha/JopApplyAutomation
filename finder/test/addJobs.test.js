import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addJobs, parseLinks } from '../src/addJobs.js';
import { loadBigTech, loadConfig } from '../src/config.js';
import { openDb, recordCrawled } from '../src/db.js';
import { createApp } from '../src/ui.js';
import { KEY, openTestDb } from './helpers.js';
import { HEADER } from '../src/shared/accessKey.js';

const config = loadConfig();
const bigTech = loadBigTech(config);
const NOW = new Date('2026-11-14T12:00:00Z');
const gh = (id) => `https://job-boards.greenhouse.io/acme/jobs/${id}`;
const BODY = `&lt;p&gt;${'Build C# and .NET services with SQL Server and Azure. '.repeat(20)}&lt;/p&gt;`;

// Greenhouse API for ids 1-9 (id 4 is gone); any other site answers with a plain page or an error.
const fetchImpl = async (url) => {
  const id = /\/jobs\/(\d+)$/.exec(url)?.[1];
  if (/boards-api\.greenhouse\.io/.test(url)) {
    if (id === '4') return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ title: `Engineer ${id}`, company_name: 'Acme', location: { name: 'Austin, Texas, United States' }, content: BODY }) };
  }
  if (/down\.example/.test(url)) return { ok: false, status: 503, text: async () => '' };
  return { ok: true, status: 200, text: async () => `<html><head><title>Backend Engineer</title></head><body>${'We build things in Go. '.repeat(40)}</body></html>` };
};

test('links can be separated by commas, spaces or new lines; duplicates and stray punctuation are dropped', () => {
  assert.deepEqual(parseLinks(` ${gh(1)}, ${gh(2)}\n${gh(1)} <${gh(3)}>,,`), [gh(1), gh(2), gh(3)]);
  assert.deepEqual(parseLinks(''), []);
});

test('comma-separated links are each read and added; known, closed and invalid ones are reported, not added', async () => {
  const db = await openTestDb(':memory:');
  recordCrawled(db, [{ url: gh(2), title: 'Old', company: 'Acme', source: 'test', searchUrl: null }], { bigTech, now: NOW });
  const r = await addJobs(db, `${gh(1)}, ${gh(2)}, ${gh(4)}, not-a-link, https://careers.example.com/jobs/77-backend-engineer`, { bigTech, fetchImpl, now: () => NOW });
  assert.deepEqual(r.results.map((x) => x.status), ['added', 'exists', 'closed', 'invalid', 'added']);
  assert.equal(r.message, 'Added 2 of 5 links.');
  const one = db.prepare('SELECT title, company, status, region, source FROM my_jobs WHERE url = ?').get(gh(1));
  assert.deepEqual({ ...one }, { title: 'Engineer 1', company: 'Acme', status: 'New', region: 'us', source: 'manual' });
  assert.ok(db.prepare('SELECT description FROM job_details WHERE url = ?').get(gh(1)).description.includes('C#'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM my_jobs WHERE url = ?').get(gh(4)).n, 0, 'a closed posting is not added');
  assert.match(r.results[4].note, /can't apply on this site/);
});

test("a posting that can't be read is still added under its link, with the reason", async () => {
  const db = await openTestDb(':memory:');
  const url = 'https://down.example/careers/job/Remote/Senior-Software-Engineer_R123';
  const r = await addJobs(db, url, { bigTech, fetchImpl, now: () => NOW });
  assert.equal(r.results[0].status, 'added');
  assert.equal(r.results[0].title, 'Senior Software Engineer');
  assert.match(r.results[0].note, /Couldn't read the posting/);
  assert.match(db.prepare('SELECT describe_error FROM job_details WHERE url = ?').get(url).describe_error, /503/);
});

test('the dashboard adds jobs from a comma-separated list', async () => {
  const db = await openTestDb(':memory:');
  const app = createApp({ db, config, runner: { recent: () => [], snapshot: () => ({}) }, schedule: async () => '', readPage: () => '<html></html>', now: () => NOW, fetchImpl, accessKey: KEY });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${app.address().port}/api/jobs/add`, { method: 'POST', headers: { 'Content-Type': 'application/json', [HEADER]: KEY }, body: JSON.stringify({ urls: `${gh(5)},${gh(6)}` }) });
    const data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    assert.deepEqual(data.results.map((x) => [x.status, x.title]), [['added', 'Engineer 5'], ['added', 'Engineer 6']]);
  } finally { app.close(); }
});
