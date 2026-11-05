import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadBigTech, loadConfig } from '../src/config.js';
import { applyCompanyNames, openDb, queryJobs, recordCrawled, recordPoll, saveCompanyName, setStatus, STATUSES } from '../src/db.js';
import { exportRecords, toJsonl } from '../src/export.js';

const bigTech = loadBigTech(loadConfig());
const NOW = new Date('2026-11-03T12:00:00Z');
const tempDir = () => mkdtempSync(join(tmpdir(), 'auto-apply-store-'));

const crawled = (id, extra = {}) => ({ url: `https://job-boards.greenhouse.io/acme/jobs/${id}`, title: 'SDET', company: 'Acme', location: 'Austin, TX', workplace: 'hybrid', postedAt: '2026-10-30T00:00:00.000Z', source: 'my.greenhouse.io', searchUrl: 's', ...extra });

test('the database has an address-book table, a details table and a company-name cache', async () => {
  const db = await openDb(':memory:');
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((t) => t.name);
  for (const table of ['boards', 'company_names', 'job_details', 'jobs', 'saved_searches', 'applications', 'application_answers', 'answer_bank', 'ai_usage', 'resumes', 'settings']) assert.ok(tables.includes(table), table);
  const columns = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  assert.ok(!columns('jobs').includes('description'));
  assert.ok(columns('job_details').includes('description') && columns('job_details').includes('tech_stack'));
});

test('crawled jobs start as New, and re-crawling never changes the status of a job you already handled', async () => {
  const db = await openDb(':memory:');
  assert.deepEqual(recordCrawled(db, [crawled(1), crawled(2)], { now: NOW, bigTech }), { total: 2, added: 2, existing: 0 });
  assert.deepEqual(db.prepare('SELECT status FROM jobs').all().map((r) => r.status), ['New', 'New']);

  setStatus(db, 'https://job-boards.greenhouse.io/acme/jobs/1', 'Applied');
  setStatus(db, 'https://job-boards.greenhouse.io/acme/jobs/2', 'Skipped');
  const again = recordCrawled(db, [crawled(1, { title: 'Different title' }), crawled(2), crawled(3)], { now: NOW, bigTech });
  assert.deepEqual(again, { total: 3, added: 1, existing: 2 });
  assert.deepEqual(db.prepare('SELECT url, status, title FROM jobs ORDER BY url').all().map((r) => [r.status, r.title]), [['Applied', 'SDET'], ['Skipped', 'SDET'], ['New', 'SDET']]);
});

test('setStatus accepts the statuses in any letter case and rejects anything else', async () => {
  const db = await openDb(':memory:');
  recordCrawled(db, [crawled(1)], { now: NOW, bigTech });
  const url = 'https://job-boards.greenhouse.io/acme/jobs/1?gh_src=abc';
  assert.deepEqual(STATUSES, ['New', 'ReadyToApply', 'Applying', 'Applied', 'NeedsHuman', 'Unconfirmed', 'Skipped']);
  assert.equal(setStatus(db, url, 'readytoapply'), 'ReadyToApply');
  assert.throws(() => setStatus(db, url, 'Done'), /Status must be one of/);
  assert.throws(() => setStatus(db, 'https://job-boards.greenhouse.io/acme/jobs/999', 'Applied'), /No job with the URL/);
});

test('your special-care companies are manualOnly and stay out of the queue', async () => {
  const db = await openDb(':memory:');
  recordCrawled(db, [crawled(1, { company: 'Acme' }), crawled(2, { company: 'Amazon Web Services' })], { now: NOW, bigTech });
  assert.deepEqual(queryJobs(db, { queue: true }).map((j) => j.company), ['Acme']);
  assert.deepEqual(queryJobs(db, { manual: true }).map((j) => j.company), ['Amazon Web Services']);
  assert.equal(queryJobs(db, {}).length, 2);
  assert.deepEqual(queryJobs(db, { status: 'Applied' }), []);
  assert.deepEqual(queryJobs(db, { region: 'non_us' }), []);
});

