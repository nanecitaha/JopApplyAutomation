---
id: 20261205-describe-stops-on-workday-429
---

# Plan: One Workday "too many requests" stops Describe for every job

## Approach
Describe today ends the whole run on the first HTTP 429. Instead it remembers which site (host) said 429 and skips
the rest of that site's jobs in this run, while still fetching every other site. The report still says the run was
cut short and how many jobs were not tried.

Technical: in `describeJobs` (`finder/src/describe.js`), keep a `Set` of rate-limited hosts (`new URL(job.url).host`).
Before fetching a job, if its host is in the set, count it in `outcome.remaining` and move on without a request or
a pause. On a 429 / `RateLimitError`, save the error as today, add the host, set `stoppedEarly = true`, and continue.

## Interface
- `describeJobs({ db, all, limit, fetchImpl, sleep, now }) -> { described, closed, failed, chars, stoppedEarly, remaining }` (unchanged shape)
  - `stoppedEarly`: true when any host answered 429 in this run.
  - `remaining`: jobs not tried because their host had answered 429 earlier in this run.

## Size budget
- Files to change: 1 code file (`finder/src/describe.js`), 1 new test file (`finder/test/acceptance-20261205-describe-stops-on-workday-429.test.js`)
- Lines added/removed: ~15 in code
- New libraries: none

## Steps (in order)
1. `finder/src/describe.js`: replace the `break` with the per-host skip set, as above.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `finder/test/acceptance-20261205-describe-stops-on-workday-429.test.js` (Greenhouse job after a 429 Workday job is described) |
| AC-2 | same file (no second request to the 429 host) |
| AC-3 | same file (`stoppedEarly` true, `remaining` counts skipped jobs) |
| AC-4 | `cd finder && npm test` |

## Risks
- Riskiest step: the job URL is used for the host; Describe fetches from the job URL (or a URL derived from it on the same site), so the host of `job.url` identifies the site.
- What could break: `formatDescribe` wording ("Stopped early after a rate limit; N jobs were not tried") stays true.

## Options considered and rejected
- Putting jobs that failed before at the end of the line (`jobsToDescribe` order): helps, but a site that is rate-limiting would still stop the run for everyone behind its new jobs. Rejected as not enough on its own.
- Retrying after a wait: slower, and still asks a site that said to stop.

## Rollback
Revert the PR on GitHub.

## Divergences
- Built before the bug-hunt PR #62 was merged, because the owner said "Fix 1" in chat.
- Simplifier pass skipped: the code change is 14 lines with nothing to remove.
- Size: budget ~15 code lines; actual `finder/src/describe.js | 14 ++-` (10 added, 4 removed), plus the 102-line test.

## Progress
- 2026-12-05 Owner said "Fix 1" in chat before PR #62 merged (overrides "stop until the spec is accepted"). Intent and spec copied from docs/bug-hunt-20261205.
- 2026-12-05 Plan committed
- 2026-12-05 Failing test locked (fef07dc); fix in finder/src/describe.js: a 429 skips only that site for the rest of the run. finder: ℹ pass 158 ℹ fail 0
- 2026-12-05 Verify round 1: PASS
- 2026-12-05 Closed out: status done, PR opened
- 2026-12-05 Merged origin/main (conflict only in intent.md status; kept done). finder: ℹ pass 161 ℹ fail 0; evidence-check holds up
