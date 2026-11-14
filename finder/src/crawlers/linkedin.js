import { parsePosted } from './greenhouseMy.js';
import { workplaceFrom } from '../workplace.js';

const linkedinHost = (host) => host === 'linkedin.com' || host.endsWith('.linkedin.com');

// Two layouts. The newer one (/jobs/search-results/, Nov 2026) draws each result as a button carrying the job id in
// componentkey="job-card-component-ref-<id>", with no links: title, company and location are its first three <p>. The
// older one links each card to /jobs/view/<id>/.
export function collectLinkedInJobs() {
  const jobs = new Map();
  const text = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const AGE = /\b(?:reposted\s+)?\d+\s+(?:minute|hour|day|week|month)s?\s+ago\b|\bjust now\b/i;
  for (const card of document.querySelectorAll('[componentkey^="job-card-component-ref-"]')) {
    if (card.parentElement?.closest('[componentkey^="job-card-component-ref-"]')) continue; // the inner copy of the same card
    const id = /(\d+)$/.exec(card.getAttribute('componentkey') ?? '')?.[1];
    if (!id || jobs.has(id)) continue;
    const lines = [...card.querySelectorAll("p")].filter((p) => text(p));
    const first = lines[0];
    const title = text(first?.querySelector('span[aria-hidden="true"]')) || text(first).replace(/\s*\(verified job\)\s*$/i, '');
    if (!title) continue;
    const location = text(lines[2]) || null;
    jobs.set(id, { url: 'https://www.linkedin.com/jobs/view/' + id + '/', title, company: text(lines[1]) || null, location,
      workMode: location?.match(/\b(remote|hybrid|on-site)\b/i)?.[0], posted: card.innerText.match(AGE)?.[0] ?? null, postedDate: null });
  }
  for (const link of document.querySelectorAll('a[href*="/jobs/view/"]')) {
    const url = new URL(link.href, document.baseURI);
    if (url.hostname !== 'linkedin.com' && !url.hostname.endsWith('.linkedin.com')) continue;
    const id = /^\/jobs\/view\/(?:[^/]+-)?(\d+)\/?$/.exec(url.pathname)?.[1];
    if (!id || jobs.has(id)) continue;
    const card = link.closest('[data-job-id], [data-occludable-job-id], .job-search-card, li');
    if (!card) continue; // the job open in the detail pane, not a result card
    const read = (selector) => card.querySelector(selector)?.textContent.trim() || null;
    const title = link.querySelector('[aria-hidden="true"]')?.textContent.trim()
      || link.innerText.trim().split('\n')[0] || link.getAttribute('aria-label');
    if (!title) continue;
    const location = read('.job-card-container__metadata-item, .job-search-card__location');
    jobs.set(id, { url: 'https://www.linkedin.com/jobs/view/' + id + '/', title,
      company: read('.job-card-container__primary-description, .artdeco-entity-lockup__subtitle, .base-search-card__subtitle'),
      location, workMode: location?.match(/\b(remote|hybrid|on-site)\b/i)?.[0],
      posted: read('time'), postedDate: card.querySelector('time')?.getAttribute('datetime') });
  }
  return [...jobs.values()];
}

// Scrolls the results list itself (LinkedIn's page doesn't scroll; its list does), a screen at a time, so cards drawn
// on demand are collected before they go. Returns { advanced } so the crawl knows the list moved.
export function scrollLinkedInJobs() {
  const step = (pane) => {
    const before = pane.scrollTop;
    pane.scrollTo({ top: before + Math.max(1, Math.floor(pane.clientHeight * 0.75)), behavior: 'instant' });
    return { advanced: pane.scrollTop > before };
  };
  const list = document.querySelector('[componentkey="SearchResultsMainContent"]');
  if (list && list.scrollHeight > list.clientHeight) return step(list);
  const card = document.querySelector('[componentkey^="job-card-component-ref-"], [data-job-id], [data-occludable-job-id], .job-search-card');
  for (let pane = card?.parentElement ?? document.scrollingElement; pane; pane = pane.parentElement) {
    const isScrollable = pane === document.scrollingElement || /(auto|scroll)/.test(getComputedStyle(pane).overflowY);
    if (isScrollable && pane.scrollHeight > pane.clientHeight) return step(pane);
  }
  return { advanced: false };
}

// On a LinkedIn job page, the company's own application address: the link labelled "Apply on company website" (text
// "Apply"), which LinkedIn wraps as /safety/go/?url=<address>. Job descriptions carry safety/go links too, so only that
// label counts. Easy Apply jobs have no such link: { applyUrl: null }.
export function readApplyLink() {
  for (const a of document.querySelectorAll('a[href]')) {
    const label = (a.getAttribute('aria-label') || a.innerText || '').trim();
    if (!/^apply( on company website)?$/i.test(label)) continue;
    let target;
    try {
      const href = new URL(a.href);
      target = new URL(/(^|\.)linkedin\.com$/.test(href.hostname) ? href.searchParams.get('url') ?? '' : href.href);
    } catch {
      continue;
    }
    if (/^https?:$/.test(target.protocol) && !/(^|\.)linkedin\.com$/.test(target.hostname)) return { applyUrl: target.href };
  }
  return { applyUrl: null };
}

export const linkedin = {
  name: 'LinkedIn Jobs',
  source: 'linkedin',
  match: (url) => url.protocol === 'https:' && linkedinHost(url.hostname) && /^\/jobs\/search(?:-results)?\/?$/.test(url.pathname),
  needsLogin: (url) => {
    const parsed = new URL(url);
    return linkedinHost(parsed.hostname) && /^\/(login|uas|authwall|checkpoint)(\/|$)/.test(parsed.pathname);
  },
  signedIn: (url) => linkedinHost(new URL(url).hostname) && /^\/(feed|jobs)(\/|$)/.test(new URL(url).pathname),
  scroll: scrollLinkedInJobs,
  // Opens the job's own page and reads where its Apply button goes (null for Easy Apply).
  async applyLink(page, jobUrl) {
    await page.goto(jobUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
    await page.locator('a[aria-label="Apply on company website"]').first().waitFor({ timeout: 5000 }).catch(() => {});
    return (await page.evaluate(readApplyLink)).applyUrl;
  },
  async nextPage(page) {
    // Newer layout: numbered page buttons ("Page 1", "Page 2"...), the current one marked aria-current="true".
    const current = await page.locator('button[aria-label^="Page "][aria-current="true"]').first().getAttribute('aria-label', { timeout: 1000 }).catch(() => null);
    const number = Number(/^Page (\d+)$/.exec(current ?? '')?.[1]);
    if (number) {
      const following = page.locator(`button[aria-label="Page ${number + 1}"]`).first();
      if (!await following.isVisible().catch(() => false)) return false;
      await following.click({ timeout: 5000 });
      await page.waitForTimeout(1500); // the list redraws with the next page's cards
      return true;
    }
    const next = page.locator('.jobs-search-results-list__pagination, .jobs-search-pagination, .artdeco-pagination')
      .getByRole('button', { name: /^(next|next page)$/i }).first();
    if (!await next.isVisible() || !await next.isEnabled() || await next.getAttribute('aria-disabled') === 'true') return false;
    await next.click({ timeout: 5000 });
    return true;
  },
  collect: collectLinkedInJobs,
  normalize: (job, now) => ({ ...job, workplace: workplaceFrom(job.workMode),
    postedAt: Number.isFinite(Date.parse(job.postedDate)) ? new Date(job.postedDate).toISOString() : parsePosted(job.posted, now) }),
};
