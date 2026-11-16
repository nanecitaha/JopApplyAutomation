// Smart Filler's own crawler (filler/crawl/runner.js) end to end, without a real site: a real dashboard on a test
// database, real headless Chrome pages for "LinkedIn" (every linkedin.com request is answered here, never sent), and
// stand-ins for the Lever and Greenhouse APIs. Chrome's extension API is played by a small stand-in over those pages,
// because Chrome no longer loads an unpacked extension from the command line.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { openChrome } from '../src/crawlers/browser.js';
import { saveSearch } from '../src/db.js';
import { createRunner } from '../src/runner.js';
import { createApp } from '../src/ui.js';
import { addPerson, KEY, OTHER, OTHER_KEY, openTestDb } from './helpers.js';
import { HC_CHECK, HC_SEARCH, hiringCafeRoute } from './mockHiringCafe.js';

const SEARCH = 'https://www.linkedin.com/jobs/search/?keywords=engineer';
const WALL = 'https://www.linkedin.com/jobs/search/?keywords=wall';
const CHECK = 'https://www.linkedin.com/jobs/search/?keywords=check';
const ADMIN_ID = '00000000-0000-4000-8000-0000000000a1';

// ---------- the pretend sites ----------

const cardHtml = (id) => `<div componentkey="job-card-component-ref-${id}" style="height:120px;border:1px solid #ccc">
  <p><span aria-hidden="true">Engineer ${id}</span></p><p>Acme</p><p>Remote (Remote)</p><span>1 day ago</span></div>`;
const searchPage = `<!doctype html><title>Jobs</title><body><main id="list">${Array.from({ length: 30 }, (_, i) => cardHtml(i + 1)).join('')}</main>
<nav><button aria-label="Page 1" aria-current="true">1</button><button aria-label="Page 2" id="p2">2</button></nav>
<script>document.getElementById('p2').onclick = () => {
  document.getElementById('list').innerHTML = ${JSON.stringify(Array.from({ length: 30 }, (_, i) => cardHtml(i + 31)).join(''))};
  document.querySelector('[aria-label="Page 1"]').removeAttribute('aria-current');
  document.getElementById('p2').setAttribute('aria-current', 'true');
};</script></body>`;
// Even jobs apply on the company's Greenhouse; odd ones are Easy Apply (no company link).
const jobPage = (id) => `<!doctype html><title>Job ${id}</title><body><h1>Engineer ${id}</h1>${id % 2 === 0
  ? `<a aria-label="Apply on company website" href="https://www.linkedin.com/safety/go/?url=${encodeURIComponent(`https://job-boards.greenhouse.io/acme/jobs/${id}`)}">Apply</a>`
  : '<button>Easy Apply</button>'}</body>`;
const checkPage = '<!doctype html><title>Security</title><body><h1>Let\'s do a quick security check</h1></body>';

function linkedIn(route) {
  const url = new URL(route.request().url());
  if (url.pathname.startsWith('/jobs/search')) {
    if (url.searchParams.get('keywords') === 'wall') {
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><script>location.replace("https://www.linkedin.com/checkpoint/challenge/x")</script>' });
    }
    if (url.searchParams.get('keywords') === 'check') return route.fulfill({ contentType: 'text/html', body: checkPage });
    return route.fulfill({ contentType: 'text/html', body: searchPage });
  }
  const view = /^\/jobs\/view\/(\d+)/.exec(url.pathname);
  if (view) return route.fulfill({ contentType: 'text/html', body: jobPage(Number(view[1])) });
  return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Sign in</title><body>Sign in</body>' });
}

const leverJobs = Array.from({ length: 70 }, (_, i) => ({ id: `lv${i}`, hostedUrl: `https://jobs.lever.co/acme/lv${i}`, applyUrl: `https://jobs.lever.co/acme/lv${i}/apply`,
  text: `Lever role ${i}`, categories: { location: 'Remote' }, country: 'US', workplaceType: 'remote', createdAt: Date.parse('2026-11-01'), descriptionPlain: `About Lever role ${i}. `.repeat(20), lists: [] }));
const realFetch = globalThis.fetch;
const fetched = [];
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u.startsWith('https://api.lever.co/v0/postings/acme')) { fetched.push(u); return Response.json(leverJobs); }
  const gh = /^https:\/\/boards-api\.greenhouse\.io\/v1\/boards\/acme\/jobs\/(\d+)$/.exec(u);
  if (gh) {
    fetched.push(u);
    return Response.json({ title: `Engineer ${gh[1]}`, company_name: 'Acme', location: { name: 'Austin, TX' }, first_published: '2026-11-02T00:00:00Z',
      content: `<p>${'We build reliable things with C# and .NET. '.repeat(30)}</p>` });
  }
  if (/^https?:\/\/(?!127\.0\.0\.1)/.test(u) && !u.startsWith('data:')) throw new Error(`The test reached out to ${u}`);
  return realFetch(url, init);
};