test('each job\'s description is saved as a text file and in the details table, and only rewritten when it changes', async () => {
  const dir = tempDir();
  const db = await openDb(join(dir, 'jobs.db'));
  db.exec('SELECT 1');
  const { listBoards, addBoards } = await import('../src/db.js');
  addBoards(db, [{ ats: 'greenhouse', region: '', slug: 'acme' }], NOW);
  const board = listBoards(db)[0];
  const gh = (text) => ({ url: 'https://job-boards.greenhouse.io/acme/jobs/101', applyUrl: 'https://job-boards.greenhouse.io/acme/jobs/101', externalId: '101', slug: 'acme', board: 'acme', ats: 'greenhouse', company: 'Acme', title: 'SDET', location: 'Austin, TX', workplace: 'unknown', postedAt: null, updatedAt: '2026-10-25T00:00:00Z', text });

  recordPoll(db, board, [gh('Requirements\n\n* C#\n* .NET')], { now: NOW, bigTech });
  const file = join(dir, 'descriptions', 'Greenhouse_acme_101.txt');
  assert.equal(readFileSync(file, 'utf8'), 'Requirements\n\n* C#\n* .NET\n');
  const details = db.prepare('SELECT description, description_file, described_at, updated_at FROM job_details').get();
  assert.deepEqual({ ...details }, { description: 'Requirements\n\n* C#\n* .NET', description_file: 'descriptions/Greenhouse_acme_101.txt', described_at: NOW.toISOString(), updated_at: '2026-10-25T00:00:00Z' });

  const before = statSync(file).mtimeMs;
  recordPoll(db, board, [gh('Requirements\n\n* C#\n* .NET')], { now: new Date('2026-11-04T12:00:00Z'), bigTech });
  assert.equal(statSync(file).mtimeMs, before);
  assert.equal(db.prepare('SELECT described_at FROM job_details').get().described_at, NOW.toISOString());

  recordPoll(db, board, [gh('Changed text')], { now: new Date('2026-11-05T12:00:00Z'), bigTech });
  assert.equal(readFileSync(file, 'utf8'), 'Changed text\n');
});

test('company names: a remembered name fills new jobs, and a special-care company is flagged manualOnly once named', async () => {
  const db = await openDb(':memory:');
  recordCrawled(db, [{ ...crawled(1), url: 'https://jobs.ashbyhq.com/oai/uuid-1', company: null }], { now: NOW, bigTech });
  assert.equal(db.prepare('SELECT manual_only FROM jobs').get().manual_only, 0); // "oai" alone doesn't match anything
  saveCompanyName(db, 'ashby', 'oai', 'OpenAI', NOW);
  applyCompanyNames(db, bigTech);
  assert.deepEqual({ ...db.prepare('SELECT company, manual_only FROM jobs').get() }, { company: 'OpenAI', manual_only: 1 });
});

