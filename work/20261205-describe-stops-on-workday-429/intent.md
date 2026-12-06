---
id: 20261205-describe-stops-on-workday-429
title: One "too many requests" answer from Workday stops Describe for every job, so new jobs at the top of the queue are skipped
type: bugfix
status: ready
originator: bug-hunt
created: 2026-12-05
---

# Intent: One Workday "too many requests" stops Describe for every job

## Problem
The owner's words (2026-12-05): "why smart filler extension is not using the queue saved? it tried to apply
SpaceXSI but Senior/Staff Software Engineer, Fullstack, Skylight — Sarasota, FL is on top the queue".

**What happened.** A batch only applies to jobs that have a description (README, "What gets queued"). Skylight and
the 21 other jobs at the top of the Custom order were added by the saved Greenhouse searches on 2026-12-05 and have
**never been described** (`job_details.described_at` is empty, no error). So the batch skipped all 22 and took the
first described job, SpaceXSI "Sr. Mobile Android Engineer" (position 108544).

**Why they were never described.** After every search, Describe runs on the jobs that lack a description, oldest
first (`finder/src/db.js` `jobsToDescribe`, `ORDER BY j.first_seen`). The oldest is a Workday job from 2026-11-12,
Premier Inc. Workday answers it with HTTP 429 ("too many requests"). `finder/src/describe.js:26-29` treats any 429
as "stop the whole run", so Describe ends after that single job. The failed job stays first in line, so the next
run hits it first and stops again. The real database shows it: the Describe after the 03:12 search touched exactly
one job (Premier, 429) and nothing else. One site's rate limit blocks every other site, for good.

**Steps to reproduce** (no network: Workday is faked to answer 429, as it did for Premier):
1. Copy the database read-only: `sqlite3 "file:data/jobs.db?mode=ro" ".backup <scratch>/jobs-repro.db"`
2. Run `describeJobs` on it with a fake fetch that answers 429 for `myworkdayjobs.com` and anything else for the rest:

```js
import { DatabaseSync } from 'node:sqlite';
import { describeJobs } from '<repo>/finder/src/describe.js';
const db = new DatabaseSync(process.argv[2]);
const asked = [];
const fetchImpl = async (url) => { url = String(url); asked.push(url);
  if (/myworkdayjobs/.test(url)) return new Response('slow down', { status: 429 });
  return new Response('{}', { status: 500 }); };
const out = await describeJobs({ db, limit: 500, fetchImpl, sleep: async () => {} });
console.log('sites asked:', asked.length, '-> first:', asked[0]);
console.log('stoppedEarly:', out.stoppedEarly, '| jobs never tried:', out.remaining);
console.log('Skylight asked?', asked.some(u => /skylighthq/.test(u)));
```

Output (2026-12-05):
```
sites asked: 1 -> first: https://premierinc.wd1.myworkdayjobs.com/external_professional/job/Remote/Software-Architect_R0008451
stoppedEarly: true | jobs never tried: 35
Skylight asked? false
```

**What happens:** one 429 from Workday ends Describe; the 35 jobs behind it, including all of today's Greenhouse
jobs, are never fetched, so batches skip the top of the queue.
**What should happen:** a 429 from one site stops only that site for this run; jobs on other sites (Greenhouse,
Lever, Ashby, other Workday hosts) are still fetched in the same run.

## Proposed outcome
Describe keeps going after a rate limit, skipping only the site that answered 429. New jobs at the top of the queue
get their descriptions after the next search, and batches take them in the saved order.

## Affected users and systems
The owner and anyone using saved searches or Crawl. `finder/src/describe.js` (and maybe `jobsToDescribe` in
`finder/src/db.js`).

## Constraints
Keep being gentle: never send more requests to a site that answered 429 in the same run. No new libraries.

## Out of scope
Making JavaScript-rendered Workday pages readable (Cencora, Centene and others fail with "got 0 characters").
Changing which jobs a batch may apply to.

## Open questions
None.