// ---------- Chrome's extension API, over real pages ----------

let session;
const store = {};
const tabs = new Map();
const windows = new Map();
const loaded = new Set();
let connection = null;
let ids = 1;

function load(tabId, url) {
  const page = tabs.get(tabId);
  page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => {}).then(() => setTimeout(() => {
    for (const fn of loaded) fn(tabId, { status: 'complete' });
  }, 20));
}

globalThis.chrome = {
  runtime: {
    getURL: (path) => (path === 'connection.json' ? `data:application/json,${encodeURIComponent(JSON.stringify(connection))}` : path),
    getManifest: () => ({ version: '3.0.0' }),
  },
  storage: { local: {
    get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((k) => k in store).map((k) => [k, store[k]])),
    set: async (values) => { Object.assign(store, values); },
    remove: async (key) => { delete store[key]; },
  } },
  alarms: { create() {}, onAlarm: { addListener() {} } },
  windows: {
    create: async ({ url }) => {
      const page = await session.context.newPage();
      const tabId = ids++;
      const windowId = ids++;
      tabs.set(tabId, page);
      windows.set(windowId, tabId);
      load(tabId, url);
      return { id: windowId, tabs: [{ id: tabId }] };
    },
    remove: async (windowId) => { await tabs.get(windows.get(windowId))?.close(); windows.delete(windowId); },
  },
  tabs: {
    update: async (tabId, { url }) => { load(tabId, url); return { id: tabId }; },
    get: async (tabId) => ({ id: tabId, url: tabs.get(tabId).url() }),
    onUpdated: { addListener: (fn) => loaded.add(fn), removeListener: (fn) => loaded.delete(fn) },
  },
  // Playwright's evaluate runs in the page's own world, which is what world: 'MAIN' asks Chrome for.
  scripting: { executeScript: async ({ target, func, args = [] }) => [{ result: await tabs.get(target.tabId).evaluate(func, ...args.slice(0, 1)) }] },
};

await import('../../filler/lib/connection.js');
const runner = await import('../../filler/crawl/runner.js');
Object.assign(runner.timing, { paceMin: 5, paceMax: 10, opened: 400, loaded: 20, nextPage: 100, posting: 0 });

// ---------- the dashboard ----------

