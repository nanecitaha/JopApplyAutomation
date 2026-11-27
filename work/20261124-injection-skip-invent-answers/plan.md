---
id: 20261124-injection-skip-invent-answers   # same as the intent
---

# Plan: Skip prompt-injection questions, invent safe answers, and set the start date by rule

## Approach
Risk is high, so this plan waits for the owner's approval before any test or code is written.
1. A question with AI-aimed text is skipped (blank, logged, application continues) instead of stopping.
2. A question with no bank answer is answered by the AI only if it is not on the restricted list. Restricted ones stay NeedsHuman.
3. The start date becomes the 4th Monday strictly after the application date. Today the code gives the 3rd (`start_monday`, server/ai.py:578, `today + (21 - weekday)`).
4. CLAUDE.md "never invent" line is rewritten.

## Correction to the intent and spec (merged in PR #28)
The worked example is wrong. 24 Nov 2026 is a Tuesday, not a Monday, and 22 Dec is not the 4th Monday after it.
Correct values, checked against the calendar:
- Mon 23 Nov 2026 → **21 Dec 2026**
- Tue 24 Nov 2026 → 21 Dec 2026
- Wed 25 Nov 2026 → 21 Dec 2026
- Mon 30 Nov 2026 → 28 Dec 2026 (the application date itself never counts)

AC-5 in spec.md uses the wrong example. It needs a spec amendment PR (owner approves) before tests are written.

## Interface
Server (`server/ai.py`, `answer_questions(conn, questions, resume_text, jd, job_url)` returns `{id: {status, answer, reason, source?, basis?}}`):
- `status: 'skipped'`, `answer: ''`, a `reason`: the question or one of its options has text aimed at an AI (`AI_CHECK`,
  `INJECTION`, `BOT_CHECK`). Never sent to the AI. The other questions are still answered. (Done on the branch.)
- Tier 1, ID numbers (`ID_NUMBER`, new: SSN, passport, national ID, tax ID, bank account, routing and account numbers,
  credit card, a driver's license number): `status: 'restricted'`, empty answer. Never sent to the AI.
- Tier 2 and "own words" (`SENSITIVE_TOPICS`, new list of `(pattern, source)` replacing `PERSONAL_TOPICS` and the branch's
  `RESTRICTED_TOPIC`): veteran status, legal status and citizenship, criminal history, dates of employment, degrees,
  school names, date of birth, work authorization, sponsorship, notice period, non-compete and non-solicitation,
  government employment, relatives, board seats and conflicts of interest, and (own words) whether the owner is 18 or
  older / age. Sources: Standard answers, the owner's saved bank answers (never the AI's own `auto` ones) and the resume;
  age uses Standard answers and the bank only; degree, school and job dates use the resume, which is always sent.
  - Nothing written covers the topic: `status: 'needs_standard'`, empty answer, and the AI is not called.
  - Covered: the AI is asked. Its reply must carry `basis`: at least three words in a row copied from the Standard
    answers, the resume or the bank facts. No basis, or one not found there: `status: 'unknown'`, empty answer. No second
    try, no generic default. An accepted answer has `source: 'ai'` and `basis`.
  - Citizenship (Req 3): an answer that claims citizenship or permanent residency is kept when its `basis` itself states
    citizenship or permanent residency; otherwise it is thrown away as before (`CLAIMS_MORE`).
  - Bank answers on these topics (and on DOB and demographics) are now sent to the AI as applicant facts. Only ID
    numbers and clearance stay out (`facts_from_bank`).
- Tier 3, everything else (mother's maiden name, pay with no written position, gender, race/ethnicity, disability,
  orientation, pronouns, any ordinary question): the existing ladder (AI, second try, fixed default), `source` `ai`,
  `ai_generic` or `default`, which the review list already marks pending (`store.AI_SOURCES`). Nothing is written to
  the bank (`learnable` already refuses demographic, pay and personal questions).
  - Gender, race, Hispanic/Latino and disability: the saved EEO answer (`settings.eeo_fallbacks`) is used first, with
    `source: 'eeo'`. With none, the question goes to the AI (tier 3). No built-in answer any more: `EEO_DEFAULTS` is
    removed and `store.DEFAULT_SETTINGS['eeo_fallbacks']` becomes `{}`.
  - Veteran: the saved EEO answer first; with none, tier 2 (above). The decline option is no longer picked by itself.
  - Pay: a written position (Standard answers or bank) is applied as today (`must_be_stated`); with none, tier 3.
