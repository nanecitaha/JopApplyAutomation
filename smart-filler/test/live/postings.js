// The only Workday postings the live tests may open: the owner's approved list in postings.json.
import { readFileSync } from 'node:fs';

export function loadPostings(file) {
  const list = JSON.parse(readFileSync(file, 'utf8'));
  return Array.isArray(list) ? list : list.postings;
}

const isWorkdayHost = (host) => host === 'myworkdayjobs.com' || host.endsWith('.myworkdayjobs.com');

// Throws NotListed unless the URL is exactly one of the approved postings, on a myworkdayjobs.com host.
export function assertAllowed(url, postings) {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { /* not a URL: refused below */ }
  const listed = postings.some((p) => p.url === url);
  if (!listed || !isWorkdayHost(host)) {
    const e = new Error(`Not an approved posting, so the live test refuses to open it: ${url}`);
    e.name = 'NotListed';
    throw e;
  }
}
