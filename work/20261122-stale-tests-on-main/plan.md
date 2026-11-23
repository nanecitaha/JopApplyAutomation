---
id: 20261122-stale-tests-on-main
---

# Plan: Five tests on main expect rules that were deliberately changed, and the help text still describes the old ones

## Approach
Five tests on `main` check rules that later commits changed on purpose. This chore points those tests at today's
rules, adds one line to the migration so a migrated database gets every table a new one has, and fixes the README
and dashboard help so they say which topics only a saved bank answer fills. No change to how the app answers
questions (`server/ai.py` and `smart-filler/src/recovery.js` are not touched).

The owner merging the docs PR (#2) that carried this intent and spec, with its flagged concern, is taken as the
owner's confirmation that the `PERSONAL_FACTS` rule (baeeaae) and LinkedIn normalization (dd8e8e1) are intended.
The PR flags this again so the owner can object.

## Interface
No new names. Existing tests are updated in place:
- `server/test_server.py::Answers.test_standard_answers_cover_legal_and_are_sent` → renamed to
  `test_standard_answers_on_a_non_compete_are_not_sent` (AC-3): Standard answers set to a non-compete position; a
  non-compete question gets `needs_standard`, blank answer, and `client.messages.create` is not called.
- `server/test_server.py::Answers.test_protected_questions_stay_unknown_and_get_no_second_try`: expects
  `needs_standard` and no AI call at all (the protected question never reaches the AI, so there is no second try).
- `server/test_server.py::Answers.test_a_bank_answer_covers_work_and_pay_but_never_legal`: the visa/sponsorship
  question gets `needs_standard` and is not sent to the AI even with a bank sponsorship answer; the pay half stays as is.
- `server/test_multi_user_migrate.py::Migration.test_a_migrated_database_has_the_same_shape_as_a_new_one`: unchanged;
  it passes once the migration runs `db/schema.sql`.
- `smart-filler/test/engine.test.js::a guest Workday application is filled page by page and stops at Review without submitting`:
  line 86 expects `https://www.linkedin.com/in/testy`.

## Size budget
- Files to change: 6 (listed in Steps), plus this plan and verification.md
- Lines added/removed: ~40
- New libraries: none
- **Actual:** 7 code and doc files (6 planned + `server/test_multi_user_migrate.py`'s table count), 30 lines added and 15
  removed outside `work/` (`git diff --shortstat origin/main...HEAD -- . ':!work/'`), within the ~40-line budget. With
  the plan, verification and screenshot: 9 files, 136 added, 15 removed.

## Steps (in order)
1. `server/test_server.py`: update the three `Answers` tests as in Interface. Each still checks the rule in its
   current form (status `needs_standard`, not sent to the AI), never loosened.
2. `server/multi_user_migrate.py` (needs the owner's click, PROTECTED_ASK): one line right after the
   `multi-user-migrate.sql` step inside the transaction:
   `conn.executescript('SAVEPOINT rest;' + sql('schema.sql') + 'RELEASE rest;')`. It must come after the row
   migration: before it, `schema.sql`'s `CREATE INDEX ... applications (user_id, ...)` would fail on the old table,
   and `multi-user-migrate.sql` creates that index without IF NOT EXISTS. `schema.sql` is all IF NOT EXISTS, so it
   only adds tables added since (today `field_recipes`).
3. `smart-filler/test/engine.test.js` line 86: expect the normalized LinkedIn address. Then run the test, since
   CLAUDE.md says that run was stopped and later assertions may also be stale; fix only stale expectations the spec names.
4. `README.md` *AI safety* (line 151): say work authorization, sponsorship, government employment, family and personal
   relationships, board seats and conflicts of interest, non-compete, notice period and years of related experience
   never go to the AI; only a saved answer bank entry fills them. Pay still uses Standard answers or the bank; the
   other legal topics (criminal record, citizenship, clearance) still count only from Standard answers.
5. `finder/src/ui.html` line 139: Standard answers help says the AI applies them to pay and other legal questions, and
   that work authorization, sponsorship, non-compete and notice period need a saved bank answer. Drop
   "Work authorization" and "Non-compete" from the placeholder.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `for f in server/test_*.py; do .claude/scripts/run-one-test.sh "$f"; done` all OK |
| AC-2 | `.claude/scripts/run-one-test.sh "smart-filler/test/engine.test.js::a guest Workday application is filled page by page and stops at Review without submitting"` |
| AC-3 | `server/test_server.py::Answers.test_standard_answers_on_a_non_compete_are_not_sent` |
| AC-4 | `grep` of README AI safety and `finder/src/ui.html` Standard answers help; screenshot of the dashboard help in `work/20261122-stale-tests-on-main/evidence/` |

Step 3 (tests first) is skipped as a chore: the criteria are the existing tests themselves, updated in place.

## Risks
- Riskiest step: the migration line. If it ran before the row migration it would fail on old tables. Covered by the
  existing migration tests (all 7 must pass).
- What could break: the Smart Filler Workday test may have more stale assertions after line 86.

## Options considered and rejected
- Changing the migration test to compare after `store.connect`: rejected; it weakens the test's promise (intent's open question).
- Changing `server/ai.py` to match the old tests: out of scope; the newer rules are intended.

## Rollback
Revert the PR on GitHub. Only tests, help text and one migration line change.

## Divergences
- `server/test_multi_user_migrate.py::Migration.test_every_row_kept_and_given_to_the_admin` was not named in the spec, but it
  counted 36 tables, the count from Nov 15, before `field_recipes` (Nov 16). Once the migration makes `field_recipes`
  (step 2) it fails with 37 != 36. A new database from `schema.sql` + `users.sql` has 37 tables, so the count is now 37.
  It is the same out-of-date shape as test 4 and stays an exact check.
- README: besides *AI safety*, two setup lists ("Standard answers:" under the first-run questions, and step 2 of
  *Using it*) also told people to write work authorization and non-compete into Standard answers. They now point those
  topics to the answer bank, for the same reason as AC-4.

## Progress
- 2026-11-22 Plan committed. Dependencies installed in the worktree (smart-filler, finder, server/venv). Next: Step 1.
- 2026-11-22 Step 1 done: three Answers tests check PERSONAL_FACTS (needs_standard, never sent); server/test_server.py Ran 146 tests OK.
- 2026-11-23 Resumed: app was quit mid-step 2.
- 2026-11-23 Step 2 done: migration runs schema.sql after the row move; table count test 36 -> 37 (see Divergences); server/test_multi_user_migrate.py Ran 7 tests OK.
- 2026-11-23 Step 3 done: Smart Filler guest Workday test expects https://www.linkedin.com/in/testy; pass 1 fail 0.
- 2026-11-23 Step 4-5 done: README AI safety and setup lists, and the dashboard Standard answers help, name the topics only a saved bank answer fills.
- 2026-11-23 Checks: server test files all OK, finder pass 152 fail 0, syntax-check exit 0; dashboard help screenshot in evidence/. Smart Filler full suite running.
- 2026-11-23 Verify round 1: PASS
- 2026-11-23 Simplifier: no changes. evidence-check: all evidence holds up. Intent status: done.
- 2026-11-23 Smart Filler full suite: tests 259 pass 259 fail 0. Opening PR.
