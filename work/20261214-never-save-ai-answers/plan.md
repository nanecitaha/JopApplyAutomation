---
id: 20261214-never-save-ai-answers
---

# Plan: Never save AI answers to the answer bank

## Approach
Remove the server step that saves AI answers into the bank, and the dashboard list that approves them into it. Then,
the first time Job Apply starts with the new version, delete the 419 entries that came from the AI. Just before it
deletes, the code itself writes a full backup of the database next to it. AI answers stay in each application's answer
log, and an answer you edit there is still saved as yours.

### When the owner's real `data/jobs.db` is first touched
- **Not during the build.** The build only reads it. AC-5 runs on a copy in the session's scratch folder (outside the
  repo), made with SQLite's backup command from a read-only connection.
- **Not by the live Workday test.** That test needs a running server with this branch's code, which would run the
  cleanup. So the branch's server runs on its own port with its database pointed at the copy, and the test gets
  `--server http://127.0.0.1:<port>`. The filler itself (Node) uses the real database as always, for site accounts, but
  the cleanup is only in the Python server code, so Node never runs it.
- **First touch: the owner's first start of Job Apply after merging the PR.** `launcher.py` opens the database through
  `store.connect`, before the dashboard starts. (Any of this branch's Python programs opening the real database would
  do the same: server, launcher, gateway, `import_bank.py`. The builder starts none of them on it.)
- **Backup:** in the same step, with the write lock held and before the delete, a full copy is written to
  `data/jobs.db.backup-<date>-before-ai-answer-cleanup` (about 44 MB, 39 GB free). If the backup fails, nothing is
  deleted and the start stops with the error. No rows to delete means no backup file.

### Checked on the real database (read-only, 2026-12-16)
718 entries: 151 `auto`, 268 `reviewed_`, so 299 stay. All 268 `reviewed_` ids trace to AI answers (263 approved,
5 corrected); none is an edit of a non-AI answer. 87 of the 268 (none of the 151) are about sensitive or personal topics
(work authorization, sponsorship, citizenship, pay, ...); 63 other entries on such topics stay. Expect a few more
stops for the owner where a deleted entry was the only saved answer on a tier 2 topic.

### Two gaps the spec doesn't mention, closed here
1. **The Chrome extension could put deleted entries back.** It keeps its own copy of the bank, and after a failed save it
   sends the whole copy to `/bank/upsert` at the next sync (`filler/background.js` `syncBank`). So that route ignores
   entries marked `auto: true` and entries with a `reviewed_` id. The next sync then refreshes the extension's copy.
