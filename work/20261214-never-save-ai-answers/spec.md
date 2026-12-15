---
id: 20261214-never-save-ai-answers
risk: high                # deletes answer bank entries and changes how AI answers are handled
areas:
  - server/server.py
  - server/ai.py
  - server/store.py
  - server/test_server.py
  - finder/src/ui.js
  - finder/src/ui.html
  - finder/test/ui.test.js
  - finder/test/people.test.js
  - README.md
  - CLAUDE.md
  - docs/no-stop-filler.md
---

# Spec: Never save AI answers to the answer bank

## Summary
Today the server puts the AI's multiple-choice answers into your answer bank by itself, and the dashboard asks you to
approve them. After this change, nothing the AI writes ever goes into the answer bank: the auto-save is removed, the
"AI answers to review" list is removed, and the 419 entries that came from the AI (151 it saved by itself, 268 approved from the review list) are deleted. You still see
every AI answer in each application's answers, and anything you type there yourself is saved as yours.

## Requirements
1. The server never writes an AI answer (source `ai`, `ai_generic` or `default`) to the answer bank. The "learning"
   step after `/answer` (`ai.learned_entries` → `store.upsert_bank`, `server/server.py:467-471`) is removed.
2. The dashboard has no "AI answers to review" section, no review count, and no Approve, Save my correction or Reject
   buttons. The `/api/review` routes are removed (they answer 404).
3. On the next server start, two kinds of answer bank entries are deleted, for every user, and no other entry is
   touched. This runs once per database. Owner's OK for both, chat 2026-12-14:
   - every entry marked `auto: true` (saved by the AI by itself): 151 today;
   - every entry made by the review list's Approve or Save my correction (id starting `reviewed_`): 268 today, 264 of
     them approved within one hour on 2026-12-06. Owner: "Delete them too".
4. AI answers stay in each application's answer log with their source (`ai`, `ai_generic`, `default`), shown on the
   job's details as today.
5. Editing an answer on a job's details (`editAnswer`) still saves your text to the bank as your own answer, even when
   it is the same as the AI's words (owner's choice, 2026-12-14).
6. The extension keeps not saving AI-filled values on Next/Submit unless you changed them
   (`filler/content.js` `saveItems`, unchanged). No other filler writes AI answers to the bank.
7. Tier rules, AI safety checks and Auto Submit are otherwise unchanged: the AI answers tier 3 questions as before, and
   an Auto Submit application with an AI answer is still sent.
8. CLAUDE.md, README.md and docs/no-stop-filler.md are rewritten so no rule mentions the review list, approval into the
   bank, or the bank "learning" AI answers.

## Design
Plain language: remove the code that saves AI answers and the screen that approves them, then clean out what was
already saved.

- **Server.** Delete the learning block in `server/server.py` (`/answer` route) and `learned_entries`, `learnable`,
  `LEARNED_SOURCES` in `server/ai.py` if nothing else uses them. Keep the `auto` skip in `facts_from_bank` and in
  `filler/lib/match.js` / `recovery.js` as a guard: harmless, and safe if an old extension sends one.
- **Cleanup.** A one-time step in the server's startup migration (`server/store.py`, next to the other schema
  steps): `DELETE FROM answer_bank WHERE json_extract(data, '$.auto') = 1 OR id LIKE 'reviewed\_%' ESCAPE '\'`, recorded so
  it runs once. It logs how many
  rows it removed.
