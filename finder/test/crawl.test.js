import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { scrollStep } from '../src/shared/page.js';
import { loadBigTech, loadConfig } from '../src/config.js';
import { openChrome } from '../src/crawlers/browser.js';
import { greenhouseMy, normalize, parsePosted } from '../src/crawlers/greenhouseMy.js';
import { crawlerNames, findCrawler } from '../src/crawlers/index.js';
import { LoginRequiredError, runCrawl } from '../src/crawlers/run.js';
import { describeReason, scrollUntilEnd } from '../src/crawlers/scroll.js';
import { openDb, recordCrawled } from '../src/db.js';

const config = loadConfig();
const ctx = { bigTech: loadBigTech(config) };
const noSleep = async () => {};
const url = (n) => `https://my.greenhouse.io/jobs/${n}`;

// Fake page: each scroll reveals the next batch of jobs.
function growing(batches) {
  let shown = 0;
  return {
    collect: async () => batches.slice(0, shown + 1).flat().map((n) => ({ url: url(n), title: `Job ${n}` })),
    scroll: async () => {
      shown = Math.min(shown + 1, batches.length - 1);
    },
  };
}

test('scrollUntilEnd collects everything and stops when the list ends', async () => {
  const result = await scrollUntilEnd({ ...growing([[1, 2], [3, 4], [5]]), sleep: noSleep, options: { idleRounds: 2 } });
  assert.deepEqual(result.jobs.map((j) => j.title), ['Job 1', 'Job 2', 'Job 3', 'Job 4', 'Job 5']);
  assert.equal(result.reason, 'end');
  assert.equal(result.scrolls, 4);
});

test('scrollUntilEnd honors the job, scroll and time limits', async () => {
  const maxJobs = await scrollUntilEnd({ ...growing([[1, 2, 3], [4, 5, 6]]), sleep: noSleep, options: { maxJobs: 4 } });
  assert.equal(maxJobs.reason, 'max-jobs');
  assert.equal(maxJobs.jobs.length, 4);

  const maxScrolls = await scrollUntilEnd({ ...growing([[1], [2], [3], [4]]), sleep: noSleep, options: { maxScrolls: 2, idleRounds: 5 } });
  assert.equal(maxScrolls.reason, 'max-scrolls');
  assert.equal(maxScrolls.jobs.length, 3);

  let t = 0;
  const timed = await scrollUntilEnd({ ...growing([[1], [2], [3]]), sleep: noSleep, options: { maxMs: 1000, idleRounds: 5 }, now: () => (t += 600) });
  assert.equal(timed.reason, 'time');
  assert.equal(describeReason('time'), 'stopped at the time limit');
});

test('scrollUntilEnd keeps the link that carries the title when a card has several links', async () => {
  const pages = [[{ url: url(1), title: '' }], [{ url: url(1), title: 'SDET II' }]];
  let i = 0;
  const result = await scrollUntilEnd({ collect: async () => pages[Math.min(i, 1)], scroll: async () => i++, sleep: noSleep, options: { idleRounds: 2 } });
  assert.deepEqual(result.jobs, [{ url: url(1), title: 'SDET II' }]);
});

test('findCrawler picks the crawler from the URL host and says so for unknown sites', () => {
  assert.equal(findCrawler('https://my.greenhouse.io/jobs/search?query=SDET'), greenhouseMy);
  assert.equal(findCrawler('https://my.greenhouse.io/jobs/search?query=QA%20'), greenhouseMy);
  assert.equal(findCrawler('https://example.com/jobs?q=qa'), null);
  assert.equal(findCrawler('https://my.greenhouse.io/users/sign_in'), null);
  assert.throws(() => findCrawler('not a url'), /Not a valid URL/);
  assert.deepEqual(crawlerNames(), ['Greenhouse candidate portal']);
});

