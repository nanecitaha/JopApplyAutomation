const DEFAULTS = {
  maxJobs: 200,
  maxScrolls: 60,
  idleRounds: 3, // consecutive rounds with nothing new = the list has ended
  maxMs: 10 * 60 * 1000,
  minDelayMs: 1500,
  maxDelayMs: 3000,
};

// Keeps scrolling until the list stops growing or a limit is hit.
//   collect() -> [{ url, title, ... }]   everything currently on the page
//   scroll()                             asks the page for more
export async function scrollUntilEnd({ collect, scroll, nextPage, sleep, options = {}, now = Date.now, random = Math.random }) {
  const opts = { ...DEFAULTS, ...options };
  const found = new Map();
  const started = now();
  let idle = 0;
  let scrolls = 0;
  let reason;

  for (;;) {
    const before = found.size;
    for (const item of await collect()) {
      // A card can have several links; keep the one that carries the title.
      if (!found.has(item.url) || (!found.get(item.url).title && item.title)) found.set(item.url, item);
    }
    idle = found.size === before ? idle + 1 : 0;
    if (found.size >= opts.maxJobs) reason = 'max-jobs';
    else if (!nextPage && idle >= opts.idleRounds) reason = 'end';
    else if (scrolls >= opts.maxScrolls) reason = 'max-scrolls';
    else if (now() - started > opts.maxMs) reason = 'time';
    if (reason) break;
    if (idle >= opts.idleRounds) {
      if (!nextPage || !await nextPage()) { reason = 'end'; break; }
      idle = 0;
    } else {
      const movement = await scroll();
      if (movement?.advanced) idle = 0;
    }
    scrolls++;
    await sleep(opts.minDelayMs + random() * (opts.maxDelayMs - opts.minDelayMs));
  }
  return { jobs: [...found.values()].slice(0, opts.maxJobs), reason, scrolls };
}

const REASONS = {
  end: 'reached the end of the list',
  'max-jobs': 'stopped at the job limit',
  'max-scrolls': 'stopped at the scroll limit',
  time: 'stopped at the time limit',
};

export const describeReason = (reason) => REASONS[reason] ?? reason;
