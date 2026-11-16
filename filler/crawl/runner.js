// Smart Filler's searches, in the person's own Chrome (docs/phase-2-extension.md, section 4). The website asks (Search
// now, Find jobs); this takes the request, reads the search pages and the public board lists from this computer, and
// sends what it read to the website, which keeps the rules and saves it for this person only.
//
// Safe for their accounts: one search at a time, 2 to 5 seconds between pages and jobs, and it stops at once at a
// sign-in wall or a check (CAPTCHA, "verify you're human"), saying so. It never tries to get past one.
import { findCrawler } from './finder/crawlers/index.js';
import { listJobs } from './finder/adapters.js';
import { fetchPosting } from './finder/fetchPosting.js';
import { HttpError } from './finder/http.js';
import { scrollStep } from './finder/shared/page.js';
import { readApplyLink } from './finder/crawlers/linkedin.js';
import { nextLinkedInPage, pageCheck } from './page.js';

const C = globalThis.SFConnection;
// How long it waits: between pages and jobs (paceMin to paceMax, random), after a window opens and after a page loads.
// Only tests make these shorter.
export const timing = { paceMin: 2000, paceMax: 5000, opened: 2500, loaded: 1500, nextPage: 2500, posting: 400 };
const LIMITS = { scrolls: 40, idleRounds: 3, pages: 5, minutes: 20, postings: 50, sendEvery: 25 };
const ALARM = 'smart-filler-requests';
let running = false;
let stopAsked = false;

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pace = () => sleep(timing.paceMin + Math.random() * (timing.paceMax - timing.paceMin));

class Stop extends Error {}

async function status(text, running_ = true) {
  await chrome.storage.local.set({ crawlStatus: { text, running: running_, at: Date.now() } });
}

// A call to the website's /ext/crawl/* (the base already ends in /ext).
async function api(path, body) {
  const { settings } = await chrome.storage.local.get('settings');
  const { base } = await C.target(settings);
  const init = body === undefined ? { headers: await C.headers(settings) }
    : { method: 'POST', headers: await C.headers(settings, { 'Content-Type': 'application/json' }), body: JSON.stringify(body) };
  const res = await fetch(base + path, init);
  await C.noteLatest(res);
  if (res.status === 401) throw Object.assign(new Error(await C.noteRefusal(res)), { status: 401 });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || data.message || `The website answered ${res.status}.`), { status: res.status, rule: data.rule });
  return data;
}

// ---------- a tab of its own, in a window of its own ----------