function fakeContext({ landOn, jobs = [] }) {
  const page = {
    goto: async () => {},
    waitForLoadState: async () => {},
    url: () => landOn,
    close: async () => {},
    evaluate: async (fn) => (fn === scrollStep ? undefined : jobs),
  };
  return { newPage: async () => page };
}

test('runCrawl stops with a clear message when the site sends the browser to sign-in', async () => {
  const context = fakeContext({ landOn: 'https://my.greenhouse.io/users/sign_in' });
  await assert.rejects(runCrawl({ url: 'https://my.greenhouse.io/jobs/search?query=SDET', crawler: greenhouseMy, context, sleep: noSleep }), (e) => e instanceof LoginRequiredError && /crawl --login/.test(e.message));
});

test('runCrawl returns jobs in the shared shape with source and search URL', async () => {
  const context = fakeContext({ landOn: 'https://my.greenhouse.io/jobs/search?query=SDET', jobs: [{ url: url(7), title: 'SDET' }] });
  const search = 'https://my.greenhouse.io/jobs/search?query=SDET';
  const { jobs, reason } = await runCrawl({ url: search, crawler: greenhouseMy, context, sleep: noSleep, options: { idleRounds: 2 } });
  assert.equal(reason, 'end');
  assert.deepEqual(jobs, [{ company: null, location: null, url: url(7), title: 'SDET', workplace: 'unknown', postedAt: null, source: 'my.greenhouse.io', searchUrl: search }]);
});

test('recordCrawled logs new jobs as New with their label fields, and leaves known jobs alone', async () => {
  const db = await openDb(':memory:');
  const job = (n, title, extra = {}) => ({ url: url(n), title, company: null, location: null, source: 'my.greenhouse.io', searchUrl: 'https://my.greenhouse.io/jobs/search?query=SDET', ...extra });
  const first = recordCrawled(db, [job(1, 'SDET II', { location: 'Austin, TX', workplace: 'remote', postedAt: '2026-01-05T00:00:00.000Z' }), job(2, 'SDET', { location: 'Berlin, Germany' }), job(3, 'Hotel Manager'), job(4, '')], ctx);
  assert.deepEqual(first, { total: 4, added: 4, existing: 0 }); // everything the site returned is logged; relevance is the URL's job

  const row = db.prepare('SELECT ats, board, source, search_url, region, workplace, posted_at, status, posting_id FROM jobs WHERE url = ?').get(url(1));
  assert.deepEqual({ ...row }, { ats: 'greenhouse', board: 'my.greenhouse.io', source: 'my.greenhouse.io', search_url: 'https://my.greenhouse.io/jobs/search?query=SDET', region: 'us', workplace: 'remote', posted_at: '2026-01-05T00:00:00.000Z', status: 'New', posting_id: '1' });
  assert.equal(db.prepare('SELECT description FROM job_details WHERE url = ?').get(url(1)).description, null);
  assert.equal(db.prepare('SELECT title FROM jobs WHERE url = ?').get(url(4)).title, '(untitled)');

  const again = recordCrawled(db, [job(1, 'Changed title'), job(5, 'QA Engineer')], ctx);
  assert.deepEqual(again, { total: 2, added: 1, existing: 1 });
  assert.equal(db.prepare('SELECT title FROM jobs WHERE url = ?').get(url(1)).title, 'SDET II');
});

