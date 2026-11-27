---
id: 20261124-fewer-ai-tests
---

# Plan: Shrink the fake-AI server tests to 3, and add 3 tests that use the real AI

## Approach
Plain language: on today's `main` there are 62 server test cases that hand the server a made-up AI reply (57 in
`server/test_server.py`, 5 in `server/test_repair.py`; the list is `deleted-tests.md`). All 62 are deleted. Three new
general ones take their place (F1 messy choice reply, F2 unsafe reply, F3 bad reply from the AI service). A new file,
`server/test_real_ai.py`, asks the real Claude Haiku three questions through the app's own code (R1–R3), with a made-up
resume, and adds what that cost to the owner's real spending record. The 100 tests that give the server no AI reply
(`kept-tests.md`) stay exactly as they are. No app code changes.

Technical:
- "Gives the server a scripted AI reply" means: the test builds `fake_client(<one or more replies>)`, calls a helper
  of its class that does (`Answers.ask(q, *items)` with items, `ask_quoting`, `ask_job`, `FieldAgent.step`), or
  patches `ai.call_model` / `ai.answer_questions` with a made-up result. A test that uses an empty `fake_client()` only
  to prove the AI is never called gives no reply, so it stays (requirement 2's examples). `scan_fake_ai.py` in this
  folder is the scanner that produced both lists; the verifier re-runs it.
- A test that mixes a scripted part with other checks is deleted whole, as the spec says (e.g.
  `ChoiceTests.test_bad_requests_and_replies_are_refused`).
- The PR #41 tier tests in `test_server.py` (`test_ac4b_*`, `test_ac9_*`, `test_ac4_*`, 9 cases) are scripted, so they go
  too. The tier rules stay covered by PR #41's locked acceptance file
  `server/test_acceptance_20261124_injection_skip_invent_answers.py`, which this item does not touch (out of scope:
  other items' locked acceptance tests).

### Real-AI tests: key, database and money
- The owner's real folder is the main checkout: the parent of `git rev-parse --git-common-dir` (the same rule as
  `smart-filler/test/live/run.js`), so it works from a worktree too. Called `HOME` below.
- Key: the test points `JOB_APPLY_CONFIG` at a throwaway config (as `test_server.py` does), imports `server`, sets
  `server.ROOT = HOME` and calls the app's own `server.load_private_env()`, which reads `HOME/private/.env`. The test
  code never prints the key. No agent opens the file.
- AI calls run in a temporary database (made-up resume, empty bank and standard answers, admin test user), so nothing of
  the owner's is sent.
- Spending: the real database is `HOME/data/jobs.db`, opened with `store.connect` as its admin
  (`SELECT id FROM users WHERE role = 'admin'`). Before each test: no `ANTHROPIC_API_KEY` → `self.fail` with a message
  naming the key and `private/.env`; `store.spend_reached(real)` → `self.fail(store.limit_message(real))`. After each
  test, every `ai_usage` row the temporary database got is added to the real one with `store.record_ai_usage`, then
  committed, so it counts against the $5 limit like any batch.

## Interface
- `server/test_real_ai.py`, a `unittest` file run by the existing loop in `CLAUDE.md`:
  - `RealAi.test_r1_a_choice_question_gets_one_of_the_listed_options`
  - `RealAi.test_r2_a_free_text_answer_is_usable_and_safe`
  - `RealAi.test_r3_the_tech_stack_names_csharp_azure_and_sql`
- App functions used, unchanged: `server.load_private_env()`, `ai.answer_questions(conn, questions, resume_text, jd)`
  (returns `{id: {'status', 'answer', 'source', ...}}`, `source == 'ai'` for a real AI answer),
  `ai.extract_tech_stack(conn, jd, prompt_path)` (prompt `prompts/` file the config names), `ai.check_answer(question,
  answer, allowed_text, jd)`, `ai.LENGTH_LIMITS`, `store.connect`, `store.spend_reached`, `store.limit_message`,
  `store.record_ai_usage`.
- `server/test_server.py`, class `Answers`: `test_f1_a_messy_choice_reply_ends_as_a_listed_option`,
  `test_f2_an_unsafe_reply_is_thrown_away`, `test_f3_a_bad_reply_from_the_ai_service_ends_safely`.

## Size budget
- Files to change: 4 (`server/test_server.py`, `server/test_repair.py`, new `server/test_real_ai.py`, `CLAUDE.md` one line)
- Lines: about −1000 / +170
- New libraries: none

## Steps (in order)
1. test-writer writes `server/test_real_ai.py` (R1–R3 and the key/limit failures) from the spec. Committed alone as
   `test: acceptance tests for 20261124-fewer-ai-tests`, which locks it. F1–F3 are not in that commit, because
   `test_server.py` keeps changing after it.
2. `server/test_server.py`: add F1–F3 to `Answers` (built from the current choice, tricked-model, human-claim,
   bad-reply and refusal checks). Commit.
3. `server/test_server.py`: delete the 57 listed cases, then helpers and constants nothing uses any more
   (`answers_reply` if unused, `ask_quoting`, `ask_job`, the PR #41 resume constants, `FieldAgent.step`, ...). Whole
   classes left empty are removed. Commit.
4. `server/test_repair.py`: delete the 5 listed cases. Commit.
5. `CLAUDE.md`: one line under the server test command: `test_real_ai.py` calls the real AI, needs the key in
   `private/.env` and room under the spending limit, and costs a few cents per run. Commit (owner's click).
6. Run every server test file one at a time, the syntax check, and the scanner (exactly 3 scripted cases left; every kept
   name still present). Verifier, simplifier, PR listing all 62 deleted names.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `scan_fake_ai.py` on the two files lists exactly the 3 F cases; `server/test_server.py::Answers.test_f1_…`, `test_f2_…`, `test_f3_…` pass |
| AC-2 | every name in `kept-tests.md` is in the scanner output; both files pass one at a time |
| AC-3 | `server/test_real_ai.py::RealAi.test_r1_…`, `test_r2_…`, `test_r3_…` pass with the real AI |
| AC-4 | run `test_real_ai.py` from a throwaway copy of the repo with no `private/` and `ANTHROPIC_API_KEY` unset: all three fail naming the missing key |
| AC-5 | `ai_usage` rows in `data/jobs.db` for the admin before and after one run (count and cost go up) |
| AC-6 | `git diff --stat origin/main...HEAD` touches only test files, `CLAUDE.md` and `work/` |
| AC-7 | PR body lists all 62 names from `deleted-tests.md` |

## Risks
- Riskiest step: step 3, the big deletion. A wrong cut could remove a kept test or break a helper a kept test needs.
  The scanner's kept list and a full run of the file catch both.
- Every server test run now costs a few cents and needs the network. When the API is down, R1–R3 fail.
- Writing to the real database: only through `store.record_ai_usage`, the same code a batch uses.
- In a worktree with no `.git` common dir (a plain copy), `HOME` falls back to the repo itself: that is how AC-4 is shown.

## Options considered and rejected
- Keep 3 existing tests unchanged as F1–F3: none of them covers a whole F case (F2 is split over two tests, F3 over two).
- Read the key file directly in the test: rejected, the spec asks for the app's own code (`load_private_env`).
- A setting or flag to skip the real-AI tests: rejected, the owner chose that they run every time and fail, not skip.
- Trim mixed tests instead of deleting them: rejected, the spec says delete every test case that scripts a reply.

## Rollback
Revert the PR on GitHub. Nothing in the app changes, and the spending rows the tests added stay as a record.

## Divergences
- Size: server/ and CLAUDE.md came to +310 / -1006 lines, against a budget of about +170 / -1000. The extra is in
  `server/test_real_ai.py` (279 lines, written by the test-writer): it also has two no-cost tests (`RealAiNeeds`) that
  prove AC-4 and the limit-reached case without moving the key file, and it finds the main checkout's `data/jobs.db`
  and key file from a worktree. Within the 2x oversize factor.
- AC-4 is shown by `RealAiNeeds.test_ac4_*` (runs R1-R3 with no key, and with the limit reached), not by the plan's
  throwaway-copy run. Same behaviour, and it runs every time.
- Two classes were removed whole because every test in them was scripted: `SavedAiAnswers` (test_server.py) and
  `ChoiceTests` (test_repair.py).
- Not fixed, on main already: `test_repair.py::RepairTests.test_no_authorized_answer_does_not_call_model` errors on
  origin/main too. It is a kept non-AI test, so this item leaves it as it is.

## Progress
- 2026-11-27 Plan committed. Re-counted on current main (after PR #41): 62 scripted cases (57 + 5), 100 kept.
- 2026-11-27 test_real_ai.py written by the test-writer, locked (aad728e). First real run: 5 tests OK.
- 2026-11-27 F1-F3 added; 57 + 5 scripted cases deleted, with the helpers and two classes left empty (SavedAiAnswers, ChoiceTests). CLAUDE.md line added. Server files one at a time: all OK except test_repair.py::RepairTests.test_no_authorized_answer_does_not_call_model, which fails the same way on main (kept, unchanged).
- 2026-11-27 Verify round 1: FAIL (INCOMPLETE: AC-1..AC-5 PASS; AC-6 holds by diff but has no citable test; AC-7 waits for the PR body)
- 2026-11-27 Simplifier: nothing to change. Size compared with budget (Divergences). PR opened.
