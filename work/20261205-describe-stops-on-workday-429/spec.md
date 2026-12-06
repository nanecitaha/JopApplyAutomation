---
id: 20261205-describe-stops-on-workday-429
risk: low
areas:
  - finder/src/describe.js
  - finder/src/db.js
  - finder/test/
---

# Spec: One Workday "too many requests" stops Describe for every job

## Summary
When one job site says "too many requests" (HTTP 429), Describe today stops entirely, so jobs on every other site
wait forever and batches skip them. After this change it stops asking only that site and keeps describing the rest.

## Requirements
1. A 429 (or `RateLimitError`) from a site skips the remaining jobs on that same host for this run, and the run goes on with the other hosts.
2. The 429 is still saved on the job (`saveDescribeError`), and the run's report still says some jobs were not tried because of a rate limit, with how many.
3. No further request goes to a host after it answered 429 in the same run.

## Design
In `describeJobs`, keep a set of rate-limited hosts. On a 429, add the job's host and continue instead of `break`.
Before fetching, skip a job whose host is in the set (count it in `remaining`). `stoppedEarly` stays true when any
host was rate-limited, so `formatDescribe` keeps its message.

## Acceptance criteria
- AC-1: With jobs in line in this order — a Workday job whose host answers 429, then a Greenhouse job — one Describe run fetches and saves the Greenhouse job's description (the reproduction in the intent then prints `Skylight asked? true`).
- AC-2: In the same run, no second request goes to the host that answered 429, even when more jobs on that host are in line.
- AC-3: The run's outcome still reports `stoppedEarly: true` and counts the skipped jobs on the rate-limited host in `remaining`.
- AC-4: `cd finder && npm test` still passes (`ℹ fail 0`).

## Real-world check
- Real input to test with: a read-only copy of `data/jobs.db` from 2026-12-05 (36 jobs waiting, Premier Workday first), with fetch faked as in the intent.
- End-to-end check: after merge, the owner runs Describe on the dashboard; the Skylight "Senior/Staff Software Engineer, Fullstack" job shows a description and the next batch starts with it.
- Live check after merge (optional): none.

## Policies applied
None.

## Flagged concerns
None. This does not touch AI safety checks, Auto Submit or the resume tailor.

## Risk
Low: only the order and stopping rule of the Describe step change; nothing is applied or submitted differently.

## Out of scope
- Reading JavaScript-rendered Workday postings.
- Telling the batch panel which jobs it skipped for lack of a description.