let f;
before(async () => {
  session = await openChrome({ profileDir: mkdtempSync(join(tmpdir(), 'smart-filler-test-chrome-')), headless: true });
  await session.context.route('https://www.linkedin.com/**', linkedIn);
  await session.context.route('https://hiring.cafe/**', hiringCafeRoute());
  const mine = await openTestDb(':memory:');
  const theirs = addPerson(mine, OTHER, { key: OTHER_KEY, name: 'Other Person' });
  mine.raw.prepare("INSERT INTO boards (ats, region, slug, first_seen) VALUES ('lever', '', 'acme', 'x')").run();
  const search = saveSearch(theirs, { label: 'Engineers', url: SEARCH, maxJobs: 500 }, new Date());
  const dir = mkdtempSync(join(tmpdir(), 'smart-filler-test-'));
  writeFileSync(join(dir, 'bigTech.json'), '[]');
  const runs = createRunner({ config: { root: '/proj' }, cliPath: '/proj/src/cli.js', historyPath: join(dir, 'runs.jsonl'), spawnImpl: () => { throw new Error('nothing runs on the server here'); } });
  const app = createApp({ db: mine.raw, config: { root: '/proj', dbPath: join(dir, 'jobs.db'), bigTechFile: join(dir, 'bigTech.json') }, runner: runs,
    schedule: async () => '', readPage: () => '', accessKey: KEY, gatewaySecret: 'g' });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  // Smart Filler's download points at the website's /ext; here that is the dashboard itself, with the person's key.
  connection = { site: base, server: `${base}/ext`, key: OTHER_KEY };
  store.signedIn = { name: 'Other Person', at: Date.now() };
  const ask = async (body) => (await realFetch(`${base}/api/run`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Job-Apply-Key': OTHER_KEY }, body: JSON.stringify(body) })).json();
  f = { mine, search, app, ask };
});
after(async () => {
  f?.app.close();
  await session?.close();
});

const listOf = (id) => f.mine.raw.prepare('SELECT j.url, j.ats FROM user_jobs u JOIN jobs j ON j.url = u.url WHERE u.user_id = ? ORDER BY j.url').all(id);

test('Find jobs: a LinkedIn search and a Lever board read in Chrome, saved for that person within the limits', async () => {
  assert.equal((await f.ask({ task: 'findJobs' })).queued, true);
  await runner.checkRequests();
  const mine = listOf(OTHER);
  const linkedin = mine.filter((j) => j.url.includes('linkedin.com'));
  const lever = mine.filter((j) => j.url.includes('lever.co'));
  assert.equal(linkedin.length, 50); // 60 on two pages, 50 per search
  assert.equal(lever.length, 50);    // 70 on the board, 50 per board
  assert.equal(listOf(ADMIN_ID).length, 0);
  // Apply links: even jobs apply on Greenhouse, odd ones are Easy Apply and keep their LinkedIn link.
  const onGreenhouse = linkedin.filter((j) => j.ats === 'greenhouse');
  assert.equal(onGreenhouse.length, 25);
  assert.equal(f.mine.raw.prepare("SELECT COUNT(*) AS n FROM jobs WHERE url LIKE 'https://www.linkedin.com/%' AND apply_checked_at IS NULL").get().n, 0);
  // Their descriptions were read from this computer (the Greenhouse API stand-in), and the Lever text came with the board.
  const described = f.mine.raw.prepare(`SELECT COUNT(*) AS n FROM job_details d JOIN user_jobs u ON u.url = d.url AND u.user_id = ?
    WHERE d.description LIKE 'We build reliable things%'`).get(OTHER).n;
  assert.equal(described, 25);
  assert.equal(fetched.filter((u) => u.includes('greenhouse')).length, 25);
  const runs = f.mine.raw.prepare("SELECT sites, status, new_jobs, via FROM search_runs WHERE user_id = ? ORDER BY id").all(OTHER).map((r) => ({ ...r }));
  assert.deepEqual(runs, [{ sites: 'LinkedIn Jobs', status: 'ok', new_jobs: 50, via: 'extension' }, { sites: 'lever board', status: 'ok', new_jobs: 50, via: 'extension' }]);
  assert.match(store.crawlStatus.text, /^Done: 100 new jobs/);
  assert.equal(store.crawlStatus.running, false);
  assert.equal(windows.size, 0); // its windows are closed
  // The next crawl waits (6 hours, and an application first).
  assert.equal((await f.ask({ task: 'findJobs' })).error.includes('6 hours'), true);
});

for (const [name, url, says] of [['a sign-in wall', WALL, /wants you to sign in/], ['a security check', CHECK, /showed a security check/]]) {
  test(`it stops at once at ${name} and says so`, async () => {
    f.mine.raw.prepare('DELETE FROM search_runs WHERE user_id = ?').run(OTHER); // a fresh start for the rules
    assert.equal((await f.ask({ task: 'crawl', url })).queued, true);
    await runner.checkRequests();
    const run = f.mine.raw.prepare('SELECT status, error FROM search_runs WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(OTHER);
    assert.equal(run.status, 'stopped');
    assert.match(run.error, says);
    assert.match(store.crawlStatus.text, says);
    assert.equal(windows.size, 0);
  });
}

// HiringCafe (docs/hiringcafe-crawler.md): the cards' own jobs, read in the page's world, page by page, the same limits.
test('a HiringCafe search is read in Chrome: 50 new jobs under their apply links, each with its description', async () => {
  f.mine.raw.prepare('DELETE FROM search_runs WHERE user_id = ?').run(OTHER); // a fresh start for the rules
  assert.equal((await f.ask({ task: 'crawl', url: HC_SEARCH })).queued, true);
  await runner.checkRequests();
  const cafe = listOf(OTHER).filter((j) => /\/cafe\d+\//.test(j.url));
  assert.equal(cafe.length, 50); // 63 with apply links over 3 pages, 50 per search
  assert.ok(cafe.every((j) => ['greenhouse', 'lever'].includes(j.ats)));
  const described = f.mine.raw.prepare(`SELECT COUNT(*) AS n FROM job_details d JOIN user_jobs u ON u.url = d.url AND u.user_id = ?
    WHERE d.description LIKE 'About Cafe Co %'`).get(OTHER).n;
  assert.equal(described, 50);
  const run = f.mine.raw.prepare('SELECT sites, status, new_jobs, via FROM search_runs WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(OTHER);
  assert.deepEqual({ ...run }, { sites: 'HiringCafe', status: 'ok', new_jobs: 50, via: 'extension' });
  assert.equal(windows.size, 0);
  // The same rules as every search: the next crawl waits.
  assert.equal((await f.ask({ task: 'crawl', url: HC_SEARCH })).error.includes('6 hours'), true);
});

test('HiringCafe\'s Cloudflare check stops the search at once and says so', async () => {
  f.mine.raw.prepare('DELETE FROM search_runs WHERE user_id = ?').run(OTHER);
  assert.equal((await f.ask({ task: 'crawl', url: HC_CHECK })).queued, true);
  await runner.checkRequests();
  const run = f.mine.raw.prepare('SELECT status, error FROM search_runs WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(OTHER);
  assert.equal(run.status, 'stopped');
  assert.match(run.error, /showed a security check/);
  assert.equal(windows.size, 0);
});
