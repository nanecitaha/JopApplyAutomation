// Acceptance tests for work/20261205-describe-stops-on-workday-429 (bug fix).
// The bug: one HTTP 429 from a Workday site ended the whole Describe run, so the Greenhouse jobs behind it in line
// (Skylight at the top of the owner's queue) were never described and batches skipped them.
// The job URLs are the real ones from the owner's database on 2026-12-05 (Premier's Workday job, oldest in line, and
// Skylight's Greenhouse job). The network is faked because a test can't make Workday answer 429 on demand; the fake
// answers exactly as Workday did for Premier (429) and as Greenhouse's public API does for a posting.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBigTech, loadConfig } from '../src/config.js';
import { recordCrawled } from '../src/db.js';
import { describeJobs, formatDescribe } from '../src/describe.js';
import { openTestDb } from './helpers.js';

const bigTech = loadBigTech(loadConfig());
const noSleep = async () => {};
const NOW = new Date('2026-12-05T22:00:00Z');

const WORKDAY_HOST = 'premierinc.wd1.myworkdayjobs.com';
const PREMIER = `https://${WORKDAY_HOST}/external_professional/job/Remote/Software-Architect_R0008451`;
// A second job on the same Workday site, later in line (shaped like Premier's real URLs).
const PREMIER_2 = `https://${WORKDAY_HOST}/external_professional/job/Remote/Senior-Software-Engineer_R0008612`;
const SKYLIGHT = 'https://job-boards.greenhouse.io/skylighthq/jobs/4761081005';

const SKYLIGHT_API = {
  title: 'Senior/Staff Software Engineer, Fullstack',
  company_name: 'Skylight',
  location: { name: 'Sarasota, FL' },
  first_published: '2026-12-04T00:00:00Z',
  updated_at: '2026-12-04T00:00:00Z',
  content: `&lt;h2&gt;What you'll do&lt;/h2&gt;&lt;ul&gt;${'&lt;li&gt;Build and ship full-stack features for government digital services with React and Node&lt;/li&gt;'.repeat(8)}&lt;/ul&gt;`,
};

// Jobs are added in the order Describe takes them (oldest first_seen first), as in the real database.
async function queueInOrder(urls) {
  const db = await openTestDb();
  urls.forEach(([url, title, company], i) => {
    recordCrawled(db, [{ url, title, company, location: 'United States', workplace: 'unknown', source: 's', searchUrl: 's', postedAt: '2026-12-01T00:00:00.000Z' }], {
      now: new Date(Date.UTC(2026, 10, 12 + i)),
      bigTech,
    });
  });
  return db;
}

// Fake network: Workday (Premier) answers 429 "too many requests"; Greenhouse's API returns Skylight's posting.
function fakeNetwork() {
  const asked = [];
  const fetchImpl = async (url) => {
    url = String(url);
    asked.push(url);
    if (new URL(url).hostname === WORKDAY_HOST) return new Response('slow down', { status: 429 });
    if (/boards-api\.greenhouse\.io\/v1\/boards\/skylighthq\/jobs\/4761081005/.test(url)) return Response.json(SKYLIGHT_API);
    return new Response('not found', { status: 404 });
  };
  return { fetchImpl, asked };
}

test('test_ac1_greenhouse_job_behind_workday_429_is_still_described', async () => {
  const db = await queueInOrder([
    [PREMIER, 'Software Architect', 'Premier, Inc.'],
    [SKYLIGHT, 'Senior/Staff Software Engineer, Fullstack', 'Skylight'],
  ]);
  const { fetchImpl, asked } = fakeNetwork();
  const outcome = await describeJobs({ db, limit: 500, fetchImpl, sleep: noSleep, now: () => NOW });

  assert.ok(asked.some((u) => /skylighthq/.test(u)), `Skylight was never asked for; requests made: ${JSON.stringify(asked)}`);
  const details = db.prepare('SELECT description, describe_error FROM job_details WHERE url = ?').get(SKYLIGHT);
  assert.match(details.description ?? '', /full-stack features for government digital services/);
  assert.equal(details.describe_error, null);
  assert.equal(outcome.described, 1);
  // The 429 is still recorded on the Workday job.
  assert.match(db.prepare('SELECT describe_error FROM job_details WHERE url = ?').get(PREMIER).describe_error ?? '', /429/);
});

test('test_ac2_no_second_request_to_host_that_answered_429', async () => {
  const db = await queueInOrder([
    [PREMIER, 'Software Architect', 'Premier, Inc.'],
    [SKYLIGHT, 'Senior/Staff Software Engineer, Fullstack', 'Skylight'],
    [PREMIER_2, 'Senior Software Engineer', 'Premier, Inc.'],
  ]);
  const { fetchImpl, asked } = fakeNetwork();
  await describeJobs({ db, limit: 500, fetchImpl, sleep: noSleep, now: () => NOW });

  const toWorkday = asked.filter((u) => new URL(u).hostname === WORKDAY_HOST);
  assert.deepEqual(toWorkday, [PREMIER], 'exactly one request may go to the Workday site that answered 429');
  assert.ok(asked.some((u) => /skylighthq/.test(u)), `the Greenhouse job must still be fetched; requests made: ${JSON.stringify(asked)}`);
});

test('test_ac3_outcome_reports_rate_limit_and_counts_skipped_jobs_on_that_host', async () => {
  const db = await queueInOrder([
    [PREMIER, 'Software Architect', 'Premier, Inc.'],
    [SKYLIGHT, 'Senior/Staff Software Engineer, Fullstack', 'Skylight'],
    [PREMIER_2, 'Senior Software Engineer', 'Premier, Inc.'],
  ]);
  const { fetchImpl } = fakeNetwork();
  const outcome = await describeJobs({ db, limit: 500, fetchImpl, sleep: noSleep, now: () => NOW });

  assert.equal(outcome.stoppedEarly, true);
  assert.equal(outcome.described, 1, 'Skylight is described');
  assert.equal(outcome.remaining, 1, 'only the second Premier job was skipped because its site answered 429');
  assert.match(formatDescribe(outcome), /Stopped early after a rate limit; 1 jobs were not tried/);
});
