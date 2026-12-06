# Bug hunt 2026-12-05 (scoped: "my dashboard's crawlers aren't crawling the saved queries")

Scope: the owner's report that the dashboard's crawlers don't crawl the saved searches. Asked what they see, the
owner said "Only ~12 jobs found". Nothing was fixed. The owner's job list wasn't touched: every test crawl wrote
to a scratch database.

## Bugs

| # | Summary | Severity | How it was reproduced | Work item |
|---|---------|----------|-----------------------|-----------|
| 1 | At normal desktop window sizes, a Greenhouse saved search stops at the first 12 jobs and says it "reached the end of the list", because the crawler can't scroll Greenhouse's wide-layout results list | high (silently wrong output in a main flow: 12 of 200+ jobs, reported as complete) | Real my.greenhouse.io search, same code and profile, page size the only change: 800×600 found 224; 1280×720, 1710×980 and 1920×1080 each found 12 in about 9 s. This matches the dashboard's runs on 2026-12-05 (`search_runs` 5–8: 12 jobs each, about 10 s) | `20261205-greenhouse-wide-window-12-jobs` |

## Suspicions
- **Smart Filler's Greenhouse crawls hit the same problem.** `filler/crawl/finder/shared/page.js` is a copy of the
  same scroll step, and Smart Filler runs in the person's own, usually wide, Chrome window. To confirm: run a
  Greenhouse saved search through Smart Filler in a maximized window and count the jobs. The work item fixes both copies.
- **HiringCafe run 3 failed with "Target page, context or browser has been closed".** It worked when rerun
  (5 of 5 jobs read). It most likely happened because the crawler's window was closed during the run. To confirm: it would recur
  without anyone closing the window.

## Not bugs (checked)
- Dashboard crawl commands never pass `--search-id`, so `search_runs.search_id` is always empty for dashboard runs.
  Nothing reads that column for display, so it has no visible effect. Out of scope.
- "Run all" and "Find new jobs" build correct crawl commands from all 5 saved searches.
- The dashboard's private config path (`JOB_APPLY_CONFIG`) doesn't affect crawl settings: the finder reads `finder/config.json`.

## Checks that couldn't run
- The running dashboard's own API: it needs a gateway sign-in. Its runner (`createRunner`) was driven directly with
  the same spawn, giving the same command line.
- Setting the remembered window size in the crawler profile's `Preferences` (the auto-mode guard refused editing the
  owner's profile). Instead, the page size was set before the page loaded, in headless mode.
- `npm audit` / `pip-audit`: out of scope for this scoped hunt. Finder tests: `ℹ pass 155 ℹ fail 0`.

## Risky areas with no tests
- `finder/src/shared/page.js` `scrollStep` and its extension copy: no test covers a list whose scroll container
  has `overflow-y: hidden`.

## Note for the owner
Testing changed the crawler profile's remembered window size. It now opens at 800×600, a size where the crawl
works. Until the fix lands, dashboard Greenhouse crawls will find all their jobs as long as nobody resizes or
maximizes the crawler's Chrome window. Once it's bigger, they stop at 12 again.
