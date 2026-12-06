// Acceptance tests for work item 20261205-greenhouse-wide-window-12-jobs (work/20261205-greenhouse-wide-window-12-jobs/spec.md).
// Bug: on my.greenhouse.io at a normal desktop window size (1280x720 and up) the crawl saves only the first 12 jobs and
// says "reached the end of the list". At small sizes the same search finds all its jobs.
//
// The owner's rule for this item (intent.md, Constraints): no real Greenhouse account in automated tests. So this is a
// local page, served from 127.0.0.1, that copies the layout measured on the real page on 2026-12-05 (html and body are
// overflow hidden; the window itself never scrolls):
//   800x600   one page-wide container, overflow-y: auto, holds the results list.
//   1280x720  (every element with scrollHeight > clientHeight + 100, measured by the coordinator)
//             1. page-wide wrapper, overflow-y: hidden, 1280x720, scrollHeight 4115 (taller content than the window)
//             2. results list (left column, x=24 y=280 430x408), overflow-y: auto, scrollHeight 2584, the 12 job links
//             3. job-details pane (right column, x=478 y=280 778x408), overflow-y: auto, scrollHeight 7371, no job links
//   Today's scrollStep scrolls only the tallest auto box, the details pane, so the list never moves. On the real page,
//   scrolling the list box to its bottom loads 12 more each time; scrolling the hidden wrapper as well stops loading
//   (the list leaves the window), and scrolling the last link into view does not load more either.
// Greenhouse shows 12 results and appends the next 12 when the end of the list becomes visible in the window. The mock
// does the same with an IntersectionObserver whose root is the window, so the list must be scrolled AND still on screen.
// A 48px footer sits under the last card before that end marker, so bringing the last card into view is not enough,
// which matches the real page, where scrolling the last link into view loaded nothing.
// Cards are real-shaped portal links (my.greenhouse.io/jobs/<company>/<id>, title / company / mode / place / Posted),
// read by the real Greenhouse crawler's collect. Everything else is real: real Chrome (openChrome), real runCrawl,
// real scrollStep.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { openChrome } from '../src/crawlers/browser.js';
import { greenhouseMy } from '../src/crawlers/greenhouseMy.js';
import { runCrawl } from '../src/crawlers/run.js';
import { scrollStep as extensionScrollStep } from '../../filler/crawl/finder/shared/page.js';

const TOTAL = 60;
const BATCH = 12;
const CARD_PX = 120;

