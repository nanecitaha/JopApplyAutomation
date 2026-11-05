import { HEADERS, HttpError } from './http.js';

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…', bull: '•',
};

const MIN_POSTING_CHARS = 300;

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    if (entity[0] === '#') {
      const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

export function htmlToText(html) {
  let h = html;
  // Some JSON-LD descriptions arrive entity-escaped (&lt;p&gt;), so unescape before stripping tags.
  if (!/<[a-z/!]/i.test(h) && /&lt;/i.test(h)) h = decodeEntities(h);
  h = h
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<li\b[^>]*>/gi, '\n* ')
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/tr|\/ul|\/ol|\/section)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(h)
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function jobPostingFromJsonLd(html) {
  for (const [, raw] of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      continue;
    }
    const nodes = Array.isArray(data) ? data : [data, ...(data?.['@graph'] ?? [])];
    const job = nodes.find((n) => n && [].concat(n['@type'] ?? []).includes('JobPosting'));
    if (job) return job;
  }
  return null;
}

function locationOf(job) {
  const names = [].concat(job.jobLocation ?? []).map((place) => {
    const a = place?.address ?? {};
    const country = typeof a.addressCountry === 'object' ? a.addressCountry?.name : a.addressCountry;
    return [a.addressLocality, a.addressRegion, country].filter(Boolean).join(', ');
  });
  return names.filter(Boolean).join(' | ') || null;
}

function metaContent(html, property) {
  const tag = html.match(new RegExp(`<meta[^>]*(?:property|name)=["']${property}["'][^>]*>`, 'i'))?.[0];
  const content = tag?.match(/content=["']([^"']*)["']/i)?.[1];
  return content ? decodeEntities(content).trim() : null;
}

export function parsePosting(html, url = null) {
  const job = jobPostingFromJsonLd(html);
  if (job?.description) {
    const org = job.hiringOrganization;
    return {
      url,
      source: 'json-ld',
      title: job.title || job.name ? decodeEntities(String(job.title ?? job.name)).trim() : null,
      company: (typeof org === 'string' ? org : org?.name) ?? null,
      location: locationOf(job),
      text: htmlToText(String(job.description)),
    };
  }
  const pageTitle = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const title = metaContent(html, 'og:title') ?? pageTitle;
  // Greenhouse job-boards pages have no JSON-LD; the company is in the embedded page data and the <title> ("... at GitLab").
  const company =
    metaContent(html, 'og:site_name') ??
    html.match(/"company_name":"([^"]+)"/)?.[1] ??
    (pageTitle && decodeEntities(pageTitle).match(/ at ([^|\-–]+?)\s*$/)?.[1]) ??
    null;
  return {
    url,
    source: 'html',
    title: title ? decodeEntities(title).trim() : null,
    company: company ? decodeEntities(company).trim() : null,
    location: null,
    text: htmlToText(html.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? html),
  };
}

// ATS names (as in shared/ats.js) whose single posting is fetched through an API rather than by reading the page.
export const API_ADAPTERS = ['greenhouse'];

const GREENHOUSE_URL = /^https?:\/\/(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io\/([^/?#]+)\/jobs\/(\d+)/;

// The Greenhouse page also contains the application form and EEO boilerplate; its public API returns just the posting.
async function fetchGreenhouse(token, id, url, fetchImpl) {
  const res = await fetchImpl(`https://boards-api.greenhouse.io/v1/boards/${token}/jobs/${id}`, { headers: HEADERS });
  if (!res.ok) throw new HttpError(`Fetching ${url} failed: Greenhouse API HTTP ${res.status}`, res.status);
  const job = await res.json();
  return {
    url,
    source: 'greenhouse-api',
    title: job.title ?? null,
    company: job.company_name ?? null,
    location: job.location?.name ?? null,
    postedAt: job.first_published ?? null,
    updatedAt: job.updated_at ?? null,
    text: htmlToText(job.content ?? ''),
  };
}

// The extraction prompt needs the posting word for word (its rule 7), so a thin page is an error, not a guess.
export async function fetchPosting(url, fetchImpl = fetch) {
  const greenhouse = url.match(GREENHOUSE_URL);
  let posting;
  if (greenhouse) {
    posting = await fetchGreenhouse(greenhouse[1], greenhouse[2], url, fetchImpl);
  } else {
    const res = await fetchImpl(url, { headers: { ...HEADERS, accept: 'text/html' }, redirect: 'follow' });
    if (!res.ok) throw new HttpError(`Fetching ${url} failed: HTTP ${res.status}`, res.status);
    posting = parsePosting(await res.text(), url);
  }
  if (posting.text.length < MIN_POSTING_CHARS) {
    throw new Error(
      `Could not read the full posting from ${url} (got ${posting.text.length} characters; the page is probably rendered by JavaScript). ` +
        'Paste the posting text into a file and run again with --file.',
    );
  }
  return posting;
}
