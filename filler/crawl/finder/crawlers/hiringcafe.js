import { workplaceFrom } from '../workplace.js';

// HiringCafe search pages (docs/hiringcafe-crawler.md), read the way the HiringCafe scraper reads them: each result card
// carries its job as the object React gives it, so nothing on the cards is clicked. The page functions below run inside
// the page, in the page's own JavaScript world (React's data on DOM nodes can't be seen from an isolated script), and
// each one stands alone: Smart Filler sends their source to the tab.

// Every card on the page: { url: the job's apply link, title, company, location, workMode, listing: its HiringCafe page }.
export function collectHiringCafeJobs() {
  const area = document.querySelector('[data-testid="jobs-content"], [data-testid="job-results"]');
  if (!area) return [];
  // The job object sits on the card's fiber or just above it; stay close so another card's job is never taken.
  const jobOf = (card) => {
    const key = Object.keys(card).find((k) => k.startsWith('__reactFiber'));
    let fiber = key && card[key];
    for (let depth = 0; fiber && depth < 4; depth++) {
      const job = fiber.memoizedProps && fiber.memoizedProps.job;
      if (job && typeof job === 'object') return job;
      fiber = fiber.return;
    }
    return null;
  };
  const text = (v) => (typeof v === 'string' ? v.trim() : '');
  const jobs = [];
  for (const card of area.querySelectorAll('[data-quick-job-card]')) {
    const job = jobOf(card);
    if (!job) continue;
    const details = job.v5_processed_job_data || {};
    const info = job.job_information || {};
    const apply = text(job.apply_url);
    if (!/^https:\/\//i.test(apply)) continue;
    const link = card.querySelector('a[href^="/job/"]');
    const place = text(details.formatted_workplace_location) || text(info.location) || text(details.workplace_location) || null;
    jobs.push({
      url: apply,
      title: text(info.title) || text(details.core_job_title),
      company: text(details.company_name) || null,
      location: place,
      workMode: text(details.workplace_type) || null,
      listing: link ? link.href : null,
      raw: `${text(details.company_name)} - ${text(info.title) || text(details.core_job_title)}`,
    });
  }
  return jobs;
}

// Nothing to scroll: a page shows all its cards, and the next ones come with the next page.
export function stayPut() {
  return { advanced: false };
}

// The next page of results: Talent Agent's "Page [ ] of N" form, else Classic's "Next page" link. Waits until the new
// cards are drawn. Returns whether it moved.
export async function nextHiringCafePage() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const cards = () => {
    const area = document.querySelector('[data-testid="jobs-content"], [data-testid="job-results"]');
    return area ? [...area.querySelectorAll('[data-quick-job-card]')] : [];
  };
  const signature = () => cards().slice(0, 3).map((c) => (c.innerText || '').slice(0, 120)).join('|');
  const form = document.querySelector('[data-testid="pagination-goto-form"]');
  const nav = document.querySelector('nav[aria-label="Pagination"]');
  const before = signature();
  let target;
  if (form) {
    const input = form.querySelector('input');
    const total = Number((/of\s+(\d+)/.exec(form.innerText || '') || [])[1]) || 1;
    const current = parseInt(input && input.value, 10) || 1;
    if (!input || current >= total) return false;
    target = current + 1;
    // React keeps the box's value itself, so it is set through the native setter.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(target));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    form.requestSubmit();
  } else {
    const next = nav && nav.querySelector('a[aria-label="Next page"]:not([aria-disabled="true"])');
    if (!next) return false;
    next.click(); // a link inside the page: the cards change without a reload
  }
  for (let waited = 0; waited < 15000; waited += 250) {
    await sleep(250);
    if (cards().length && signature() !== before) {
      window.scrollTo({ top: 0 });
      return true;
    }
  }
  return false;
}

// A job's HiringCafe page (/job/...), read from inside the search page (same site): its description, from the page's
// __NEXT_DATA__, as text. { text } or { error }.
export async function readHiringCafeDescription(listing) {
  try {
    const url = new URL(listing, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith('/job/')) return { error: 'Not a HiringCafe job page.' };
    const res = await fetch(url.href, { credentials: 'include' });
    if (!res.ok) return { error: `HiringCafe answered ${res.status}.` };
    const doc = new DOMParser().parseFromString(await res.text(), 'text/html'); // inert: nothing in it runs or loads
    const data = doc.getElementById('__NEXT_DATA__');
    const job = data && JSON.parse(data.textContent).props?.pageProps?.job;
    const html = job && job.job_information && job.job_information.description;
    if (!html) return { error: 'The job page has no description.' };
    // A blank line between paragraphs and headings, one line per bullet, like the page's own text.
    const body = new DOMParser().parseFromString(html, 'text/html').body;
    const PARAGRAPH = /^(P|H[1-6]|UL|OL|SECTION|ARTICLE|BLOCKQUOTE|TABLE)$/;
    const LINE = /^(DIV|LI|BR|TR)$/;
    let out = '';
    (function walk(node) {
      for (const child of node.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) out += child.textContent.replace(/\s+/g, ' ');
        else if (child.nodeType === Node.ELEMENT_NODE) {
          const gap = PARAGRAPH.test(child.tagName) ? '\n\n' : LINE.test(child.tagName) ? '\n' : '';
          out += gap;
          walk(child);
          out += gap;
        }
      }
    })(body);
    const text = out.split('\n').map((line) => line.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return text ? { text: text.slice(0, 200000) } : { error: 'The job page has no description.' };
  } catch (e) {
    return { error: String(e && e.message || e).slice(0, 200) };
  }
}

// HiringCafe's Cloudflare check, or another "are you human" page. The crawl stops at once; nothing tries to get past it.
export function hiringCafeCheck() {
  const text = (document.body && document.body.innerText || '').slice(0, 6000);
  if (document.querySelector('iframe[src*="challenges.cloudflare.com"], #challenge-form, #cf-challenge-running, [id^="cf-chl"]')) {
    return { blocked: true, reason: 'a security check (Cloudflare)' };
  }
  if (/verify (that )?you( a|')re (a )?human|just a moment\.{0,3}\s*$|checking your browser|are you a robot/im.test(text)) {
    return { blocked: true, reason: 'a security check' };
  }
  return { blocked: false };
}

const HOSTS = new Set(['hiring.cafe', 'www.hiring.cafe', 'hiringcafe.com', 'www.hiringcafe.com']);

// The page each listing link points at must be HiringCafe's own job page.
export const isListing = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && HOSTS.has(u.hostname) && u.pathname.startsWith('/job/');
  } catch { return false; }
};

export const hiringcafe = {
  name: 'HiringCafe',
  source: 'hiringcafe',
  // A search page: anything on the site but a single job's page.
  match: (url) => url.protocol === 'https:' && HOSTS.has(url.hostname) && !url.pathname.startsWith('/job/'),
  world: 'MAIN',
  collect: collectHiringCafeJobs,
  scroll: stayPut,
  nextPage: (page) => page.evaluate(nextHiringCafePage),
  nextPageInPage: nextHiringCafePage,
  check: hiringCafeCheck,
  describe: readHiringCafeDescription,
  normalize: (job) => ({ ...job, workplace: workplaceFrom(job.workMode), postedAt: null }),
};
