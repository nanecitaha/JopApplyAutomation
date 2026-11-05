// Pure helpers for the capture popup; also imported by the Node side so URLs are normalized one way only.
const TRACKING_PARAMS = /^(utm_|gh_src$|lever-source|source$|ref$)/i;

export function canonicalUrl(url) {
  const u = new URL(url);
  u.hash = '';
  for (const key of [...u.searchParams.keys()]) if (TRACKING_PARAMS.test(key)) u.searchParams.delete(key);
  return `${u.origin}${u.pathname.replace(/\/$/, '')}${u.search}`;
}

// Drops punctuation that follows a URL in prose, but keeps a ")" that closes a "(" inside the URL.
function trimTrailing(url) {
  let end = url.length;
  while (end > 0) {
    const head = url.slice(0, end);
    const unbalanced = head.endsWith(')') && (head.match(/\)/g) ?? []).length > (head.match(/\(/g) ?? []).length;
    if (!unbalanced && !'],.;'.includes(head[end - 1])) break;
    end--;
  }
  return url.slice(0, end);
}

// Finds URLs inside page source, including JSON-escaped ones ("https:\/\/..." or "https://...").
export function urlsInText(text) {
  const found = new Set();
  for (const raw of text.match(/https?:(?:\\u002F|\\\/|\/){2}[^\s"'<>]+/gi) ?? []) {
    found.add(
      trimTrailing(
        raw
          .replace(/\\u002F/gi, '/')
          .replace(/\\u0026/gi, '&')
          .replace(/\\\//g, '/')
          .replace(/&amp;/g, '&')
          .split('\\')[0],
      ),
    );
  }
  return [...found];
}

// Only the employer URL, the page host it came from and a timestamp are kept; no text from the listing site.
export function mergeCaptured(existing, urls, { source, now = new Date() }) {
  const seen = new Set(existing.map((entry) => entry.url));
  const added = [];
  for (const href of urls) {
    const url = canonicalUrl(href);
    if (seen.has(url)) continue;
    seen.add(url);
    added.push({ url, source, capturedAt: now.toISOString() });
  }
  return { captured: [...existing, ...added], added };
}

// Hosts that outside links on the page point to: shown when no ATS link is found, to see where Apply really goes.
export function externalHosts(hrefs, pageUrl, limit = 6) {
  const pageHost = new URL(pageUrl).hostname;
  const counts = new Map();
  for (const href of hrefs) {
    let host;
    try {
      host = new URL(href).hostname;
    } catch {
      continue;
    }
    if (host && host !== pageHost && /^https?:/.test(href)) counts.set(host, (counts.get(host) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([host, count]) => `${host} (${count})`);
}
