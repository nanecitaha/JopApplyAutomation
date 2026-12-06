---
id: 20261205-greenhouse-wide-window-12-jobs
title: Greenhouse saved searches stop at 12 jobs when the crawler's Chrome window is a normal desktop size
type: bugfix
status: ready
originator: bug-hunt
created: 2026-12-05
---

# Intent: Greenhouse saved searches stop at 12 jobs in a normal-size window

## Problem
The owner reported: "my dashboard's crawlers aren't crawling the saved queries". When asked what they see, they said: "Only ~12 jobs found".

The database confirms it. Every Greenhouse candidate-portal run from the dashboard on 2026-12-05 (`search_runs` ids 5, 6, 7, 8) found exactly 12 jobs and finished in about 10 seconds. The saved searches allow 500 and 999 jobs. The same search finds 210 to 234 jobs when the page is small.

**Cause (reproduced):** my.greenhouse.io shows 12 results at a time and loads the next 12 only when its results list is scrolled. At small window sizes the list sits in a container with `overflow-y: auto`, which the crawler's scroll step (`finder/src/shared/page.js` `scrollStep`) finds and scrolls. At normal desktop sizes (1280×720 and up), Greenhouse switches to a wider layout. There, the list's scrollable ancestor has `overflow-y: hidden`, so `scrollStep` finds nothing to scroll. No more results load. After 3 idle rounds, `scrollUntilEnd` stops with reason `end` and the crawl prints "reached the end of the list", which is wrong. The crawler's Chrome window opens at whatever size the profile last remembered, so the dashboard's normal headed crawls get the wide layout.

Measured on the real page (headless, signed-in crawler profile, size set before the page loads):

| Page size | Jobs found | Scrolls | Seconds |
|---|---|---|---|
| 800×600 | 224 | 28 | 68 |
| 1280×720 | 12 | 3 | 8.7 |
| 1710×980 | 12 | 3 | 9.5 |
| 1920×1080 | 12 | 3 | 9.6 |

Layout check of the list's scrollable ancestors:
```
800x600   {"doc":[600,600],"scrollableAncestors":[{"tag":"DIV","overflowY":"auto","scrollH":2932,"clientH":538}]}
1280x720  {"doc":[720,720],"scrollableAncestors":[{"tag":"DIV","overflowY":"hidden","scrollH":4115,"clientH":720}]}
```

### Steps to reproduce
1. Be signed in to my.greenhouse.io in the crawler profile (`data/chrome-profile`).
2. Run the script below from `finder/` with a saved Greenhouse search URL (for example, the "Full Stack Software Engineer" saved search) at 800×600, then at 1280×720.

```js
// repro.mjs: node repro.mjs "<my.greenhouse.io search URL>" <width> <height>
import { openChrome } from './src/crawlers/browser.js';
import { greenhouseMy } from './src/crawlers/greenhouseMy.js';
import { runCrawl } from './src/crawlers/run.js';
import { loadConfig } from './src/config.js';
const [url, w, h] = [process.argv[2], Number(process.argv[3]), Number(process.argv[4])];
const s = await openChrome({ profileDir: loadConfig().crawl.profileDir, headless: true });
const orig = s.context.newPage.bind(s.context);
s.context.newPage = async () => { const p = await orig(); await p.setViewportSize({ width: w, height: h }); return p; };
try {
  const t0 = Date.now();
  const r = await runCrawl({ url, crawler: greenhouseMy, context: s.context, options: { maxJobs: 999 } });
  console.log(JSON.stringify({ size: `${w}x${h}`, found: r.jobs.length, reason: r.reason, scrolls: r.scrolls, seconds: (Date.now() - t0) / 1000 }));
} finally { await s.close(); }
```

Output:
```
{"size":"800x600","found":224,"reason":"end","scrolls":28,"seconds":68.412}
{"size":"1280x720","found":12,"reason":"end","scrolls":3,"seconds":8.663}
```

**What happens:** at desktop sizes the crawl saves 12 jobs and says it reached the end of the list.
**What should happen:** the crawl keeps loading results until the list really ends or the saved search's job limit is reached, at any normal window size.

## Proposed outcome
A Greenhouse saved search run from the dashboard collects the whole result list, up to the saved search's limit, whatever size the crawler's Chrome window has. If the crawler cannot make the list load more, it doesn't claim it "reached the end of the list".

## Affected users and systems
The owner's dashboard crawls (`finder/` crawl command, run by the dashboard runner). Other people's Smart Filler crawls use a copy of the same scroll step (`filler/crawl/finder/shared/page.js`), so they are likely affected too (not reproduced).

## Constraints
- Fix the generic scroll step first (CLAUDE.md: generic engine before site-specific code). Add Greenhouse-only code only if that is impossible.
- Keep the gentle crawl pace (the existing delays between rounds).
- Don't use the owner's real account in automated tests. Use a local mock page that copies the wide layout (list container with `overflow-y: hidden`).

## Out of scope
- LinkedIn and HiringCafe crawlers (they have their own scroll logic or worked in this hunt).
- Recording the saved search's id on dashboard crawl runs (`search_runs.search_id` is always empty for dashboard runs). It's bookkeeping only and not displayed anywhere.

## Open questions
- Should the extension's copy (`filler/crawl/finder/shared/page.js`) be fixed in the same change? The spec assumes yes, since it is the same code.
