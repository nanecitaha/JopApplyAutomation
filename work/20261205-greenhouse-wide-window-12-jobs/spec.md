---
id: 20261205-greenhouse-wide-window-12-jobs
risk: low
areas:
  - finder/src/shared/page.js
  - finder/src/crawlers/
  - filler/crawl/finder/shared/page.js
  - finder/test/
---

# Spec: Greenhouse saved searches stop at 12 jobs in a normal-size window

## Summary
The crawler only scrolls page areas styled to scroll. On a normal desktop-size window, Greenhouse's results list is not styled that way, so the crawler never loads past the first 12 jobs and wrongly says it reached the end. The scroll step will scroll the results list even then, so a saved search collects all its jobs.

## Requirements
1. The scroll step makes an infinite-scroll results list load more even when the list's scrollable ancestor has `overflow-y: hidden`. For example, it can scroll the last result into view, or send a mouse-wheel scroll over the list, in addition to today's container scroll.
2. The existing behaviour stays: "Load/Show/See more" buttons are still clicked, and lists in `overflow-y: auto` containers or the window still scroll.
3. The extension's copy of the scroll step (`filler/crawl/finder/shared/page.js`) gets the same change, so Smart Filler crawls behave the same.

## Design
Builder's choice, within the generic scroll step. A likely approach: after today's container scroll, also scroll the last job-like result into view (`scrollIntoView({ block: 'end' })`). That moves whatever ancestor actually scrolls, whatever its CSS. Greenhouse-only code (`crawler.scroll` in `greenhouseMy.js`) is the fallback if the generic step can't do it.

## Acceptance criteria
- AC-1: On a local mock page that copies Greenhouse's wide layout (12 result links per batch, the next 12 appended only when the list scrolls, the list inside an ancestor with `overflow-y: hidden`), `runCrawl` with the Greenhouse crawler's `collect` and the default scroll step collects more than 12 jobs. With 60 results in total it collects all 60, and the reason is `end`.
- AC-2: The same mock in the small layout (`overflow-y: auto` container) still collects all 60.
- AC-3: A list with a "Load more" button still collects all its results (existing tests pass).
- AC-4: The extension's copy of `scrollStep` gives the same result as the finder's on the AC-1 mock.

## Real-world check
- Real input to test with: the owner's saved Greenhouse search "Full Stack Software Engineer".
- End-to-end check: run the reproduction script from intent.md at 1280×720 and 1920×1080. Each must find well over 12 jobs (the same search found 224 at 800×600 on 2026-12-05). Paste the output into verification.md.
- Live check after merge (optional): the owner clicks Run on a Greenhouse saved search in the dashboard and sees more than 12 jobs found.

## Policies applied
CLAUDE.md: generic engine before site-specific code; Playwright for tests only; the extension stays plain JavaScript.

## Flagged concerns
None.

## Risk
Low. It only changes how far a search page is scrolled. It doesn't touch applying, answers or the AI. It's easy to undo.

## Out of scope
- LinkedIn and HiringCafe scroll logic.
- Filling in `search_runs.search_id` for dashboard crawls.
