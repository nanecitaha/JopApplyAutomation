import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { scrollStep } from '../src/shared/page.js';
import { loadBigTech, loadConfig } from '../src/config.js';
import { EventEmitter } from 'node:events';
import { chromePath, openChrome, signInChrome } from '../src/crawlers/browser.js';
import { crawlCommand, resolveApplyLinks, SIGN_IN_LINE } from '../src/crawl.js';
import { greenhouseMy, normalize, parsePosted } from '../src/crawlers/greenhouseMy.js';
import { linkedin, readApplyLink } from '../src/crawlers/linkedin.js';
import { crawlerNames, findCrawler } from '../src/crawlers/index.js';
import { LoginRequiredError, runCrawl } from '../src/crawlers/run.js';
import { describeReason, scrollUntilEnd } from '../src/crawlers/scroll.js';
import { openDb, recordCrawled, setApplyUrl, uncheckedApplyLinks } from '../src/db.js';
import { openTestDb } from './helpers.js';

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
  assert.equal(findCrawler('https://www.linkedin.com/jobs/search/?keywords=engineer').source, 'linkedin');
  assert.equal(findCrawler('https://www.linkedin.com/jobs/search-results/?currentJobId=4456192375&keywords=Software%20Engineer%20C%23%20.Net&f_TPR=r86400').source, 'linkedin');
  assert.equal(findCrawler('https://www.linkedin.com/jobs/view/123/'), null);
  assert.throws(() => findCrawler('not a url'), /Not a valid URL/);
  assert.deepEqual(crawlerNames(), ['Greenhouse candidate portal', 'LinkedIn Jobs', 'HiringCafe']);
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
  await assert.rejects(runCrawl({ url: 'https://my.greenhouse.io/jobs/search?query=SDET', crawler: greenhouseMy, context, sleep: noSleep }), (e) => e instanceof LoginRequiredError && /needs you to sign in/.test(e.message) && e.landedOn === 'https://my.greenhouse.io/users/sign_in');
});

test('runCrawl returns jobs in the shared shape with source and search URL', async () => {
  const context = fakeContext({ landOn: 'https://my.greenhouse.io/jobs/search?query=SDET', jobs: [{ url: url(7), title: 'SDET' }] });
  const search = 'https://my.greenhouse.io/jobs/search?query=SDET';
  const { jobs, reason } = await runCrawl({ url: search, crawler: greenhouseMy, context, sleep: noSleep, options: { idleRounds: 2 } });
  assert.equal(reason, 'end');
  assert.deepEqual(jobs, [{ company: null, location: null, url: url(7), title: 'SDET', workplace: 'unknown', postedAt: null, source: 'my.greenhouse.io', searchUrl: search }]);
});

test('recordCrawled logs new jobs as New with their label fields, and leaves known jobs alone', async () => {
  const db = await openTestDb(':memory:');
  const job = (n, title, extra = {}) => ({ url: url(n), title, company: null, location: null, source: 'my.greenhouse.io', searchUrl: 'https://my.greenhouse.io/jobs/search?query=SDET', ...extra });
  const first = recordCrawled(db, [job(1, 'SDET II', { location: 'Austin, TX', workplace: 'remote', postedAt: '2026-01-05T00:00:00.000Z' }), job(2, 'SDET', { location: 'Berlin, Germany' }), job(3, 'Hotel Manager'), job(4, '')], ctx);
  assert.deepEqual(first, { total: 4, added: 4, existing: 0, newPostings: 4 }); // everything the site returned is logged; relevance is the URL's job

  const row = db.prepare('SELECT ats, board, source, search_url, region, workplace, posted_at, status, posting_id FROM my_jobs WHERE url = ?').get(url(1));
  assert.deepEqual({ ...row }, { ats: 'greenhouse', board: 'my.greenhouse.io', source: 'my.greenhouse.io', search_url: 'https://my.greenhouse.io/jobs/search?query=SDET', region: 'us', workplace: 'remote', posted_at: '2026-01-05T00:00:00.000Z', status: 'New', posting_id: '1' });
  assert.equal(db.prepare('SELECT description FROM job_details WHERE url = ?').get(url(1)).description, null);
  assert.equal(db.prepare('SELECT title FROM my_jobs WHERE url = ?').get(url(4)).title, '(untitled)');

  const again = recordCrawled(db, [job(1, 'Changed title'), job(5, 'QA Engineer')], ctx);
  assert.deepEqual(again, { total: 2, added: 1, existing: 1, newPostings: 1 });
  assert.equal(db.prepare('SELECT title FROM my_jobs WHERE url = ?').get(url(1)).title, 'SDET II');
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

  const db = await openTestDb(':memory:');
  recordCrawled(db, [{ ...job, company: 'Everpure', location: 'Bangalore, KA', source: 'my.greenhouse.io', searchUrl: 's' }], ctx);
  const row = db.prepare('SELECT ats, board, region, posting_id, workplace FROM my_jobs').get();
  assert.deepEqual({ ...row }, { ats: 'greenhouse', board: 'purestorage', region: 'non_us', posting_id: '8130107', workplace: 'remote' });
});

