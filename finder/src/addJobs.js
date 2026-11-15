import { recordCrawled, saveDescribeError, saveDescription } from './db.js';
import { fetchPosting } from './fetchPosting.js';
import { HttpError } from './http.js';
import { classifyUrl } from './shared/ats.js';
import { canonicalUrl } from './shared/capture.js';
import { uidOf } from './shared/scoped.js';

// Sites the fillers can apply on. A job on any other site is still added, with a note saying so.
const FILLABLE = new Set(['greenhouse', 'lever', 'ashby', 'workday']);
const MAX_LINKS = 50;

// Job links typed or pasted by a person: separated by commas, spaces or new lines. Duplicates are dropped.
export function parseLinks(input) {
  const seen = new Set();
  const links = [];
  for (const raw of String(input ?? '').split(/[\s,]+/)) {
    const link = raw.trim().replace(/^[<("']+|[>)"'.;]+$/g, '');
    if (!link || seen.has(link)) continue;
    seen.add(link);
    links.push(link);
  }
  return links;
}

// Adds jobs to this person's list by link, the way a crawler would (status New, in their queue), and reads each posting for its title, company,
// location and description. Returns one row per link: added | exists | closed | invalid, with a note. A closed posting
// (404/410) isn't added. A posting that can't be read is still added, under the link's own name, so it isn't lost.
export async function addJobs(db, input, { bigTech, fetchImpl = fetch, now = () => new Date() } = {}) {
  const links = parseLinks(input);
  if (!links.length) return { results: [], message: 'Paste one or more job links, separated by commas.' };
  if (links.length > MAX_LINKS) return { results: [], message: `That's ${links.length} links; add at most ${MAX_LINKS} at a time.` };
  // Already in this person's list. A posting someone else found is added to theirs like a new one.
  const known = db.prepare('SELECT u.status FROM user_jobs u JOIN jobs j ON j.url = u.url WHERE u.user_id = ? AND (j.url = ? OR j.apply_url = ?)');
  const results = [];
  for (const link of links) {
    let url;
    try {
      const parsed = new URL(link);
      if (!/^https?:$/.test(parsed.protocol)) throw new Error();
      url = canonicalUrl(link);
    } catch {
      results.push({ link, status: 'invalid', note: 'Not a web link.' });
      continue;
    }
    const existing = known.get(uidOf(db), url, link);
    if (existing) {
      results.push({ link, url, status: 'exists', note: `Already in the list (${existing.status}).` });
      continue;
    }
    const ats = classifyUrl(url)?.ats ?? 'other';
    let posting = null;
    let readError = null;
    try {
      posting = await fetchPosting(url, fetchImpl);
    } catch (e) {
      if (e instanceof HttpError && (e.status === 404 || e.status === 410)) {
        results.push({ link, url, status: 'closed', note: 'The posting is gone (closed), so it was not added.' });
        continue;
      }
      readError = e.message;
    }
    recordCrawled(db, [{ url, company: posting?.company ?? null, title: posting?.title || titleFromLink(url), location: posting?.location ?? null,
      postedAt: posting?.postedAt ?? null, source: 'manual', searchUrl: null }], { bigTech, now: now() });
    if (posting) saveDescription(db, url, posting, now());
    else saveDescribeError(db, url, readError, now());
    const row = db.prepare('SELECT j.title, j.company, u.manual_only FROM jobs j JOIN user_jobs u ON u.url = j.url WHERE u.user_id = ? AND j.url = ?').get(uidOf(db), url);
    const notes = [];
    if (!posting) notes.push(`Couldn't read the posting (${String(readError).slice(0, 120)}); added under its link.`);
    if (!FILLABLE.has(ats)) notes.push("The filler can't apply on this site; apply by hand.");
    if (row.manual_only) notes.push('This is a special-care company, so it stays out of the queue.');
    results.push({ link, url, status: 'added', title: row.title, company: row.company, ats, note: notes.join(' ') });
  }
  const added = results.filter((r) => r.status === 'added').length;
  return { results, message: `Added ${added} of ${links.length} link${links.length === 1 ? '' : 's'}.` };
}

// "https://x.wd5.myworkdayjobs.com/site/job/Remote/Senior-Engineer_R123" -> "Senior Engineer"
function titleFromLink(url) {
  const last = new URL(url).pathname.split('/').filter(Boolean).pop() ?? '';
  const words = decodeURIComponent(last).replace(/_[A-Za-z]*-?\d[\w-]*$/, '').replace(/[-_]+/g, ' ').trim();
  return /[a-z]{3}/i.test(words) ? words : '(untitled)';
}

export function formatAdd({ results, message }) {
  return [message, ...results.map((r) => `  ${r.status.padEnd(7)} ${r.title ? `${r.company ?? '?'} - ${r.title}  ` : ''}${r.link}${r.note ? `\n          ${r.note}` : ''}`)].join('\n');
}