- Start date: `start_monday(today)` returns the 4th Monday strictly after the date (done on the branch).
- `classify_question` and the Workday repair paths keep their stricter rules (see Divergences).

Extension (`filler/content.js`, `filler/panel/panel.js`):
- `scan`: no blocker carries `aiCheck`. Text aimed at an AI (a field, a hidden field, the page) adds a `level: 'warn'`
  note only.
- `fill`: a field whose question or options match `AI_CHECK` gets `status: 'skipped'` with a `reason`, and stays empty.
  The field agent meeting an AI check also gives `skipped`.
- `formState` rows carry `skipped: true` for those fields; `autoBlockReason` does not count a skipped required field as
  a required question with no answer. `AiCheckStop` and every AI-check stop in the panel are removed.

Smart Filler (`smart-filler/src/engine.js`, `agent.js`; copied to `filler/workday/engine/` by `filler/workday/sync-engine.mjs`):
- `fillApplication`: a field matching `AI_CHECK` is not filled and gets a row `{status: 'skipped', reason}` in
  `result.pages[].fields`; an AI answer with status `skipped` (or the old `ai_check`) does the same; page text aimed at
  an AI is logged only. A skipped required field is not a `required_empty` blocker, so it never makes `needs_human`.
- The "identity question with nothing saved is never guessed" leave (engine.js ~1041) is removed: the server decides
  the tier.
- `AI_CHECK_SOURCE` stays identical in `server/ai.py`, `filler/lib/match.js` and `smart-filler/src/engine.js`.

Auto Submit (Req 7): no new hold. The extension already submits with AI answers in place (`autoBlockReason` holds only
on a blocker, a failed resume, an ID field or a blank required field), and AI answers go on the review list with source
`ai`. Required questions left blank under tier 1, tier 2 or own words still hold the job (NeedsHuman).

## Size budget
- Files: server/ai.py, server/store.py, filler/content.js, filler/panel/panel.js, smart-filler/src/engine.js,
  smart-filler/src/agent.js, the synced copies in filler/workday/engine/, and tests.
- Lines (code, not tests): ~250 added, ~150 removed.
- New libraries: none.