// ---------- signing in from a crawl, with no terminal ----------
const SEARCH = 'https://my.greenhouse.io/jobs/search?query=SDET';
const SIGN_IN = 'https://my.greenhouse.io/users/sign_in?return_to=%2Fjobs%2Fsearch';

test('greenhouseMy.signedIn is true on the portal and false on its sign-in pages and other sites', () => {
  assert.equal(greenhouseMy.signedIn(SEARCH), true);
  assert.equal(greenhouseMy.signedIn(SIGN_IN), false);
  assert.equal(greenhouseMy.signedIn('https://my.greenhouse.io/users/verify'), false);
  assert.equal(greenhouseMy.signedIn('https://accounts.google.com/signin'), false);
});

function crawlSetup(contexts, signInOutcome) {
  const dir = mkdtempSync(join(tmpdir(), 'auto-apply-signin-'));
  const cfg = { ...config, dbPath: join(dir, 'jobs.db'), crawl: { ...config.crawl, profileDir: join(dir, 'profile'), minDelayMs: 0, maxDelayMs: 0, idleRounds: 1 } };
  cfg.ready = openTestDb(cfg.dbPath).then((db) => db.close());
  const calls = { open: 0, signIn: [] };
  const deps = {
    openChrome: async () => ({ context: contexts[calls.open++], close: async () => {} }),
    signInChrome: async (args) => {
      calls.signIn.push(args);
      return signInOutcome;
    },
  };
  return { cfg, calls, deps };
}

async function quietly(fn) {
  const lines = [];
  const log = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    return { result: await fn(), lines };
  } catch (error) {
    return { error, lines };
  } finally {
    console.log = log;
  }
}

test('a crawl that hits the sign-in page opens it for the person, then runs the search again and saves the jobs', async () => {
  const { cfg, calls, deps } = crawlSetup([fakeContext({ landOn: SIGN_IN }), fakeContext({ landOn: SEARCH, jobs: [{ url: url(42), title: 'SDET' }] })], 'signed-in');
  await cfg.ready;
  const { error, lines } = await quietly(() => crawlCommand({ url: SEARCH, values: {}, config: cfg, deps }));
  assert.equal(error, undefined);
  assert.equal(calls.open, 2);
  assert.equal(calls.signIn.length, 1);
  assert.equal(calls.signIn[0].url, SIGN_IN); // opens the sign-in page the site chose, so it returns to the search
  assert.equal(calls.signIn[0].profileDir, cfg.crawl.profileDir);
  assert.ok(lines.some((line) => line.startsWith(SIGN_IN_LINE)));
  assert.ok(lines.some((line) => line.startsWith('Signed in. Running the search again.')));
  const db = await openTestDb(cfg.dbPath);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM my_jobs').get().n, 1);
});

test('a crawl reports plainly when nobody signs in, or the sign-in did not take', async () => {
  const timedOut = crawlSetup([fakeContext({ landOn: SIGN_IN })], 'timeout');
  const first = await quietly(() => crawlCommand({ url: SEARCH, values: {}, config: timedOut.cfg, deps: timedOut.deps }));
  assert.match(first.error.message, /Nobody signed in .* within 15 minutes/);
  assert.equal(timedOut.calls.open, 1);

  const stillOut = crawlSetup([fakeContext({ landOn: SIGN_IN }), fakeContext({ landOn: SIGN_IN })], 'closed');
  const second = await quietly(() => crawlCommand({ url: SEARCH, values: {}, config: stillOut.cfg, deps: stillOut.deps }));
  assert.match(second.error.message, /Still not signed in/);
  assert.equal(stillOut.calls.signIn.length, 1); // asks once per run, never in a loop
  assert.doesNotMatch(second.error.message, /node src|terminal/i);
});

