import { workplaceFrom } from '../workplace.js';

// Runs inside the page. Each result card on my.greenhouse.io is one link, /jobs/<company token>/<job id>, whose text reads:
//   <title> / <company> / <In person | Hybrid | Remote> / <location> / Posted · <age>
// Companies without a logo get a one-letter placeholder as a leading line; it is not part of the title, so it is dropped.
// (structure taken from a real page; see data/inspect.json). The raw card text is kept so parsing can be checked.
export function collectJobLinks() {
  const jobs = [];
  for (const a of document.querySelectorAll('a[href]')) {
    let u;
    try {
      u = new URL(a.href);
    } catch {
      continue;
    }
    const match = u.hostname === 'my.greenhouse.io' && /^\/jobs\/([^/]+)\/(\d+)\/?$/.exec(u.pathname);
    if (!match) continue;
    const lines = (a.innerText || '').split('\n').map((s) => s.trim()).filter(Boolean);
    const modeAt = lines.findIndex((line) => /^(in person|hybrid|remote|on-?site)$/i.test(line));
    const head = modeAt >= 0 ? lines.slice(0, modeAt) : lines.slice(0, 2);
    if (head.length > 2 && head[0].length === 1) head.shift();
    const posted = /posted\s*·?\s*(.+?)\s*$/i.exec(lines.join(' '))?.[1] ?? null;
    const place = modeAt >= 0 ? lines[modeAt + 1] : null;
    jobs.push({
      url: `https://my.greenhouse.io/jobs/${match[1]}/${match[2]}`,
      title: head[0] ?? '',
      company: head[1] ?? null,
      workMode: modeAt >= 0 ? lines[modeAt] : null,
      location: place && !/^posted/i.test(place) ? place : null,
      posted,
      raw: lines.join(' | '),
    });
  }
  return jobs;
}

const UNIT_MS = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000, month: 2_592_000_000 };

// "1 day ago", "12 hours ago", "Last week", "Yesterday" -> an approximate ISO timestamp (null when unrecognized).
export function parsePosted(text, now = new Date()) {
  if (!text) return null;
  const t = text.toLowerCase();
  const ago = /(\d+)\s*(minute|hour|day|week|month)s?\s+ago/.exec(t);
  if (ago) return new Date(now - Number(ago[1]) * UNIT_MS[ago[2]]).toISOString();
  if (/\b(just now|today)\b/.test(t)) return now.toISOString();
  if (/\byesterday\b/.test(t)) return new Date(now - UNIT_MS.day).toISOString();
  if (/\blast week\b/.test(t)) return new Date(now - UNIT_MS.week).toISOString();
  if (/\blast month\b/.test(t)) return new Date(now - UNIT_MS.month).toISOString();
  return null;
}

// The portal link and the public board link name the same job, so store the board URL: it deduplicates against
// API discovery and lets the description be fetched from the board API later.
export function normalize(job, now = new Date()) {
  const match = /^https:\/\/my\.greenhouse\.io\/jobs\/([^/]+)\/(\d+)$/.exec(job.url);
  return {
    ...job,
    url: match ? `https://job-boards.greenhouse.io/${match[1]}/jobs/${match[2]}` : job.url,
    workplace: workplaceFrom(job.workMode),
    postedAt: parsePosted(job.posted, now),
  };
}

export const greenhouseMy = {
  name: 'Greenhouse candidate portal',
  source: 'my.greenhouse.io',
  match: (url) => url.hostname === 'my.greenhouse.io' && url.pathname.startsWith('/jobs'),
  needsLogin: (finalUrl) => new URL(finalUrl).pathname.startsWith('/users/sign_in'),
  // After signing in, Greenhouse leaves its sign-in pages (/users/...) for the portal.
  signedIn: (pageUrl) => {
    const u = new URL(pageUrl);
    return u.hostname === 'my.greenhouse.io' && !u.pathname.startsWith('/users');
  },
  collect: collectJobLinks,
  normalize,
};
