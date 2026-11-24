---
id: 20261123-e2e-checks-stale
title: Both end-to-end checks (the Workday one and the extension's batch one) broke when the data became per-person
type: chore
status: ready
originator: bug-hunt
created: 2026-11-23
---

# Intent: Both end-to-end checks broke when the data became per-person

> **A chore, not a bug fix.** The app works as intended; the two end-to-end scripts are what's out of date. The work
> is to update those scripts (they count as tests, so the bug-fix lock would block it).

## Problem
The project has two end-to-end checks that run the real server (with a fake AI and a throwaway database) against mock
sites on localhost, never submitting anywhere real:
- `smart-filler/e2e/server.mjs` (`cd smart-filler && npm run e2e`), named in the README as the test of "the whole
  Workday path (server, filler, account creation, every page to Review)", plus one Auto submit on the mock.
- `filler/test-harness/e2e-batch.js`, which CLAUDE.md names as the way to test with mock forms: Manual and Auto batches
  through the real extension.

Both fail on `main` before they test anything. They were last changed on 2026-11-14 (commit b37d33f). On 2026-11-15
the server started naming the person in every read and write (commit 687df3f, "Server: every read and write names the
person"):
- The server only accepts an access key that belongs to an approved person in the `users` table
  (`store.person_for_key_hash`, `server/server.py:191-196`). Both scripts still give the server a key through
  `JOB_APPLY_KEY` and never add a person, so every call gets 401 "Missing or wrong access key".
- Each person's job status and queue place moved from `jobs` to `user_jobs` (`db/schema.sql:18`). Both scripts still
  write `jobs.status` / `jobs.queue_position`.

Nothing in CI runs either script, so this went unnoticed. While they're broken, the safe way CLAUDE.md gives for
testing the filler doesn't work, and no check covers the extension's Manual/Auto batches end to end.

**Steps to reproduce** (from the repo root, with `npm ci` done in `smart-filler/` and `filler/`):

```bash
cd smart-filler && npm run e2e; cd ..
node --no-warnings filler/test-harness/e2e-batch.js
```

**Output on `main` (e34af1f)**, first script (server log lines left out):

```
FAIL the test bank was saved
FAIL a Workday address goes to the page-by-page filler
FAIL the server started the filler
FAIL the run finished and said so  ({"error":"Missing or wrong access key. Download Smart Filler again from the website."})
FAIL it stopped at Review without submitting  (undefined: undefined)
...
ok   nothing was submitted
...
FAIL the test ran  (Error: table jobs has no column named status
    at file:///…/smart-filler/e2e/server.mjs:113:6
16 check(s) failed
```

Second script (it stops while seeding its database, before the first check):

```
Error: table jobs has no column named queue_position
    at add (…/filler/test-harness/e2e-batch.js:176:7)
  code: 'ERR_SQLITE_ERROR',
```

**What should happen:** both scripts pass on `main`, testing the same things they tested before, now as one approved
test person.

## Proposed outcome
Both end-to-end scripts set up an approved test person whose key they use, write that person's job state where the
app keeps it now, and pass. What each check checks stays the same.

## Affected users and systems
Builders and reviewers; the owner's confidence that batches work. Files: `smart-filler/e2e/server.mjs`,
`filler/test-harness/e2e-batch.js`, possibly `server/e2e_server.py`.

## Constraints
- Never loosen a check to make it pass. Each check keeps its meaning.
- Never touch the live app or `data/`: both scripts use their own throwaway database and ports.
- No real site is opened and nothing real is submitted.

## Out of scope
- Adding these scripts to CI (worth a separate item: they need Chrome and take a few minutes).

## Open questions
- None.