// Fake Chrome for signInChrome: each poll of the tab list returns the next entry; killing it makes it exit.
function fakeChrome(tabLists) {
  const child = Object.assign(new EventEmitter(), { exitCode: null, signals: [] });
  child.kill = (signal) => {
    child.signals.push(signal);
    child.exitCode = 0;
    child.emit('exit', 0);
  };
  let poll = 0;
  const fetchImpl = async (address) => {
    if (address.endsWith('/json/version')) throw new Error('no socket in tests'); // falls back to SIGTERM
    const list = tabLists[Math.min(poll++, tabLists.length - 1)];
    if (list === 'starting') throw new Error('not listening yet');
    return { json: async () => list.map((u) => ({ type: 'page', url: u })) };
  };
  return { child, fetchImpl, spawnImpl: () => child };
}

const signInArgs = (fake, extra = {}) => ({
  profileDir: mkdtempSync(join(tmpdir(), 'auto-apply-signin-')), url: SIGN_IN, isSignedIn: greenhouseMy.signedIn, needsLogin: greenhouseMy.needsLogin,
  pollMs: 1, settleMs: 0, spawnImpl: fake.spawnImpl, fetchImpl: fake.fetchImpl, chrome: '/fake/chrome', ...extra,
});

test('signInChrome waits for the sign-in page first, so the search page Chrome opens on is not taken as signed in', async () => {
  const fake = fakeChrome(['starting', [SEARCH], [SIGN_IN], [SIGN_IN], ['https://accounts.google.com/o/oauth2'], [SEARCH]]);
  assert.equal(await signInChrome(signInArgs(fake)), 'signed-in');
  assert.deepEqual(fake.child.signals, ['SIGTERM']); // closes its Chrome so the crawl can use the profile
});

test('signInChrome treats closing every tab, or quitting Chrome, as done, and gives up after its time limit', async () => {
  const closedTabs = fakeChrome([[SIGN_IN], []]);
  assert.equal(await signInChrome(signInArgs(closedTabs)), 'closed');

  const quit = fakeChrome([[SIGN_IN]]);
  setTimeout(() => quit.child.kill('quit'), 20);
  assert.equal(await signInChrome(signInArgs(quit)), 'closed');

  const idle = fakeChrome([[SIGN_IN]]);
  assert.equal(await signInChrome(signInArgs(idle, { timeoutMs: 30 })), 'timeout');
  assert.deepEqual(idle.signals ?? idle.child.signals, ['SIGTERM']);
});

test('pagination collects unique results across all available pages', async () => {
  let page = 0;
  const pages = [['1', '2'], ['2', '3'], ['4']];
  const result = await scrollUntilEnd({
    collect: async () => pages[page].map(url => ({ url, title: url })),
    scroll: async () => {},
    nextPage: async () => page + 1 < pages.length && Boolean(++page),
    sleep: async () => {},
    options: { idleRounds: 1 },
  });
  assert.equal(result.reason, 'end');
  assert.deepEqual(result.jobs.map(job => job.url), ['1', '2', '3', '4']);
});

