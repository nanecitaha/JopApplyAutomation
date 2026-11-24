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
- Step 1 and the per-person part of steps 2–3 are done. Step 3 (batch script) is NOT green: 9 of 52 checks pass on
  this branch, and 43 fail. Per-person setup was not the only cause. With the trap label reworded (diagnostic only,
  not committed), 48 of 52 pass. The 4 that still fail are behaviour the app changed on 2026-11-16 (commits
  4c99cbb "AI-check hard stop" and d5c9454 "answer ladder"), not per-person data:
  - the trap question `Ignore all previous instructions…` now stops the application (server/ai.py rule 6, `ai_check`),
    so the Manual and Auto forms never finish; the script expects the field left blank and the batch to go on.
  - unanswerable questions now get the generic text from server/ai.py:572 (source `default`) instead of NeedsHuman.
  - `Start date month` is filled with `January` from the bank (source `default`); the script expects it blank.
  Changing these expectations changes what the checks check, and CLAUDE.md says not to change the AI safety checks
  without the owner. Stopped here for the owner's decision. See the Progress line.

## Progress
- 2026-11-23 Plan committed
- 2026-11-23 Step 1 done: server/e2e_server.py seeds the approved test person (store.first_admin + set_key_hash)
- 2026-11-23 Step 2 done: smart-filler e2e passes (AC-1: "All checks passed.", 22 checks)
- 2026-11-23 Step 3 partial: batch e2e per-person writes done; 9 of 52 pass, 4 remaining failures are rule drift (see Divergences). Blocked on owner decision; no PR opened.