// Real Chrome against a local page that loads 25 more jobs each time you scroll to the bottom (75 in all).
const chromeInstalled = existsSync('/Applications/Google Chrome.app');
test('real Chrome: scrolls an infinite-scroll page to its end and collects every job', { skip: !chromeInstalled && 'Google Chrome not installed' }, async () => {
  const html = `<body style="margin:0"><div id="list"></div><script>
    let n = 0;
    function add() { for (let i = 0; i < 25 && n < 75; i++) { n++; const a = document.createElement('a'); a.href = 'https://my.greenhouse.io/jobs/acme/' + (1000 + n);
      a.innerHTML = (n === 3 ? '<div>A</div>' : '') + '<div>SDET ' + n + '</div><div>Acme</div><div>Hybrid</div><div>Austin, TX</div><div>Posted · 2 days ago</div>'; a.style.cssText = 'display:block;height:80px'; list.appendChild(a); } }
    add();
    addEventListener('scroll', () => { if (innerHeight + scrollY >= document.body.scrollHeight - 50) add(); });
  </script></body>`;
  const session = await openChrome({ profileDir: mkdtempSync(join(tmpdir(), 'auto-apply-chrome-')), headless: true });
  try {
    const page = await session.context.newPage();
    await page.setContent(html);
    const result = await scrollUntilEnd({
      collect: () => page.evaluate(greenhouseMy.collect),
      scroll: () => page.evaluate(scrollStep),
      sleep: (ms) => page.waitForTimeout(ms),
      options: { minDelayMs: 400, maxDelayMs: 400, idleRounds: 3, maxJobs: 500 },
    });
    assert.equal(result.reason, 'end');
    assert.equal(result.jobs.length, 75);
    assert.deepEqual(result.jobs[0], { url: 'https://my.greenhouse.io/jobs/acme/1001', title: 'SDET 1', company: 'Acme', workMode: 'Hybrid', location: 'Austin, TX', posted: '2 days ago', raw: 'SDET 1 | Acme | Hybrid | Austin, TX | Posted · 2 days ago' });
    assert.equal(result.jobs.at(-1).title, 'SDET 75');
    // a card that starts with the one-letter logo placeholder still yields the right title and company
    assert.deepEqual([result.jobs[2].title, result.jobs[2].company, result.jobs[2].location], ['SDET 3', 'Acme', 'Austin, TX']);
  } finally {
    await session.close();
  }
});

test('parsePosted turns the portal\'s relative ages into timestamps', () => {
  const now = new Date('2026-11-03T12:00:00.000Z');
  assert.equal(parsePosted('1 day ago', now), '2026-11-02T12:00:00.000Z');
  assert.equal(parsePosted('12 hours ago', now), '2026-11-03T00:00:00.000Z');
  assert.equal(parsePosted('2 weeks ago', now), '2026-10-20T12:00:00.000Z');
  assert.equal(parsePosted('Last week', now), '2026-10-27T12:00:00.000Z');
  assert.equal(parsePosted('Yesterday', now), '2026-11-02T12:00:00.000Z');
  assert.equal(parsePosted('sometime', now), null);
  assert.equal(parsePosted(null, now), null);
});

test('normalize maps a portal job link to the public board URL, which joins the board registry', async () => {
  const now = new Date('2026-11-03T12:00:00.000Z');
  const job = normalize({ url: 'https://my.greenhouse.io/jobs/purestorage/8130107', title: 'SDET', workMode: 'Remote', posted: '1 day ago' }, now);
  assert.equal(job.url, 'https://job-boards.greenhouse.io/purestorage/jobs/8130107');
  assert.equal(job.workplace, 'remote');
  assert.equal(job.postedAt, '2026-11-02T12:00:00.000Z');
  assert.equal(normalize({ url: 'https://my.greenhouse.io/jobs/purestorage/8130107', workMode: 'In person' }, now).workplace, 'onsite');
  assert.equal(normalize({ url: 'https://my.greenhouse.io/jobs/purestorage/8130107', workMode: 'Hybrid' }, now).workplace, 'hybrid');

  const db = await openDb(':memory:');
  recordCrawled(db, [{ ...job, company: 'Everpure', location: 'Bangalore, KA', source: 'my.greenhouse.io', searchUrl: 's' }], ctx);
  const row = db.prepare('SELECT ats, board, region, posting_id, workplace FROM jobs').get();
  assert.deepEqual({ ...row }, { ats: 'greenhouse', board: 'purestorage', region: 'non_us', posting_id: '8130107', workplace: 'remote' });
});