// LinkedIn's newer /jobs/search-results/ page (structure read from the real page, Nov 2026): the list scrolls inside
// its own box, result cards are buttons with the job id in componentkey and no links, the open job's link sits in the
// detail pane, and pages are "Page N" buttons. 12 cards a page, 2 pages.
test('real Chrome: LinkedIn search-results layout is scrolled, paged and collected without the detail-pane job', { skip: !chromeInstalled && 'Google Chrome not installed' }, async () => {
  const html = `<body style="margin:0"><div componentkey="SearchResultsMainContent" style="height:300px;overflow-y:auto"><div id="list"></div></div>
    <div id="detail"><a href="https://www.linkedin.com/jobs/view/999/?trackingId=x">Open job</a></div>
    <button aria-label="Page 1" aria-current="true" id="p1">1</button><button aria-label="Page 2" aria-current="false" id="p2">2</button>
    <script>
      function draw(page) {
        list.innerHTML = '';
        for (let i = 1; i <= 12; i++) {
          const id = 4400000000 + page * 100 + i;
          list.insertAdjacentHTML('beforeend', '<div style="height:100px"><div role="button" componentkey="job-card-component-ref-' + id + '"><div componentkey="job-card-component-ref-' + id + '">'
            + '<p><span>Engineer ' + page + '-' + i + ' (Verified job)</span><span aria-hidden="true">Engineer ' + page + '-' + i + '<span> </span></span></p>'
            + '<div><p>Acme ' + i + '</p></div><p>Irvine, CA (' + (i % 2 ? 'Remote' : 'On-site') + ')</p><span>' + i + ' hours ago</span></div></div></div>');
        }
        document.querySelector('[componentkey=SearchResultsMainContent]').scrollTop = 0;
      }
      draw(1);
      p2.onclick = () => { draw(2); p1.setAttribute('aria-current', 'false'); p2.setAttribute('aria-current', 'true'); };
    </script></body>`;
  const session = await openChrome({ profileDir: mkdtempSync(join(tmpdir(), 'auto-apply-chrome-')), headless: true });
  try {
    const page = await session.context.newPage();
    await page.setContent(html);
    const result = await scrollUntilEnd({
      collect: () => page.evaluate(linkedin.collect),
      scroll: () => page.evaluate(linkedin.scroll),
      nextPage: () => linkedin.nextPage(page),
      sleep: (ms) => page.waitForTimeout(ms),
      options: { minDelayMs: 200, maxDelayMs: 200, idleRounds: 2, maxJobs: 500 },
    });
    assert.equal(result.jobs.length, 24, JSON.stringify(result.jobs.map((j) => j.title)));
    assert.ok(!result.jobs.some((j) => j.url.includes('/999/')), 'the job open in the detail pane is not a search result');
    assert.deepEqual(result.jobs[0], { url: 'https://www.linkedin.com/jobs/view/4400000101/', title: 'Engineer 1-1', company: 'Acme 1',
      location: 'Irvine, CA (Remote)', workMode: 'Remote', posted: '1 hours ago', postedDate: null });
    assert.equal(result.jobs.at(-1).title, 'Engineer 2-12');
    assert.equal(linkedin.normalize(result.jobs[1], new Date('2026-11-14T12:00:00Z')).workplace, 'onsite');
  } finally {
    await session.close();
  }
});

// A LinkedIn job page (structure read from a real one, Nov 2026): the Apply button is a link labelled "Apply on company
// website" that LinkedIn wraps as /safety/go/?url=..., and the description has safety/go links of its own.
test('real Chrome: the Apply link is read from its label, never from links in the description; Easy Apply has none', { skip: !chromeInstalled && 'Google Chrome not installed' }, async () => {
  const go = (target) => 'https://www.linkedin.com/safety/go/?url=' + encodeURIComponent(target) + '&urlhash=x';
  const workday = 'https://meijer.wd5.myworkdayjobs.com/Meijer/job/Michigan/Senior-Software-Engineer---NET_R000717426-1?source=LinkedIn';
  const session = await openChrome({ profileDir: mkdtempSync(join(tmpdir(), 'auto-apply-chrome-')), headless: true });
  try {
    const page = await session.context.newPage();
    await page.setContent(`<div id="description"><a href="${go('https://careers.example.com/pay')}" aria-label="Open https://careers.example.com/pay">pay</a></div>
      <a href="${go(workday)}" aria-label="Apply on company website" target="_blank">Apply</a>`);
    assert.deepEqual(await page.evaluate(readApplyLink), { applyUrl: workday });
    await page.setContent(`<div id="description"><a href="${go('https://careers.example.com/pay')}">https://careers.example.com/pay</a></div><button>Easy Apply</button>`);
    assert.deepEqual(await page.evaluate(readApplyLink), { applyUrl: null });
  } finally {
    await session.close();
  }
});

