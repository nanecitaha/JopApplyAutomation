// HiringCafe searches on the server's Chrome (docs/hiringcafe-crawler.md), against pretend HiringCafe pages: every
// hiring.cafe request is answered by the test (mockHiringCafe.js), none is sent.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { loadBigTech, loadConfig } from '../src/config.js';
import { openChrome } from '../src/crawlers/browser.js';
import { describeListings } from '../src/crawl.js';
import { hiringcafe, isListing } from '../src/crawlers/hiringcafe.js';
import { findCrawler } from '../src/crawlers/index.js';
import { CheckError, runCrawl } from '../src/crawlers/run.js';
import { recordCrawled } from '../src/db.js';
import { canonicalUrl } from '../src/shared/capture.js';
import { openTestDb } from './helpers.js';
import { HC_CHECK, HC_CLASSIC, HC_SEARCH, hiringCafeRoute } from './mockHiringCafe.js';

const noSleep = async () => {};
const quiet = { log: console.log };
let session;
const seen = [];
before(async () => {
  session = await openChrome({ profileDir: mkdtempSync(join(tmpdir(), 'hiringcafe-test-chrome-')), headless: true });
  await session.context.route('https://hiring.cafe/**', hiringCafeRoute(seen));
  console.log = () => {};
});
after(async () => {
  console.log = quiet.log;
  await session?.close();
});

test('HiringCafe search addresses get the HiringCafe crawler; a single job page does not', () => {
  for (const u of [HC_SEARCH, HC_CLASSIC, 'https://hiringcafe.com/?searchState=x', 'https://www.hiring.cafe/ai-search/abc']) assert.equal(findCrawler(u)?.name, 'HiringCafe', u);
  assert.equal(findCrawler('https://hiring.cafe/job/abc'), null);
  assert.equal(findCrawler('http://hiring.cafe/ai-search/x'), null);
  assert.ok(isListing('https://hiring.cafe/job/cafe-1'));
  assert.ok(!isListing('https://evil.test/job/cafe-1'));
});

test('the server reads the cards\' own jobs page by page and keeps each under its apply link', async () => {
  for (const [url, label] of [[HC_SEARCH, 'Talent Agent'], [HC_CLASSIC, 'Classic']]) {
    const { jobs, reason } = await runCrawl({ url, crawler: hiringcafe, context: session.context, sleep: noSleep, options: { idleRounds: 1, maxJobs: 40 } });
    assert.equal(reason, 'max-jobs', label);
    assert.equal(jobs.length, 40, label);
    // Cards 10, 20, 30... have no apply link and are left out; so 40 jobs reach card 44.
    assert.ok(jobs.every((j) => /^https:\/\/(job-boards\.greenhouse\.io|jobs\.lever\.co)\//.test(j.url)), label);
    const first = jobs.find((j) => j.title === 'Cafe Engineer 1');
    assert.deepEqual({ company: first.company, location: first.location, workplace: first.workplace, listing: first.listing, source: first.source },
      { company: 'Cafe Co 1', location: 'Austin, TX', workplace: 'remote', listing: 'https://hiring.cafe/job/cafe-1', source: 'hiringcafe' }, label);
    assert.ok(jobs.some((j) => j.title === 'Cafe Engineer 30' || j.title === 'Cafe Engineer 31'), `${label}: it went on to page 2`);
    assert.ok(!jobs.some((j) => j.title === 'Cafe Engineer 10'), label);
  }
});

test('each new job\'s description is read from its HiringCafe page and saved as text', async () => {
  const db = await openTestDb();
  const page = await session.context.newPage();
  await page.goto(HC_SEARCH);
  const jobs = (await page.evaluate(hiringcafe.collect)).slice(0, 3).map((j) => ({ ...hiringcafe.normalize(j), source: 'hiringcafe', searchUrl: HC_SEARCH }));
  recordCrawled(db, jobs, { bigTech: loadBigTech(loadConfig()) });
  const counts = await describeListings({ db, crawler: hiringcafe, page, jobs, sleep: noSleep });
  await page.close();
  assert.deepEqual(counts, { described: 3, failed: 0 });
  const text = db.prepare('SELECT description FROM job_details WHERE url = ?').get(canonicalUrl(jobs[0].url)).description;
  // The scraper's own conversion: a blank line between paragraphs, headings and bullets.
  assert.equal(text, 'About Cafe Co 1\n\nWe brew reliable C# and .NET services.\n\nShip APIs\n\nReview code');
  assert.ok(seen.includes('/job/cafe-1'));
});

test('HiringCafe\'s Cloudflare check stops the search at once', async () => {
  await assert.rejects(runCrawl({ url: HC_CHECK, crawler: hiringcafe, context: session.context, sleep: noSleep }),
    (e) => e instanceof CheckError && /HiringCafe showed a security check/.test(e.message));
});