- **Dashboard.** Remove the review panel from `finder/src/ui.html` (section, `loadReview`, the count in the summary),
  and `pendingAnswers`, `reviewAnswer`, `saveToBank` (if `editAnswer` doesn't use it) and the two `/api/review` routes
  from `finder/src/ui.js`. `pendingReview` leaves the summary. The `review` column in `application_answers` stays,
  unused, so old data is kept.
- **Tests.** Old tests that check learning or the review list (`server/test_server.py` around lines 437-454,
  `finder/test/ui.test.js` around 327-357, `finder/test/people.test.js` 74 and 89) test removed behaviour. The
  builder replaces them with tests of the new behaviour and records each one under *Divergences* (see Flagged
  concerns).

## Acceptance criteria
- AC-1: When the server answers a form's questions with the AI (any source: `ai`, `ai_generic`, `default`), the answer
  bank has exactly the same entries afterwards as before.
- AC-2: When I open the dashboard, there is no "AI answers to review" section and no Approve, Save my correction or
  Reject button anywhere on it.
- AC-3: `GET /api/review` and `POST /api/review` return 404.
- AC-4: Given a database with entries marked `auto: true`, entries with ids starting `reviewed_`, and other entries,
  after the server starts no `auto` or `reviewed_` entry is left and every other entry is unchanged (same ids,
  questions, answers). Starting the server again removes nothing more, even if a new entry's id starts `reviewed_`.
- AC-5: On the owner's real database copy, after the first start: `SELECT COUNT(*) FROM answer_bank WHERE
  json_extract(data,'$.auto')=1 OR id LIKE 'reviewed_%'` is 0 and the bank has 299 entries (718 − 151 − 268),
  provided no entries were added in between; the builder records the before and after counts.
- AC-6: When I open a job's details, its AI answers are still listed with their source, and saving an edit to one puts
  my text in the bank as a normal entry (not `auto`), including when the text equals the AI's answer.
- AC-7: On a form with an AI-filled field I didn't change, clicking Next or Submit in the extension adds nothing to
  the bank for that field (existing behaviour, re-checked).
- AC-8: `grep -niE "review list|AI answers to review|approve.*(AI|bank)|unapproved" CLAUDE.md README.md
  docs/no-stop-filler.md` finds no rule saying AI answers wait for approval or go into the bank; CLAUDE.md's tier rule
  says AI answers are never saved to the answer bank.
- AC-9: `npm run test:workday-live` in `smart-filler/` ends with `ℹ fail 0`, and every other test suite in the
  touched parts passes (finder, server files one by one, `match-tests.js`).

## Real-world check
- Real input: the owner's real database (`data/jobs.db`) for the cleanup count (AC-5); the builder backs it up first.
- End-to-end check: the dashboard opened in a browser shows no review section (AC-2); the live Workday run
  (`npm run test:workday-live`) fills real postings to Review and the bank count is unchanged afterwards apart from
  answers the run's own non-AI steps save.
- Live check after merge: none needed.

## Policies applied
None (this project has no policy skills). Rules checked: CLAUDE.md *Answers by tier* and *Don't change the AI safety
checks*; README.md 119, 140, 152, 153, 155, 242; docs/no-stop-filler.md 100-101, 198, 200.

## Flagged concerns
1. **Overrides written rules (owner's words, chat 2026-12-14: "Never, even on Approve").** CLAUDE.md's tier rule
   ("the answer waits on the review list", "never saved to the answer bank without the owner's approval"), README.md
   119 (approve or correct AI answers into the bank) and docs/no-stop-filler.md "Learning: answers go into the answer
   bank automatically". All are rewritten in the build PR.
2. **Touches AI answer handling.** CLAUDE.md says changes to the AI safety checks need the owner's OK. The safety
   checks themselves don't change; only saving and the review step go. Flagged as required.
3. **Deletes answer bank entries.** CLAUDE.md: "Never delete answer bank entries unless asked." The owner asked (chat
   2026-12-14) for the 151 `auto` entries and the 268 `reviewed_` entries ("Delete them too").
4. **Corrections go too.** Up to 5 of the 268 `reviewed_` entries came from "Save my correction", so their words may be
   the owner's. The owner chose to delete all 268. An approval that updated an entry the owner made earlier (not a
   `reviewed_` id) is not undone: the entry stays with its current answer.
5. **Old tests of removed behaviour.** CLAUDE.md: "Never delete, skip or loosen a test to get green." The tests of
   learning and of the review list check behaviour the owner removed, so they are replaced, not loosened. The builder
   lists each one under *Divergences*.

## Risk
High: it deletes rows from the answer bank (419 today) and changes how AI answers are handled across every filler.
Undo: the builder backs up `data/jobs.db` before the first start; the code change is a plain revert.

## Out of scope
- The per-job AI answer cache (`ai_answers`).
- How the AI picks or writes answers, and the tier rules themselves.
- The `review` column in `application_answers` (kept, unused).