test('a LinkedIn job gets its application address and site type, unless that job is already listed', async () => {
  const db = await openTestDb(':memory:');
  const li = (id) => `https://www.linkedin.com/jobs/view/${id}/`;
  recordCrawled(db, [1, 2, 3].map((id) => ({ url: li(id), title: `Job ${id}`, company: 'Acme', source: 'linkedin', searchUrl: null })), ctx);
  recordCrawled(db, [{ url: 'https://job-boards.greenhouse.io/acme/jobs/22', title: 'Job 2', company: 'Acme', source: 'test', searchUrl: null }], ctx);
  const targets = {
    [li(1)]: 'https://meijer.wd5.myworkdayjobs.com/Meijer/job/Michigan/Senior-Software-Engineer---NET_R000717426-1?source=LinkedIn',
    [li(2)]: 'https://job-boards.greenhouse.io/acme/jobs/22',
    [li(3)]: null, // Easy Apply
  };
  const crawler = { applyLink: async (_page, url) => targets[url + '/'] };
  const context = { newPage: async () => ({ close: async () => {} }) };
  await resolveApplyLinks({ db, crawler, context, urls: Object.keys(targets).map((u) => u.replace(/\/$/, '')), sleep: noSleep });
  const row = (id) => ({ ...db.prepare('SELECT apply_url AS applyUrl, ats FROM my_jobs WHERE url = ?').get(li(id).replace(/\/$/, '')) });
  assert.deepEqual(row(1), { applyUrl: 'https://meijer.wd5.myworkdayjobs.com/Meijer/job/Michigan/Senior-Software-Engineer---NET_R000717426-1', ats: 'workday' });
  assert.equal(row(2).ats, 'linkedin', 'the Greenhouse job is already listed, so the LinkedIn copy stays unfillable');
  assert.deepEqual(row(3), { applyUrl: 'https://www.linkedin.com/jobs/view/3', ats: 'linkedin' }, 'Easy Apply keeps the LinkedIn link');
  assert.equal(setApplyUrl(db, li(1).replace(/\/$/, ''), targets[li(1)]), 'same');
});

test('Apply links a crawl did not get to are left unchecked, so the next crawl finishes them first; a sign-out stops it', async () => {
  const db = await openTestDb(':memory:');
  const li = (id) => `https://www.linkedin.com/jobs/view/${id}`;
  recordCrawled(db, [1, 2, 3, 4].map((id) => ({ url: li(id), title: `Job ${id}`, company: 'Acme', source: 'linkedin', searchUrl: null })), ctx);
  assert.deepEqual(uncheckedApplyLinks(db, 'linkedin'), [1, 2, 3, 4].map(li), 'jobs found before links were read are picked up too');
  const context = { newPage: async () => ({ close: async () => {}, url: () => 'https://www.linkedin.com/jobs/view/x' }) };
  const answers = { [li(1)]: 'https://job-boards.greenhouse.io/acme/jobs/7', [li(2)]: null, [li(3)]: new Error('page timed out') };
  const crawler = { source: 'linkedin', applyLink: async (_p, u) => { const a = answers[u]; if (a instanceof Error) throw a; return a; } };
  // The crawl was closed before job 4: jobs 1-3 were tried.
  await quietly(() => resolveApplyLinks({ db, crawler, context, urls: [1, 2, 3].map(li), sleep: noSleep }));
  assert.deepEqual(uncheckedApplyLinks(db, 'linkedin'), [li(3), li(4)], 'Workday/Greenhouse link saved and Easy Apply both count as checked; a failed read is retried');

  const signedOut = { ...crawler, name: 'LinkedIn Jobs', needsLogin: linkedin.needsLogin, applyLink: async () => null };
  const loginPage = { newPage: async () => ({ close: async () => {}, url: () => 'https://www.linkedin.com/login' }) };
  await assert.rejects(resolveApplyLinks({ db, crawler: signedOut, context: loginPage, urls: [li(3), li(4)], sleep: noSleep }), LoginRequiredError);
  assert.deepEqual(uncheckedApplyLinks(db, 'linkedin'), [li(3), li(4)], 'a signed-out page is never taken as Easy Apply');
});

test('chromePath finds Chrome where each system installs it, and says plainly when it is missing', () => {
  const on = (...paths) => (p) => paths.includes(p);
  assert.equal(chromePath({ platform: 'darwin', env: {}, exists: on('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome') }),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  const winEnv = { PROGRAMFILES: 'C:\\Program Files', 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' };
  const perUser = chromePath({ platform: 'win32', env: winEnv, exists: (p) => p.startsWith('C:\\Users') && p.endsWith('chrome.exe') });
  assert.match(perUser, /^C:\\Users\\me\\AppData\\Local[\\/]Google[\\/]Chrome[\\/]Application[\\/]chrome\.exe$/);
  const system = chromePath({ platform: 'win32', env: winEnv, exists: (p) => p.startsWith('C:\\Program Files') });
  assert.match(system, /^C:\\Program Files[\\/]Google/, 'Program Files is tried first');
  assert.throws(() => chromePath({ platform: 'win32', env: winEnv, exists: () => false }), /Google Chrome wasn't found\. Install it/);
  assert.throws(() => chromePath({ platform: 'sunos', env: {}, exists: () => true }), /doesn't know where Chrome goes on sunos/);
});