2. **Your own edits get `reviewed_` ids today** (`finder/src/ui.js` `saveToBank`, shared by the review list and by
   editing a job's answer). New edits get `edited_<row id>` instead, so `reviewed_` means only the old AI entries.
   Edits made on the old version between now and the first start would still get a `reviewed_` id and be deleted.
   There are none so far.

## Interface
- `store.connect(path)`: on an existing or new database, runs `store.remove_ai_bank_entries(conn)` once (recorded with
  `PRAGMA user_version = 1`). Deletes entries with `auto: true` or an id starting `reviewed_`, for every person. Logs
  one line with the count. When it deletes something from a database file, it first writes
  `<path>.backup-<YYYY-MM-DD>-before-ai-answer-cleanup`.
- `POST /ai/answer`: same answers as today; never writes to `answer_bank`.
- `POST /bank/upsert`: ignores entries with `auto: true` or an id starting `reviewed_`; saves the rest as today.
- `GET /api/review`, `POST /api/review` on the dashboard: 404.
- `GET /api/apply`: no `pendingReview`.
- `POST /api/answer` `{id, answer}` (`editAnswer`): saves the person's text to the bank, not `auto`; a new entry's id
  is `edited_<row id>`.
- Dashboard page: no `[data-section="review"]`, `#review` or `#review-count`.
- Removed: `ai.learned_entries`, `ai.learnable`, `ai.LEARNED_SOURCES`, `ai.CHOICE_KINDS`, `ai.JOB_BOUND`,
  `ai.normalize_question`; `pendingAnswers` and `reviewAnswer` in `finder/src/ui.js`.
- `application_answers.review` is no longer written (stays empty on new rows). `source` is logged as today.

## Size budget
- Files to change: ~14 (6 code, 3 docs, 5 existing tests) plus 2 or 3 new acceptance test files
- Lines added/removed: ~60 added and ~190 removed in code, docs and old tests; ~250 added in new tests
- New libraries: none

## Steps (in order)
1. `server/server.py`: remove the learning block in `/ai/answer`; filter `/bank/upsert` as above.
2. `server/ai.py`: remove the learning section and anything only it used; fix the `facts_from_bank` comment (the `auto`
   skip stays).
3. `server/store.py`: add `remove_ai_bank_entries(conn)`, called last in `migrate`. `BEGIN IMMEDIATE`, check
   `user_version` again (server and gateway may start together), count, back up through a second connection (it sees
   the state before the delete), delete, set `user_version`, commit. `log_answers` stops writing `review`. Comment in
   `server/filler_record.py` updated.
4. `finder/src/ui.js`: remove `pendingAnswers`, `reviewAnswer`, both routes and `pendingReview`; `editAnswer` stops
   writing `review`; new ids are `edited_…`.
5. `finder/src/ui.html`: remove the section, `loadReview` and its calls, the count and the `.review-card` style.
6. Old tests of removed behaviour, changed to check the new behaviour and each listed under *Divergences*:
   `server/test_server.py` (`LearnedAnswers`; the two `review` = `pending` tests), `finder/test/ui.test.js` (two review
   tests), `finder/test/people.test.js` (two `/api/review` lines). **Not named in the spec, so they need the owner's
   yes:** `smart-filler/test/acceptance-20261124-injection-skip-invent-answers.test.js` (an earlier item's acceptance
   test: it imports `pendingAnswers` and expects the invented answer on the review list; it will expect it in the
   answer log with source `ai`, and everything else in it stays) and `filler/test-harness/e2e-batch.js` line 338
   (drop `review === 'pending'`).
7. Rule files: `CLAUDE.md` (tier rule; asks for the owner's click), `README.md`, `docs/no-stop-filler.md`.
8. AC-5 on a copy, then the live Workday run as described above, recording bank counts before and after.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `server/test_acceptance_20261214_never_save_ai_answers.py`: bank identical after `/ai/answer` for each source |
| AC-2 | `finder/test/acceptance-20261214-never-save-ai-answers.test.js`, and a screenshot of the dashboard |
| AC-3 | same finder file: 404 for GET and POST |
| AC-4 | same server file: cleanup, others unchanged, second start removes nothing; backup holds the deleted rows |
| AC-5 | the cleanup on a copy of the real database; counts recorded in `verification.md`, plus the AC-4 test |
| AC-6 | same finder file: source listed, edit saved as a normal entry, also with the AI's own words |
| AC-7 | `filler/test/acceptance-20261214-never-save-ai-answers.test.js` |
| AC-8 | same server file: reads the three rule files |
| AC-9 | suite summary lines and the live Workday summary in `verification.md` |

## Risks
- Riskiest step: the one-time delete. Guarded by the backup, one transaction, and a test on a copy of the real data.
- More AI calls (small cost) and some more stops, because 419 saved answers are gone. This is what the owner chose.
- The live run's AI spending and answer logs land in the copy, so a few cents don't count toward the $5 limit shown
  on the dashboard.
- `server/test_real_ai.py` also costs a few cents and needs the API key, read by the test code only.

## Options considered and rejected
- Only a hand-made backup by the builder (rejected: it would be out of date by the time the owner merges and starts).
- Cleanup in `db/migrate.sql` (rejected: runs every start, and from Node too, so before any merge by the live test).
- A settings row to record "done" (rejected: settings are per person; `user_version` is per database and unused).
- Running the live test's server on the real database (rejected: deletes before the owner has merged).

## Rollback
Revert the PR on GitHub. To get the entries back, with Job Apply closed: copy the missing rows from the backup file
into `answer_bank` (`ATTACH` the backup, `INSERT OR IGNORE INTO answer_bank SELECT * FROM backup.answer_bank`). This keeps
everything done since. Restoring the whole backup file also works but loses later work.

## Divergences
Old tests of removed behaviour, changed as planned (step 6; the owner approved the two the spec doesn't name):
- `server/test_server.py`: `LearnedAnswers` removed with the learning code; its one live check (an `auto` entry is never
  a fact) moved to `SavedAiAnswersAreNotFacts`. The two tests that expected `review = 'pending'` now expect it empty.
- `finder/test/ui.test.js`: the two review-list tests replaced by one: only your own edit reaches the bank.
- `finder/test/people.test.js`: `GET /api/review` now expects 404.
- `smart-filler/test/acceptance-20261124-injection-skip-invent-answers.test.js`: the invented answer is looked for in
  the dashboard's application details, source `ai`, instead of on the review list.
- `filler/test-harness/e2e-batch.js`: no longer expects `review = 'pending'`.

Other:
- Added `CleanupBackup` to `server/test_server.py` (backup holds the removed rows; a failed backup removes nothing).
- `server/test_real_ai.py` opened the owner's real database through `store.connect`, so running it on this branch would
  have run the cleanup before the owner merged. It now opens it without upgrading; it still checks and records the same
  spending. It was not run before this fix.
- Two comments changed in `filler/content.js` and `filler/lib/match.js`: they described the review list. No behaviour change.
- Failing on unchanged `origin/main` too, not caused by this item and not fixed here: `test_repair`
  `test_no_authorized_answer_does_not_call_model`; filler `test_ac3_hand_picked_value_is_saved`; smart-filler
  `test_ac3_postings_list_has_2_or_3_workday_postings` (main lists 4).
- smart-filler `test_ac13_auto_submit_rules_and_ai_safety_checks_are_unchanged` (20261123-workday-real-url-tests) fails on
  any branch that edits `server.py` or `ai.py`. It passes again once the branch is merged.
- Size: 17 code, doc and old test files against about 14 budgeted, because of `test_real_ai.py`, two comment-only files
  and the two tests outside the spec. About 160 lines added and 246 removed there, plus the new acceptance tests.

## Progress
- 2026-12-16 18:25 Plan committed. Waiting for the owner's approval (risk: high)
- 2026-12-16 18:18 Owner approved the plan in chat ("Approve"), including the two test edits the spec doesn't name
- 2026-12-16 Acceptance tests committed and locked (63ec807)
- 2026-12-17 Implemented (e68468a). finder 168/168, server files pass except the one test that fails on main
- 2026-12-17 AC-5 on a copy of the real database: 718 before, 299 after the first start, 299 after the second, kept rows
  identical, backup holds 718. Real database untouched (718, user_version 0)
- 2026-12-17 Live Workday test could not start: the Gmail token is refused (HTTP 400). Needs the owner
- 2026-12-17 `server/test_real_ai.py`: 5 of 5 pass; real database still 718 entries, user_version 0
- 2026-12-17 smart-filler `npm test`: 263 pass, 2 fail (the two under Divergences). `e2e-batch.js`: 49 of 52, the same 3
  checks fail on unchanged `origin/main`
- 2026-12-17 Live Workday run 2026-12-17T16-26-24-532Z, branch server on the copy, no `--submit`: `ℹ pass 6 ℹ fail 2 ℹ
  skipped 5`. Acxiom and Flexera reached Review; Highmark Health "no longer open" (and its sign-in, on hold); Summit
  Racing stopped for school dates. The same four results as the runs of 2026-12-09 and 2026-12-10, before this change. Bank
  count before and after: real 718/718, copy 299/299, with 7 AI calls made on the copy. So AC-9's `ℹ fail 0` is not met
- 2026-12-17 Verify round 1: FAIL (AC-9 only: live run has 2 failures and test_repair fails, all the same on main; AC-1 to AC-8 pass)
- 2026-12-17 Simplifier: nothing to change. Waiting for the owner's decision on AC-9
- 2026-12-17 Owner accepted AC-9 as a known failure ("Accept, open the PR"). Closing out