function waitForLoad(tabId, timeoutMs = 30_000) {
  return new Promise((resolve) => {
    const done = () => { chrome.tabs.onUpdated.removeListener(listener); clearTimeout(timer); resolve(); };
    const listener = (id, info) => { if (id === tabId && info.status === 'complete') done(); };
    const timer = setTimeout(done, timeoutMs);
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function openWindow(url) {
  const win = await chrome.windows.create({ url, focused: false, state: 'normal', width: 1280, height: 900 });
  const tabId = win.tabs[0].id;
  await waitForLoad(tabId);
  await sleep(timing.opened);
  return { windowId: win.id, tabId };
}

async function go(tabId, url) {
  await chrome.tabs.update(tabId, { url });
  await waitForLoad(tabId);
  await sleep(timing.loaded);
}

// world 'MAIN': the page's own JavaScript, for crawlers that read the page's data (HiringCafe's React jobs).
async function inPage(tabId, func, args = [], world = 'ISOLATED') {
  const [first] = await chrome.scripting.executeScript({ target: { tabId }, func, args, world });
  return first?.result;
}

const tabUrl = async (tabId) => (await chrome.tabs.get(tabId)).url || '';

// Stops the whole crawl when the site wants a sign-in or shows a check.
async function guard(tabId, crawler) {
  const url = await tabUrl(tabId);
  if (crawler.needsLogin?.(url)) throw new Stop(`${crawler.name} wants you to sign in. Sign in to it in Chrome, then run the search again from the website.`);
  let check = await inPage(tabId, pageCheck);
  if (!check?.blocked && crawler.check) check = await inPage(tabId, crawler.check, [], crawler.world);
  if (check?.blocked) throw new Stop(`${crawler.name} showed ${check.reason}. Smart Filler stopped. Deal with it in Chrome yourself, wait a while, then search again.`);
}

// ---------- one search page ----------

async function runSearch(source, start, ctx) {
  const crawler = findCrawler(source.url);
  const found = new Map();
  let unsent = [];
  let left = start.maxNew;
  let added = 0;
  const applyLinks = [];
  const postings = [];
  const send = async () => {
    if (!unsent.length) return;
    const r = await api('/crawl/jobs', { runId: start.runId, jobs: unsent });
    unsent = [];
    added += r.added;
    left = r.left;
    applyLinks.push(...(r.needApplyLink || []));
    postings.push(...(r.needPosting || []));
  };
  const world = crawler.world || 'ISOLATED';
  const { windowId, tabId } = await openWindow(source.url);
  ctx.windows.push(windowId);
  await guard(tabId, crawler);
  const began = Date.now();
  let idle = 0, scrolls = 0, pages = 1;
  while (left > 0 && !stopAsked) {
    const before = found.size;
    for (const job of (await inPage(tabId, crawler.collect, [], world)) || []) {
      if (job?.url && !found.has(job.url)) { found.set(job.url, job); unsent.push(job); }
    }
    idle = found.size === before ? idle + 1 : 0;
    await status(`Searching ${crawler.name}: ${found.size} found, ${added} new so far.`);
    if (unsent.length >= Math.min(LIMITS.sendEvery, left)) await send();
    if (left <= 0 || scrolls >= LIMITS.scrolls || Date.now() - began > LIMITS.minutes * 60_000) break;
    // A site that pages (HiringCafe) moves on as soon as a page gave nothing new; LinkedIn after a few tries.
    if (idle >= (crawler.nextPageInPage ? 1 : LIMITS.idleRounds)) {
      const nextPage = crawler.nextPageInPage || (crawler.source === 'linkedin' ? nextLinkedInPage : null);
      if (!nextPage || pages >= LIMITS.pages || !(await inPage(tabId, nextPage, [], world))) break;
      pages++;
      idle = 0;
      await sleep(timing.nextPage);
      await guard(tabId, crawler);
    } else {
      const moved = await inPage(tabId, crawler.scroll ?? scrollStep, [], world);
      if (moved?.advanced) idle = 0;
    }
    scrolls++;
    await pace();
  }
  await send();
  // LinkedIn lists jobs; their real application is on the company's site, behind the Apply button.
  if (crawler.applyLink && applyLinks.length) await readApplyLinks(tabId, crawler, applyLinks);
  // HiringCafe: each new job's description, from its HiringCafe page, read inside this search page.
  if (crawler.describe && postings.length) await readListings(tabId, crawler, postings);
  return { found: found.size, added };
}

async function readListings(tabId, crawler, items) {
  let batch = [];
  for (const [i, { url, read }] of items.entries()) {
    if (stopAsked) break;
    await status(`Reading job descriptions on ${crawler.name}: ${i + 1} of ${items.length}.`);
    const r = (await inPage(tabId, crawler.describe, [read], crawler.world || 'ISOLATED')) || {};
    batch.push(r.text ? { url, posting: { text: r.text } } : { url, error: r.error || 'Smart Filler could not read it.' });
    if (batch.length >= 10) { await api('/crawl/postings', { items: batch }); batch = []; }
    await pace();
  }
  if (batch.length) await api('/crawl/postings', { items: batch });
  await guard(tabId, crawler);
}

async function readApplyLinks(tabId, crawler, urls) {
  let batch = [];
  for (const [i, url] of urls.entries()) {
    if (stopAsked) break;
    await status(`Reading where to apply: ${i + 1} of ${urls.length}.`);
    await go(tabId, url);
    await guard(tabId, crawler);
    const { applyUrl } = (await inPage(tabId, readApplyLink)) || {};
    batch.push({ url, applyUrl: applyUrl || null });
    if (batch.length >= 10) { await api('/crawl/apply-links', { items: batch }); batch = []; }
    await pace();
  }
  if (batch.length) await api('/crawl/apply-links', { items: batch });
}

// ---------- one company board (its public API, from this computer) ----------

async function runBoard(source, start) {
  await status(`Reading the ${source.board.ats} board ${source.board.slug}.`);
  const jobs = (await listJobs(source.board)).map((j) => ({ ...j, text: (j.text || '').slice(0, 60_000) }));
  let added = 0;
  for (let i = 0; i < jobs.length || i === 0; i += 100) {
    const part = jobs.slice(i, i + 100);
    const r = await api('/crawl/boards', { runId: start.runId, jobs: part, last: i + 100 >= jobs.length });
    added += r.added;
    if (stopAsked) break;
  }
  return { found: jobs.length, added };
}

// ---------- what's left: postings to read, Apply links to read ----------

async function finishWork(ctx) {
  const work = await api('/crawl/work');
  let items = [];
  for (const [i, { url, read }] of work.postings.slice(0, LIMITS.postings).entries()) {
    if (stopAsked) break;
    await status(`Reading job descriptions: ${i + 1} of ${Math.min(work.postings.length, LIMITS.postings)}.`);
    try {
      items.push({ url, posting: await fetchPosting(read || url) });
    } catch (e) {
      items.push(e instanceof HttpError && (e.status === 404 || e.status === 410) ? { url, closed: true } : { url, error: String(e.message).slice(0, 300) });
    }
    if (items.length >= 10) { await api('/crawl/postings', { items }); items = []; }
    await sleep(timing.posting);
  }
  if (items.length) await api('/crawl/postings', { items });
  if (work.applyLinks.length && !stopAsked) {
    const crawler = findCrawler('https://www.linkedin.com/jobs/search/');
    const { windowId, tabId } = await openWindow('about:blank');
    ctx.windows.push(windowId);
    await readApplyLinks(tabId, crawler, work.applyLinks);
  }
}

// ---------- one request from the website ----------

function sourcesFor(request, plan) {
  const d = request.detail || {};
  const searches = (ids) => plan.searches.filter((s) => !ids || ids.includes(s.id)).map((s) => ({ kind: 'search', url: s.url, searchId: s.id, maxJobs: s.maxJobs, label: s.label }));
  const boards = () => plan.boards.map((board) => ({ kind: 'board', board, label: `${board.ats}/${board.slug}` }));
  let list = [];
  if (request.kind === 'crawl') list = [{ kind: 'search', url: d.url, searchId: d.searchId, maxJobs: d.maxJobs, label: d.url }];
  else if (request.kind === 'searches') list = searches(d.ids);
  else if (request.kind === 'discover') list = boards();
  else if (request.kind === 'findJobs') list = [...searches(), ...boards()];
  return plan.admin ? list : list.slice(0, plan.rules.perCrawl);
}

export async function runRequest(request) {
  const ctx = { windows: [] };
  const device = await C.device();
  let crawl = null, total = 0, summary = '';
  try {
    const plan = await api('/crawl/plan');
    const sources = sourcesFor(request, plan);
    if (!sources.length) summary = 'Nothing to search: add a saved search or a board on the website.';
    for (const source of sources) {
      if (stopAsked) break;
      let start;
      try {
        start = await api('/crawl/run/start', { kind: source.kind, url: source.url, searchId: source.searchId, maxJobs: source.maxJobs, board: source.board, crawl, device });
      } catch (e) {
        if (e.status === 409) { summary = e.message; break; }
        throw e;
      }
      crawl = start.crawl;
      if (start.maxNew <= 0) {
        await api('/crawl/run/finish', { runId: start.runId, status: 'ok' });
        summary = 'This crawl found as many new jobs as it may. Start applying to them.';
        break;
      }
      let outcome = 'ok', error = null;
      try {
        const r = source.kind === 'board' ? await runBoard(source, start) : await runSearch(source, start, ctx);
        total += r.added;
      } catch (e) {
        outcome = e instanceof Stop ? 'stopped' : 'failed';
        error = e.message;
        await api('/crawl/run/finish', { runId: start.runId, status: outcome, error }).catch(() => {});
        if (e instanceof Stop) { summary = e.message; break; }
        continue;
      }
      await api('/crawl/run/finish', { runId: start.runId, status: stopAsked ? 'stopped' : outcome, error });
    }
    if (!stopAsked && crawl) await finishWork(ctx);
    await status(summary || `${stopAsked ? 'Stopped' : 'Done'}: ${total} new job${total === 1 ? '' : 's'}. They are on your dashboard.`, false);
  } catch (e) {
    await status(e instanceof Stop ? e.message : `The search stopped: ${e.message}`, false);
  } finally {
    for (const id of ctx.windows) await chrome.windows.remove(id).catch(() => {});
  }
}

// Takes what the website asked, one at a time.
export async function checkRequests() {
  if (running) return;
  const c = await C.load();
  const { signedIn } = await chrome.storage.local.get('signedIn');
  if (!c || !signedIn) return; // only a copy linked to the website, after its one-time sign-in
  running = true;
  stopAsked = false;
  try {
    const requests = await api('/crawl/requests');
    for (const request of requests) {
      try {
        await api('/crawl/requests/taken', { id: request.id, device: await C.device() });
      } catch (e) {
        continue; // another Chrome took it
      }
      await runRequest(request);
      if (stopAsked) break;
    }
  } catch (e) {
    /* the website isn't reachable now: tried again at the next alarm */
  } finally {
    running = false;
  }
}

export function startCrawlLoop() {
  chrome.alarms.create(ALARM, { periodInMinutes: 1 });
  chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === ALARM) checkRequests(); });
  checkRequests();
}

// From the panel: look now, or stop what's running (it stops after the page it's on).
export const crawlHandlers = {
  crawlNow: async () => { checkRequests(); return { ok: true }; },
  crawlStop: async () => { stopAsked = true; return { ok: true, running }; },
};
