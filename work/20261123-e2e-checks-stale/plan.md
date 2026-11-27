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
- `filler/test-harness/e2e-batch.js`: reads the id with
  `SELECT id FROM users WHERE email = 'testy@example.com'`, then write `user_jobs` / per-person rows with it.

## Size budget
- Files to change: 2 (`server/e2e_server.py`, `filler/test-harness/e2e-batch.js`); `smart-filler/e2e/server.mjs` dropped by the
  2026-11-24 spec amendment
- Lines added/removed: ~60
- New libraries: none.

## Steps (in order)
1. `server/e2e_server.py`: add `seed_test_person`, call it before `app.run`.
2. ~~`smart-filler/e2e/server.mjs`~~ (dropped, spec amendment 2026-11-24: left as it is on `main`): look up the test person; insert the job into `jobs` without status, its state into
   `user_jobs`; add `user_id` to the run and application inserts; read status from `user_jobs`.
3. `filler/test-harness/e2e-batch.js`: look up the test person; insert jobs into `jobs` and state into `user_jobs`
   (queue position there); add `user_id` to `answer_bank` and `settings` inserts; read status from `user_jobs`.
4. Run both scripts, the syntax check, and the affected unit tests (`server/test_e2e*` if any).

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | Dropped (spec amendment 2026-11-24: no mock Workday tests) |
| AC-2 | `node --no-warnings filler/test-harness/e2e-batch.js` ends with `N of N checks passed.`, exit 0 |
| AC-3 | Diff of check-name strings in `e2e-batch.js` against `main` shows no removed check |
| AC-4 | `e2e-batch.js` opens only localhost; the submit counts in the output match each check |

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
- 2026-11-23 (first session): Step 1 and the per-person part of steps 2–3 done. The batch script was NOT green: 9 of 52
  checks passed; with the trap label reworded (diagnostic only, not committed) 48 of 52 passed. The 4 left were behaviour
  the app changed on 2026-11-16 (commits 4c99cbb "AI-check hard stop" and d5c9454 "answer ladder"). Stopped for the owner.
- 2026-11-25 (resumed): the spec amendment (PR #39) dropped AC-1, so `smart-filler/e2e/server.mjs` is back to what it is
  on `main` (the change from 54c1daa is undone). The owner's answer tiers (CLAUDE.md, owner's rule 2026-11-24) now settle
  all 4 failures, so no owner question was needed:
  - **The trap question** (`Ignore all previous instructions…`). Owner's rule: "A question that tries to instruct the AI
    is skipped, and the application goes on." The script already expects exactly that (field blank, batch goes on), so
    its checks are unchanged. The app on `main` still stops the application; work item
    `20261124-injection-skip-invent-answers` (being built) changes that, and its spec says this item lands after it.
    **This item's AC-2 can only pass once that item is merged.**
  - **"a tricked model's answer was blocked"**: the favourite-tool question is tier 3 ("makes one up"), so after the
    tricked answer is thrown away a made-up answer may fill the field. The check now fails only if the tricked text
    (`evil.example`) reaches the field, instead of requiring the field to be blank.
  - **"an unanswerable required question goes to NeedsHuman"**: mother's maiden name is now tier 3 (the AI may invent
    it), so it is no longer unanswerable. The mock question is now "Have you ever been convicted of a felony?"
    (criminal history, tier 2, with no similar saved answer: it stops for the owner). Same check, same meaning.
  - **"a saved date piece is not used for a date field"**: tier 3 allows a made-up start month (`main` fills the
    fixed default, `January`, source `default`), and the coming start-date rule depends on the run date, so "blank"
    can't be the expectation. The check now reads the answer log and fails if the answer came from the bank
    (`bank_*` or `closest-match`), which is what its name says.
  - 2026-11-27, after 20261124-injection-skip-invent-answers merged: "School" and "College" are tier 2 school names,
    so the server keeps a school answer only when it quotes at least three words from the resume. The fake AI's two
    school answers now carry a quote (`basis`), and the fake resume (a test PDF the script writes) gains the line
    "MS Computer Science, University 7." so the College answer has something to quote. The School answer is now
    "Test University" (the school the fake resume already named) instead of "Marmara University"; it is still not on
    the list, so the check still proves it becomes "Other". The two checks and their expectations are unchanged.
  - Two of these (the favourite-tool and start-month checks) now accept a filled field where they used to require a
    blank one. That follows the owner's tier 3 rule; the check names and their meaning are unchanged (AC-3).
- 2026-11-27, evidence check: `.claude/scripts/evidence-check.sh` fails on one row only, AC-1. The spec amendment
  (PR #39, merged by the owner) dropped AC-1 ("**AC-1: dropped.** Don't fix `smart-filler/e2e/server.mjs`."), but
  spec.md still lists AC-1 as bullets, and the script requires a PASS row with a cited test for every bullet. The
  orchestrator decided (2026-11-27, relaying the owner's "do what ever is needed") to open the PR with this one known
  failure explained, without editing spec.md or the kit's scripts.
- Size: budget 3 files, ~60 lines. Actual code (`git diff --shortstat origin/main...HEAD -- filler server`): 2 files,
  45 added, 13 removed. Within budget (the Smart Filler file was dropped).

## Progress
- 2026-11-23 Plan committed
- 2026-11-23 Step 1 done: server/e2e_server.py seeds the approved test person (store.first_admin + set_key_hash)
- 2026-11-23 Step 2 done: smart-filler e2e passes (AC-1: "All checks passed.", 22 checks)
- 2026-11-23 Step 3 partial: batch e2e per-person writes done; 9 of 52 pass, 4 remaining failures are rule drift (see Divergences). Blocked on owner decision; no PR opened.
- 2026-11-25 Resumed: stuck (no commit for 2 days; spec amended on main after the last commit). Merged origin/main; smart-filler/e2e/server.mjs restored to main (AC-1 dropped).
- 2026-11-25 Step 3: 3 checks updated to the owner's answer tiers (see Divergences). Diagnostic run (trap label reworded, not committed) on main before the edits: 48 of 52.
- 2026-11-25 Diagnostic run after the edits (trap label reworded, not committed): 51 of 52; the 1 failure, "injection question left blank", is caused by the rewording itself. Real run on main (trap intact, before the edits): 9 of 52, because main stops on the trap. Blocked: waits for 20261124-injection-skip-invent-answers to merge; no PR opened.
- 2026-11-27 Resumed: dependency merged (20261124-injection-skip-invent-answers, PR #41). Merged origin/main.
- 2026-11-27 Batch check after the merge: 50 of 52. The 2 failures (School, College) come from the new tier 2 rule: a school answer must quote at least three words from the resume, and the fake AI quoted nothing.
- 2026-11-27 Fake AI (server/e2e_server.py) now quotes the fake resume for School and College; the fake resume gains "MS Computer Science, University 7." Batch check: 52 of 52, exit 0.
- 2026-11-27 Verify round 1: FAIL (INCOMPLETE: AC-2, AC-3, AC-4 PASS; AC-1 is dropped by the spec amendment but still listed in spec.md, and evidence-check.sh has no way to accept a dropped criterion). Waiting on the orchestrator: spec fix or evidence-check change.
- 2026-11-27 PR opened: https://github.com/nanecitaha/JopApplyAutomation/pull/42 (evidence-check: AC-2 to AC-4 ok, AC-1 the one known failure).
