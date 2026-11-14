import { parsePosted } from './greenhouseMy.js';
import { workplaceFrom } from '../workplace.js';

const linkedinHost = (host) => host === 'linkedin.com' || host.endsWith('.linkedin.com');

export function collectLinkedInJobs() {
  const jobs = new Map();
  for (const link of document.querySelectorAll('a[href*="/jobs/view/"]')) {
    const url = new URL(link.href, document.baseURI);
    if (url.hostname !== 'linkedin.com' && !url.hostname.endsWith('.linkedin.com')) continue;
    const id = /^\/jobs\/view\/(?:[^/]+-)?(\d+)\/?$/.exec(url.pathname)?.[1];
    if (!id || jobs.has(id)) continue;
    const card = link.closest('[data-job-id], [data-occludable-job-id], .job-search-card, li');
    const read = (selector) => card?.querySelector(selector)?.textContent.trim() || null;
    const title = link.querySelector('[aria-hidden="true"]')?.textContent.trim()
      || link.innerText.trim().split('\n')[0] || link.getAttribute('aria-label');
    if (!title) continue;
    const location = read('.job-card-container__metadata-item, .job-search-card__location');
    jobs.set(id, { url: 'https://www.linkedin.com/jobs/view/' + id + '/', title,
      company: read('.job-card-container__primary-description, .artdeco-entity-lockup__subtitle, .base-search-card__subtitle'),
      location, workMode: location?.match(/\b(remote|hybrid|on-site)\b/i)?.[0],
      posted: read('time'), postedDate: card?.querySelector('time')?.getAttribute('datetime') });
  }
  return [...jobs.values()];
}

export const linkedin = {
  name: 'LinkedIn Jobs',
  source: 'linkedin',
  match: (url) => url.protocol === 'https:' && linkedinHost(url.hostname) && /^\/jobs\/search\/?$/.test(url.pathname),
  needsLogin: (url) => {
    const parsed = new URL(url);
    return linkedinHost(parsed.hostname) && /^\/(login|uas|authwall|checkpoint)(\/|$)/.test(parsed.pathname);
  },
  signedIn: (url) => linkedinHost(new URL(url).hostname) && /^\/(feed|jobs)(\/|$)/.test(new URL(url).pathname),
  async nextPage(page) {
    const next = page.locator('.jobs-search-results-list__pagination, .jobs-search-pagination, .artdeco-pagination')
      .getByRole('button', { name: /^(next|next page)$/i }).first();
    if (!await next.isVisible() || !await next.isEnabled()) return false;
    await next.click({ timeout: 5000 });
    return true;
  },
  collect: collectLinkedInJobs,
  normalize: (job, now) => ({ ...job, workplace: workplaceFrom(job.workMode),
    postedAt: Number.isFinite(Date.parse(job.postedDate)) ? new Date(job.postedDate).toISOString() : parsePosted(job.posted, now) }),
};