test('migration: an older single-table database is backed up, split in two, and its descriptions become text files', async () => {
  const dir = tempDir();
  const path = join(dir, 'jobs.db');
  const { DatabaseSync } = await import('node:sqlite');
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE jobs (url TEXT PRIMARY KEY, apply_url TEXT, ats TEXT NOT NULL, board TEXT NOT NULL, external_id TEXT, company TEXT, title TEXT NOT NULL, location TEXT,
    region TEXT NOT NULL DEFAULT 'unknown', remote INTEGER NOT NULL DEFAULT 0, posted_at TEXT, updated_at TEXT, description TEXT, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL,
    closed_at TEXT, target_match INTEGER NOT NULL DEFAULT 0, flags TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'new', source TEXT, search_url TEXT, described_at TEXT, describe_error TEXT);
    CREATE INDEX jobs_queue ON jobs (status, target_match);
    INSERT INTO jobs (url, apply_url, ats, board, external_id, company, title, location, remote, description, first_seen, last_seen, target_match, flags, status)
      VALUES ('https://jobs.lever.co/toptal/abc', 'https://jobs.lever.co/toptal/abc/apply', 'lever', 'toptal', 'abc', NULL, 'SDET', 'Remote', 1, 'Old description', 'f', 'l', 1, '[]', 'new'),
             ('https://jobs.ashbyhq.com/openai/xyz', NULL, 'ashby', 'openai', 'xyz', NULL, 'Engineer', 'SF', 0, 'Other text', 'f', 'l', 1, '["big-tech"]', 'manual_priority'),
             ('https://job-boards.greenhouse.io/acme/jobs/7', NULL, 'greenhouse', 'acme', NULL, 'Acme', 'QA', 'Austin, TX', 0, NULL, 'f', 'l', 0, '[]', 'new');`);
  old.close();

  const db = await openDb(path);
  assert.ok(existsSync(`${path}.bak-v1`));
  const jobs = db.prepare('SELECT url, status, manual_only, workplace, posting_id, apply_url FROM jobs ORDER BY url').all().map((r) => ({ ...r }));
  assert.deepEqual(jobs, [
    { url: 'https://job-boards.greenhouse.io/acme/jobs/7', status: 'New', manual_only: 0, workplace: 'unknown', posting_id: '7', apply_url: null },
    { url: 'https://jobs.ashbyhq.com/openai/xyz', status: 'New', manual_only: 1, workplace: 'unknown', posting_id: 'xyz', apply_url: null },
    { url: 'https://jobs.lever.co/toptal/abc', status: 'New', manual_only: 0, workplace: 'remote', posting_id: 'abc', apply_url: 'https://jobs.lever.co/toptal/abc/apply' },
  ]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM job_details').get().n, 3);
  assert.equal(readFileSync(join(dir, 'descriptions', 'Lever_toptal_abc.txt'), 'utf8'), 'Old description\n');
  assert.equal(readFileSync(join(dir, 'descriptions', 'Ashby_openai_xyz.txt'), 'utf8'), 'Other text\n');
  assert.ok(!existsSync(join(dir, 'descriptions', 'Greenhouse_acme_7.txt')));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'jobs_v1'").get().n, 0);

  db.close();
  const again = await openDb(path); // opening it again changes nothing
  assert.equal(again.prepare('SELECT COUNT(*) AS n FROM jobs').get().n, 3);
});

test('export writes each job as a record in the agreed shape', async () => {
  const db = await openDb(':memory:');
  recordCrawled(db, [crawled(1), crawled(2, { company: 'Amazon', workplace: 'onsite' })], { now: NOW, bigTech });
  setStatus(db, 'https://job-boards.greenhouse.io/acme/jobs/1', 'ReadyToApply');
  db.prepare("UPDATE job_details SET description = 'Full text', tech_stack = ? WHERE url = ?").run(JSON.stringify(['C#', '.NET 8']), 'https://job-boards.greenhouse.io/acme/jobs/1');

  const [a, b] = exportRecords(db);
  assert.match(a.jobId, /^[0-9a-f]{40}$/);
  assert.notEqual(a.jobId, b.jobId);
  assert.deepEqual({ ...a, jobId: undefined }, {
    jobId: undefined, platform: 'Greenhouse', company: 'Acme', title: 'SDET', location: 'Austin, TX', workplace: 'hybrid',
    postingUrl: 'https://job-boards.greenhouse.io/acme/jobs/1', applyUrl: 'https://job-boards.greenhouse.io/acme/jobs/1', jdText: 'Full text',
    techStack: ['C#', '.NET 8'], salary: null, employmentType: null, postedAt: '2026-10-30T00:00:00.000Z', firstSeenAt: NOW.toISOString(),
    lastSeenAt: NOW.toISOString(), isOpen: true, manualOnly: false, status: 'ReadyToApply',
  });
  assert.equal(b.manualOnly, true);
  assert.equal(b.jdText, null);
  assert.deepEqual(b.techStack, []);
  assert.equal(toJsonl([a, b]).trim().split('\n').length, 2);
  assert.equal(toJsonl([]), '');
});