## Steps (in order)
1. Spec amendment for the wrong AC-5 example (done, PR #29).
2. Tests first (test-writer): AC-1 to AC-8 (done, 4bb18b8). Resume: correct the two owner-approved tests (mother's maiden
   name is tier 3; Smart Filler AC-1/AC-2 on a plain non-Workday mock form) and add AC-4b, AC-9, AC-10, AC-11.
3. server/ai.py and store.py: tiers as in Interface.
4. Extension: skip instead of stop; skipped required fields don't hold Auto.
5. Smart Filler: skip instead of stop; remove the identity leave; sync the Workday engine copy.
6. Existing tests that assert the old stop (owner-approved, 2026-11-24): smart-filler/test/filler-ai-check.test.js,
   filler-agent.test.js, server/test_server.py.
7. Tests for every part changed, syntax check, `npm run test:workday-live` (never `--submit`), verifier, PR.

## Tests that prove it
| Criterion | Test |
|---|---|
| AC-1, AC-2 | server test + extension and Smart Filler test with the BANANA trap question |
| AC-3, AC-4, AC-4b, AC-4c | server tests: "How did you hear?" and mother's maiden name get an AI answer; ID numbers and uncovered tier 2 topics are never answered; a covered tier 2 topic is answered from the saved words |
| AC-9 | server tests, one per topic group |
| AC-10 | Auto Submit with an invented required answer is submitted on a mock form; the answer is on the review list as `ai` |
| AC-11 | test reading README.md and docs/no-stop-filler.md |
| AC-5 | server test: Mon 23 Nov → 21 Dec; Wed 25 Nov → 21 Dec (after the amendment) |
| AC-6 | test comparing the three word lists |
| AC-7 | test reading CLAUDE.md |
| AC-8 | test: invented answer is never written to answer_bank without approval |

## Risks
- Riskiest step: step 3. It changes what is submitted. A wrong restricted list lets a legal question get an invented answer.
- What could break: applications that used to stop now continue with a blank field.

## Options considered and rejected
- Keep the stop and only add the invent rule: rejected, the owner asked for skip.
- Let the AI decide the start date: rejected, the rule is now in code.

## Rollback
Revert the PR on GitHub. Submissions made while it was live cannot be recalled.

## Divergences
- Owner approved (chat, 2026-11-24): replace the stop everywhere (extension, Smart Filler, Workday engine), and update
  the existing tests that assert the old stop. The Workday field agent and the extension/Smart Filler code are NOT yet
  changed (see Progress). Server answer path is changed.
- Owner rule (chat, 2026-11-24): restricted questions use a saved answer only if it matches an offered option. Spec
  amended in PR #30. The built-in veteran "No" default was removed from `server/store.py` (not a saved answer).
- start_monday keeps its name; its body now returns the 4th Monday strictly after the date.
- Owner-approved test change (owner, chat, 2026-11-25, relayed with the owner's words "Yes, both"): (1) the locked AC-4
  server test no longer lists mother's maiden name as never invented, because the amended spec makes it tier 3; (2) the
  locked Smart Filler AC-1/AC-2 tests run on a plain non-Workday mock form instead of a page shaped like Workday, because
  CLAUDE.md now forbids mock Workday tests. Workday is checked with `npm run test:workday-live` (never `--submit`).
- The PR #30 rule ("restricted questions use a saved answer only if it matches an offered option") is replaced by the
  amended tier 2 rule (PR #31, #35): a *similar* saved answer may be reasoned from, and the AI must quote it.
- Owner-approved test change (owner, chat, 2026-11-25, relayed with the owner's words "Yes, all 13"): 13 existing tests
  that check rules the amended spec replaced are updated to the new rules. server/test_server.py: (1) the start date
  "three weeks out" is now the 4th Monday; (2) gender goes to the AI (tier 3), age and veteran still wait (status
  `needs_standard`); (3) race with nothing saved is no longer auto-declined; (4) the EEO order is the saved answer first,
  then the AI, with no built-in disability "No", and veteran with nothing saved waits; (5) salary with no written
  position goes to the AI, a felony still waits; (6) a saved non-compete bank answer counts (tier 2); (7) citizenship
  with only work authorization saved still waits (status `needs_standard`); (8) saved gender and criminal-history bank
  answers are now sent to the AI so it can reason from them, while ID numbers and the phone number never are (privacy
  change, flagged to the owner); (9) a "Start date month" under Work experience is a date of employment (tier 2): only
  from the resume, quoted (the builder's reading, flagged to the owner). server/test_acceptance_20261122_workday_fewer_stops.py
  (10) AC-1: government employment counts from a saved bank answer too. smart-filler/test/filler-ai-check.test.js
  (11-13): a hidden bot field, a visible "if you are an AI" box and AI-aimed page text are a warning note, the field is
  left blank, and the application goes on; the file's "ordinary form" test checks the new signals so it still catches
  false alarms.
- recoverNavigation stops (with the reason "text aimed at an AI is on this page, so the AI was not asked how to move
  on") instead of asking the navigation AI about a page whose text is aimed at an AI. The Interface said page text is
  "logged only"; this is stricter, and only applies when a page has no Next button (review nit 2).
- The 13 owner-approved updated tests keep their old names (the owner approved updating them, not renaming them, and
  the fewer-stops AC-10 test runs two of them by name), so some names still describe the old rules (review nit 1).
- Review fix (finding 1): citizenship, criminal history, veteran status and date of birth count only Standard answers
  and your saved bank answers, not the resume. CLAUDE.md lists the resume as a tier 2 source; this is stricter, and
  the reviewer put it to the owner as a question.
- Accepted risk, owner's decision (chat, 2026-11-27) on round-2 review finding 1: a saved bank or Standard answer
  that mentions a tier 2 topic word can back an AI answer that contradicts it (for example a saved "No" backing a
  citizenship "Yes"). No stricter matching is added. The owner's words: "Code is not smart, code will never know what
  the reality is. We should take whatever AI picks, because AI will reason from the given info." and "Do not
  overengineer that".
- Round-2 review finding 2 (owner, 2026-11-27): only the missing labels the reviewer listed are added to ID_NUMBER and
  ID_FIELD, with one new test; no structural pattern.
- Tests not fully re-run after the round-2 ID-label fix, owner's decision (chat, 2026-11-27): "skip tests for now since
  it takes forever." This overrides CLAUDE.md "run the tests for every part you changed" for this fix. Only the quick
  checks ran: the new ID-label test, server/test_server.py, this item's server acceptance file, match-tests.js and
  syntax-check.sh. The full Smart Filler suite (last run 327/327 before this fix), the accounts suite, the verifier and
  the evidence check were not re-run after it.
- Kept stricter than the README on purpose (spec Design puts the tiers in server/ai.py only): the extension and Smart
  Filler still treat date of birth as an ID field (never filled, holds Auto), and the Workday repair paths
  (`classify_question`, recovery.js) keep their identity/strict groups. Both only stop more often, never invent more.

- Size: budget ~250 lines added, ~150 removed in code. Actual (git diff --shortstat origin/main...HEAD, code only, not
  tests, fixtures, work/ or the generated Workday engine copy): 6 files, 188 added, 160 removed. The generated copy
  filler/workday/engine/engine.js adds 41/23. Whole branch with tests and docs: 17 files, 1380 added, 239 removed.
- The live Workday check (`npm run test:workday-live`) was not run: the command is only on the unmerged branch
  work/20261123-workday-real-url-tests. It is owed once that branch is merged.
- The end-to-end batch check of work/20261123-e2e-checks-stale needs its fake AI to quote a basis for its School and
  College questions (tier 2 school names); hand-over note left for that builder.

## Review fixes, round 1 (ai-review on PR #41, 2026-11-26)
Important 1, tier 2 accepted unrelated words ("Data Analyst, Citizens Bank" for "Are you a U.S. citizen?"; a "B.S. in
Criminal Justice" line for a felony question):
- Citizenship and legal status, criminal history, veteran status and date of birth count only your Standard answers and
  your own saved bank answers (source 'own' in PERSONAL_TOPICS), never the resume. The coverage check and the quote
  both use only that text. Degrees, schools, job dates and years of experience keep the resume; the work topics keep
  Standard answers, the bank and the resume.
- For every tier 2 topic answered from what you wrote ('any' and 'own'), the quoted basis must come from one line of
  Standard answers, one saved bank answer, or (for 'any') one resume line that is itself about one of the question's
  topics (matches the topic's pattern). New helper: `basis_on_topic(question, basis, standard, facts, resume)`.
- A work-status answer claiming citizenship or permanent residency needs a basis that states it, word-bounded
  (`\bcitizen(ship)?\b`, not "Citizens Bank").
Important 2, tier 1 missed SIN, National Insurance, IBAN, Aadhaar and generic ID numbers:
- `ID_NUMBER` (server) and `ID_FIELD` (extension, which Smart Filler also uses through `M.SENSITIVE`) add: social
  insurance, national insurance, SIN, NIN, IBAN, Aadhaar (Aadhar), sort code, "ID number" / "ID no." / "ID #",
  identification number, personal ID / identity number.
Nits: (3) the panel's skipped exemption matches the field itself (frame and field id), not the question text; (2)
recoverNavigation's stop on AI-aimed page text and (1) the kept test names go under Divergences; (4) verification.md
gets an Owner-approved line for the 4 tests changed in commit 20c7339.
Tests first: new tests (not edits to locked tests) for both findings, committed before the fix.

## Progress
- 2026-11-24 Plan written. Stopped for owner approval (risk high). Found wrong worked example in intent/spec (see Correction above).
- 2026-11-24 Acceptance tests locked (commit 4bb18b8). Server acceptance file: 11 of 11 OK.
- 2026-11-24 Server answer path changed: skip, restricted, 4th Monday, store default. CLAUDE.md rewritten (AC-7). Server acceptance: OK.
- 2026-11-24 NOT DONE: existing tests to update (owner-approved): test_server.py Answers (9 fail: ai_check stop tests, EEO veteran, start-date 3rd->4th Monday, demographics KeyError 'source'), test_acceptance_20261122_workday_fewer_stops (1), test_repair (1 error). Baseline status of those three on main not yet confirmed.
- 2026-11-24 NOT DONE: extension (filler/), Smart Filler (smart-filler/src), Workday engine and field agent still stop on AI check.
- 2026-11-24 Existing server tests updated to the owner-approved behaviour (test_server.py: 9 expectations; test_acceptance_20261122_workday_fewer_stops now passes). test_server.py 146 OK; workday_fewer_stops 15 OK.
- 2026-11-24 test_repair.py has 1 error that also fails on clean main (pre-existing, unrelated: test_no_authorized_answer_does_not_call_model).
- 2026-11-24 Still NOT DONE: extension (filler/content.js, filler/panel/panel.js), Smart Filler (smart-filler/src/engine.js, recovery.js, agent.js), Workday engine (filler/workday/engine/*), and their JS tests (smart-filler/test/ai-check.test.js, filler-ai-check.test.js, filler-agent.test.js).

- 2026-11-25 Resumed: stuck (no commit for 24h; spec amended on main after the last commit: tiers, per-topic lists, Req 7-8, AC-9 to AC-11). Locked AC-4 test treats mother's maiden name as never invented; amended spec makes it tier 3. Asked the owner before changing it.
- 2026-11-25 Owner approved the two locked-test changes ("Yes, both"). Tests corrected and AC-4b, AC-4c, AC-9, AC-10, AC-11 added (commit 267c7f2): server 20 of 24 failing before the code, Node 5 of 5.
- 2026-11-25 Server tiers done (commit 39b0186): server acceptance 24 of 24 OK. 10 existing server tests check rules the amended spec replaced (identity, pay, bank-for-legal, start date 3 weeks); to be updated only with the owner's OK. test_repair's 1 error is pre-existing on main.
- 2026-11-25 Extension and Smart Filler skip built (commit e7ce1c4), Workday engine copy synced. Node acceptance 5 of 5; Smart Filler suite 322 of 325 (the 3 old AI-check stop tests in filler-ai-check.test.js); Finder 155/155; match checks 105/105. Asked the owner to approve updating 13 old-rule tests (10 server, 3 Smart Filler).
- 2026-11-25 `npm run test:workday-live` does not exist on main or this branch (it is built in work/20261123-workday-real-url-tests, not merged), so the live Workday check cannot run here.
- 2026-11-25 End-to-end batch check (filler/test-harness/e2e-batch.js and server/e2e_server.py from work/20261123-e2e-checks-stale, run in a throwaway worktree of this branch): 50 of 52 (9 of 52 on main, per that builder's note). The 2 failures are the School and College questions: tier 2 school names now need a quoted basis, and that harness's fake AI gives none. Hand-over note left in the shared notes folder.
- 2026-11-25 13 owner-approved test updates committed (bebfc6b); on main's code they fail where the rules changed. All server files OK except test_repair's 1 error, the same on origin/main. Smart Filler: full run 322/325 before the update (the 3 old AI-check tests, now 4/4); a second full run had 7 account-creator tests cancelled during a network outage, and that file passed 17/17 on its own. Verifier started.
- 2026-11-25 Verify round 1: PASS (all 17 criteria rows; evidence-check: all evidence holds up).
- 2026-11-25 Simplifier: one change (the saved EEO answer is looked up once, commit 430c26f). Server files re-run: all OK except test_repair (same on main); evidence-check: all evidence holds up. Screenshots in evidence/. Closed out: size, divergences, intent status done.
- 2026-11-25 PR opened: https://github.com/nanecitaha/JopApplyAutomation/pull/41 (CI is off; evidence-check run locally and pasted). Waiting for a separate reviewer and the owner.
- 2026-11-26 ai-review on PR #41: Not ready, 2 Important (tier 2 accepted unrelated words; tier 1 missed SIN, IBAN, Aadhaar, generic ID numbers). Review-fix plan written.
- 2026-11-26 Review-fix tests committed first (f92b137, 45808d3: 9 + 2 new tests, 10 failing before the fix), then the fix (dc3f4af). Server: every file OK (test_server 155) except test_repair's pre-existing error; match checks 105; tier1-id-numbers 2/2. Full Smart Filler suite running.
- 2026-11-26 Full Smart Filler suite after the review fix: 327/327 pass, 0 cancelled. Verifier round 2 started.
- 2026-11-26 Verify round 2: PASS (after review fixes; evidence-check: all evidence holds up).
- 2026-11-26 Review fixes: round 1
- 2026-11-27 Round-2 ai-review on PR #41: owner decided finding 1 is an accepted risk (no change) and finding 2 gets the missing ID labels plus one test.
- 2026-11-27 Round-2 fix: missing ID labels added to ID_NUMBER and ID_FIELD (test first). Quick checks only (owner): new test OK; test_server 156 OK; acceptance 24 OK; match checks 105; syntax-check exit 0.
- 2026-11-27 Review fixes: round 2
