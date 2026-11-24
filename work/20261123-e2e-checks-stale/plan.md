---
id: 20261123-e2e-checks-stale   # same as the intent
---

# Plan: Both end-to-end checks broke when the data became per-person

## Approach
Both checks start the real server on a throwaway database. The server now only accepts an approved person's key and
keeps each person's job state in `user_jobs`. So:
1. `server/e2e_server.py` (the shim both scripts start) makes one approved test person at startup, the database's admin,
   with `store.first_admin` and `store.set_key_hash` (the same calls the app uses). Its key is `JOB_APPLY_KEY`, the key
   both scripts already send.
2. Both scripts look up that person's id and write their job state to `user_jobs`, and their per-person seed rows
   (`applications`, `application_runs`, `answer_bank`, `settings`) with `user_id`. Checks are unchanged.

No app code changes. Nothing outside the two scripts and the shim is touched.

## Interface
- `server/e2e_server.py`: `seed_test_person(db_path, key) -> admin_id` (creates the approved test person, email
  `testy@example.com`, and sets its key fingerprint). Startup calls it before serving.
- `smart-filler/e2e/server.mjs` and `filler/test-harness/e2e-batch.js`: read the id with
  `SELECT id FROM users WHERE email = 'testy@example.com'`, then write `user_jobs` / per-person rows with it.

## Size budget
- Files to change: 3 (`server/e2e_server.py`, `smart-filler/e2e/server.mjs`, `filler/test-harness/e2e-batch.js`)
- Lines added/removed: ~60
- New libraries: none.

## Steps (in order)
1. `server/e2e_server.py`: add `seed_test_person`, call it before `app.run`.
2. `smart-filler/e2e/server.mjs`: look up the test person; insert the job into `jobs` without status, its state into
   `user_jobs`; add `user_id` to the run and application inserts; read status from `user_jobs`.
3. `filler/test-harness/e2e-batch.js`: look up the test person; insert jobs into `jobs` and state into `user_jobs`
   (queue position there); add `user_id` to `answer_bank` and `settings` inserts; read status from `user_jobs`.
4. Run both scripts, the syntax check, and the affected unit tests (`server/test_e2e*` if any).

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `cd smart-filler && npm run e2e` ends with `All checks passed.`, exit 0 |
| AC-2 | `node --no-warnings filler/test-harness/e2e-batch.js` ends with `N of N checks passed.`, exit 0 |
| AC-3 | Diff of check-name strings in both scripts against `main` shows no removed check |
| AC-4 | Scripts open only localhost; the submit counts in the output match each check |

The two scripts are the tests themselves (a chore; no locked test is edited).

## Risks
- Riskiest step: step 1 — `first_admin` is a store function the app uses; if the database is not fresh it returns None
  and no person is made. The scripts use a fresh temp database, so this cannot happen silently: the key check fails.
- What could break: a per-person table this script writes without `user_id` (NOT NULL) fails loudly, not silently.

## Options considered and rejected
- Insert the person with raw SQL inside each script: rejected, the spec asks to use the store's functions.
- Make the test person a non-admin `user`: rejected for now; `first_admin` is the function the spec names, and the
  checks cover admin-only paths already.

## Rollback
Revert the PR on GitHub.

## Divergences
None.

## Progress
- 2026-11-23 Plan committed
