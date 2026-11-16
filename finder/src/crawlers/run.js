import { scrollStep } from '../shared/page.js';
import { scrollUntilEnd } from './scroll.js';

export class LoginRequiredError extends Error {
  constructor(crawler, landedOn) {
    super(`${crawler} needs you to sign in (it sent the browser to ${landedOn}).`);
    this.landedOn = landedOn;
  }
}

// A site's "are you human" check (HiringCafe's Cloudflare): the crawl stops at once and never tries to get past it.
export class CheckError extends Error {}

async function checked(page, crawler) {
  if (!crawler.check) return;
  const r = await page.evaluate(crawler.check).catch(() => null);
  if (r?.blocked) throw new CheckError(`${crawler.name} showed ${r.reason}, so this search stopped. Open the site in Chrome yourself, wait a while, then search again.`);
}

async function open(context, url, crawler) {
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  if (crawler.needsLogin?.(page.url())) {
    await page.close();
    throw new LoginRequiredError(crawler.name, page.url());
  }
  try { await checked(page, crawler); } catch (e) { await page.close(); throw e; }
  return page;
}

// Loads the search URL, scrolls it to the end (or a limit) and returns the jobs in the shared shape.
// beforeClose(page, jobs): more work on the still-open search page (HiringCafe: the new jobs' descriptions), whose
// result is returned as `after`.
export async function runCrawl({ url, crawler, context, options, beforeClose = null, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const page = await open(context, url, crawler);
  try {
    const { jobs, reason, scrolls } = await scrollUntilEnd({
      collect: () => page.evaluate(crawler.collect),
      scroll: () => page.evaluate(crawler.scroll ?? scrollStep),
      nextPage: crawler.nextPage && (async () => {
        const advanced = await crawler.nextPage(page);
        if (crawler.needsLogin?.(page.url())) throw new LoginRequiredError(crawler.name, page.url());
        await checked(page, crawler);
        return advanced;
      }),
      sleep,
      options,
    });
    const shaped = jobs.map((job) => ({ company: null, location: null, ...(crawler.normalize?.(job) ?? job), source: crawler.source, searchUrl: url }));
    return { reason, scrolls, jobs: shaped, after: beforeClose ? await beforeClose(page, shaped) : undefined };
  } finally {
    await page.close();
  }
}

// Markup facts about a result list, for writing a crawler's selectors. Runs inside the page.
export function inspectListing() {
  const tag = (el) => el.outerHTML.slice(0, el.outerHTML.indexOf('>') + 1).slice(0, 250);
  const prefixes = {};
  const anchors = [...document.querySelectorAll('a[href]')];
  for (const a of anchors) {
    try {
      const u = new URL(a.href);
      const key = `${u.hostname}/${u.pathname.split('/')[1] ?? ''}`;
      prefixes[key] = (prefixes[key] ?? 0) + 1;
    } catch {
      // Ignore unparsable hrefs.
    }
  }
  const jobLike = anchors
    .filter((a) => /\/jobs?\//i.test(a.href) && !/\/jobs\/search/i.test(a.href))
    .slice(0, 8)
    .map((a) => {
      const chain = [];
      for (let p = a.parentElement; p && chain.length < 4; p = p.parentElement) chain.push(`${p.tagName.toLowerCase()}.${String(p.className).slice(0, 50)}`);
      return { anchor: tag(a), text: (a.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 120), parents: chain.join(' < ') };
    });
  const scrollers = [...document.querySelectorAll('div, main, section, ul')]
    .filter((el) => el.scrollHeight > el.clientHeight + 100 && /(auto|scroll)/.test(getComputedStyle(el).overflowY))
    .slice(0, 4)
    .map((el) => ({ el: `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 50)}`, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
  const buttons = [...document.querySelectorAll('button, [role="button"]')].map((b) => (b.innerText || '').trim()).filter((t) => t && t.length < 40).slice(0, 15);
  return {
    url: location.href,
    title: document.title,
    anchorCount: anchors.length,
    linkPrefixes: Object.entries(prefixes).sort((a, b) => b[1] - a[1]).slice(0, 10),
    jobLike,
    scrollers,
    buttons,
    windowScrollHeight: document.documentElement.scrollHeight,
  };
}

export async function inspectSearch({ url, crawler, context }) {
  const page = await open(context, url, crawler);
  try {
    const before = await page.evaluate(inspectListing);
    await page.evaluate(scrollStep);
    await page.waitForTimeout(3000);
    const after = await page.evaluate(inspectListing);
    return { before, afterOneScroll: { anchorCount: after.anchorCount, windowScrollHeight: after.windowScrollHeight, scrollers: after.scrollers } };
  } finally {
    await page.close();
  }
}
