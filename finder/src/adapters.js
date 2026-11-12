import { htmlToText } from './fetchPosting.js';
import { fetchJson } from './http.js';
import { boardId } from './boards.js';
import { workplaceFrom, workplaceFromLocation } from './workplace.js';

// Lever and Ashby show the posting at the job's URL and the application form one page further (/apply, /application).
export function formUrl(ats, url) {
  const suffix = { lever: '/apply', ashby: '/application' }[ats];
  if (!suffix || !url) return url;
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/\/+$/, '');
    if (path.split('/').filter(Boolean).length !== 2) return url; // <company>/<posting id>; anything else is left as it is
    u.pathname = path + suffix;
    return u.toString();
  } catch {
    return url;
  }
}

// Each adapter returns jobs in one shape:
//   { url, applyUrl, externalId, slug, board, ats, company, title, location, country, workplace, postedAt, updatedAt, text }
// `company` is null where the API does not give one (Lever, Ashby); the board slug stands in for it elsewhere.

async function greenhouse(board, fetchImpl) {
  const data = await fetchJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board.slug)}/jobs?content=true`, fetchImpl);
  return data.jobs.map((job) => {
    const url = `https://job-boards.greenhouse.io/${board.slug}/jobs/${job.id}`;
    return {
      url,
      applyUrl: url,
      externalId: String(job.id),
      company: job.company_name ?? null,
      title: job.title,
      location: job.location?.name ?? null,
      country: null,
      workplace: workplaceFromLocation(job.location?.name),
      postedAt: job.first_published ?? null,
      updatedAt: job.updated_at ?? null,
      text: htmlToText(job.content ?? ''),
    };
  });
}

async function lever(board, fetchImpl) {
  const host = board.region === 'eu' ? 'api.eu.lever.co' : 'api.lever.co';
  const data = await fetchJson(`https://${host}/v0/postings/${encodeURIComponent(board.slug)}?mode=json`, fetchImpl);
  return data.map((job) => ({
    url: job.hostedUrl,
    applyUrl: job.applyUrl ?? formUrl('lever', job.hostedUrl),
    externalId: job.id,
    company: null,
    title: job.text,
    location: job.categories?.location ?? null,
    country: job.country ?? null,
    workplace: workplaceFrom(job.workplaceType),
    postedAt: job.createdAt ? new Date(job.createdAt).toISOString() : null,
    updatedAt: null,
    text: [job.descriptionPlain, ...(job.lists ?? []).map((l) => `${l.text}\n${htmlToText(l.content ?? '')}`), job.additionalPlain].filter(Boolean).join('\n\n'),
  }));
}

async function ashby(board, fetchImpl) {
  const data = await fetchJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(board.slug)}`, fetchImpl);
  return data.jobs
    .filter((job) => job.isListed !== false)
    .map((job) => ({
      url: job.jobUrl,
      applyUrl: job.applyUrl ?? formUrl('ashby', job.jobUrl),
      externalId: job.id,
      company: null,
      title: job.title,
      location: [job.location, ...(job.secondaryLocations ?? []).map((s) => (typeof s === 'string' ? s : s?.location))].filter(Boolean).join('; ') || null,
      country: job.address?.postalAddress?.addressCountry ?? null,
      workplace: job.isRemote ? 'remote' : workplaceFrom(job.workplaceType),
      postedAt: job.publishedAt ?? null,
      updatedAt: null,
      text: job.descriptionPlain ?? '',
    }));
}

const ADAPTERS = { greenhouse, lever, ashby };

export async function listJobs(board, fetchImpl = fetch) {
  const adapter = ADAPTERS[board.ats];
  if (!adapter) throw new Error(`No adapter for ${board.ats}`);
  const jobs = await adapter(board, fetchImpl);
  return jobs.map((job) => ({ ...job, ats: board.ats, slug: board.slug, board: boardId(board) }));
}