// The mock portal page. `button` adds a "Load more" button at the end of the list instead of loading on scroll (AC-3).
function portalPage({ button = false } = {}) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Jobs | Greenhouse</title><style>
    html, body { margin: 0; height: 100%; overflow: hidden; font-family: sans-serif; }
    .card { display: block; height: ${CARD_PX}px; box-sizing: border-box; padding: 8px; border-bottom: 1px solid #ccc; color: inherit; text-decoration: none; }
    /* small layout: one page-wide container scrolls; the list and the details pane don't scroll on their own */
    #wrapper { height: 100vh; overflow-y: auto; }
    #top { height: 62px; background: #024; color: #fff; }
    #list { overflow: visible; }
    #details, #footer { display: none; }
    /* wide layout (desktop sizes): the page-wide wrapper is clipped, and the list and the details pane are two side-by-side
       boxes that scroll on their own; the details pane is much taller than the list and holds no job links */
    @media (min-width: 1024px) {
      #wrapper { overflow-y: hidden; }
      #top { height: 280px; }
      #columns { display: flex; gap: 24px; padding: 0 24px; }
      #list { width: 430px; height: 408px; overflow-y: auto; flex: none; }
      #details { display: block; flex: 1; height: 408px; overflow-y: auto; }
      #details-body { height: ${TOTAL * CARD_PX * 3}px; background: linear-gradient(#fff, #eef); }
      #footer { display: block; height: 3400px; }
    }
  </style></head><body>
  <div id="wrapper">
    <div id="top">Greenhouse - Full Stack Software Engineer</div>
    <div id="columns">
      <div id="list"><div id="cards"></div>${button ? '<button id="more" type="button">Load more</button>' : ''}<div id="list-foot" style="height:48px">Loading more jobs</div><div id="end" style="height:1px"></div></div>
      <div id="details"><div id="details-body">Job description of the selected job</div></div>
    </div>
    <div id="footer">Footer</div>
  </div>
  <script>
    const cards = document.getElementById('cards');
    let shown = 0, loading = false;
    function addBatch() {
      for (let i = 0; i < ${BATCH} && shown < ${TOTAL}; i++) {
        shown++;
        const a = document.createElement('a');
        a.className = 'card';
        a.href = 'https://my.greenhouse.io/jobs/acme' + (shown % 7) + '/' + (7000000 + shown);
        a.innerHTML = '<div>Full Stack Software Engineer ' + shown + '</div><div>Acme ' + (shown % 7) + '</div>'
          + '<div>' + (shown % 2 ? 'Remote' : 'Hybrid') + '</div><div>Austin, TX</div><div>Posted · ' + (1 + shown % 5) + ' days ago</div>';
        cards.appendChild(a);
      }
      if (shown >= ${TOTAL}) document.getElementById('more')?.remove();
    }
    // Like the real site, the next results arrive a moment after they are asked for.
    function loadMore() {
      if (loading || shown >= ${TOTAL}) return;
      loading = true;
      setTimeout(() => { addBatch(); loading = false; }, 150);
    }
    addBatch();
    ${button
      ? "document.getElementById('more').addEventListener('click', loadMore);"
      : "new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) loadMore(); }).observe(document.getElementById('end'));"}
  </script></body></html>`;
}

const chromeInstalled = existsSync('/Applications/Google Chrome.app');
let session;
let server;
let base;

before(async () => {
  if (!chromeInstalled) return;
  server = createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(portalPage({ button: u.searchParams.get('layout') === 'button' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  session = await openChrome({ profileDir: mkdtempSync(join(tmpdir(), 'gh-wide-window-chrome-')), headless: true });
});

after(async () => {
  await session?.close();
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
});

// The same crawl the dashboard runs (runCrawl with the Greenhouse crawler), with the page opened at a given size before
// it loads, as in the reproduction script in intent.md. `scroll` replaces the default step only for AC-4.
async function crawlAt(width, height, { layout = 'scroll', scroll } = {}) {
  const context = session.context;
  const original = context.newPage.bind(context);
  context.newPage = async () => {
    const page = await original();
    await page.setViewportSize({ width, height });
    return page;
  };
  try {
    const crawler = scroll ? { ...greenhouseMy, scroll } : greenhouseMy;
    return await runCrawl({
      url: `${base}/jobs/search?query=Full%20Stack%20Software%20Engineer&layout=${layout}`,
      crawler,
      context,
      options: { maxJobs: 999, idleRounds: 3, minDelayMs: 300, maxDelayMs: 300 },
    });
  } finally {
    context.newPage = original;
  }
}

const skip = !chromeInstalled && 'Google Chrome not installed';

test('ac1_wide_layout_collects_all_jobs: at 1280x720 the crawl loads past the first 12 and collects all 60', { skip }, async () => {
  const r = await crawlAt(1280, 720);
  assert.ok(r.jobs.length > BATCH, `the crawl stopped at ${r.jobs.length} jobs (reason "${r.reason}") in the wide layout; it should load past the first ${BATCH}`);
  assert.equal(r.jobs.length, TOTAL);
  assert.equal(r.reason, 'end');
  assert.equal(r.jobs.at(-1).title, `Full Stack Software Engineer ${TOTAL}`);
});

test('ac1_wide_layout_collects_all_jobs: at 1920x1080 the crawl also collects all 60', { skip }, async () => {
  const r = await crawlAt(1920, 1080);
  assert.equal(r.jobs.length, TOTAL, `the crawl stopped at ${r.jobs.length} jobs (reason "${r.reason}") at 1920x1080`);
  assert.equal(r.reason, 'end');
});

test('ac2_small_layout_still_collects_all_jobs: at 800x600 (overflow-y: auto) the crawl still collects all 60', { skip }, async () => {
  const r = await crawlAt(800, 600);
  assert.equal(r.jobs.length, TOTAL);
  assert.equal(r.reason, 'end');
});

test('ac3_load_more_button_still_works: a list with a "Load more" button still collects all its results', { skip }, async () => {
  for (const [w, h] of [[800, 600], [1280, 720]]) {
    const r = await crawlAt(w, h, { layout: 'button' });
    assert.equal(r.jobs.length, TOTAL, `${w}x${h}: collected ${r.jobs.length}`);
    assert.equal(r.reason, 'end', `${w}x${h}`);
  }
});

test('ac4_extension_copy_matches: the extension\'s scrollStep collects the same 60 jobs on the wide layout as the finder\'s', { skip }, async () => {
  const finder = await crawlAt(1280, 720);
  const extension = await crawlAt(1280, 720, { scroll: extensionScrollStep });
  assert.equal(extension.jobs.length, TOTAL, `the extension's copy stopped at ${extension.jobs.length} jobs (reason "${extension.reason}")`);
  assert.equal(extension.reason, 'end');
  assert.deepEqual(extension.jobs.map((j) => j.url), finder.jobs.map((j) => j.url));
});
