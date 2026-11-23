---
id: 20261122-workday-fewer-stops
---

# Plan: Workday runs answer from your saved answers and instructions instead of stopping

## Approach
In plain language: the server keeps one gate per personal topic. Before any AI call it checks whether something you
wrote talks about that topic (Standard answers, your own saved answers, or the resume, depending on the topic). If
nothing does, the question is left for you with a message telling you to add it to Standard answers, as today. If
something does, the AI is asked to apply your words and to copy the words it relied on. The server checks those words
really are yours; an answer without them is thrown away. Work authorization and sponsorship get two more checks in the
Workday filler before anything goes on the page: the country check (a U.S. position never answers a question about
another country) and the claim check (each option is read for what it claims, and only the one option your stated
position fully supports may be chosen, and it must be the AI's own answer). Nothing on these topics is guessed, given a
default, saved to the bank by itself, or reused from an earlier AI answer.

Technical detail:
- `server/ai.py` replaces the blanket `PERSONAL_FACTS` → `needs_standard` branch with per-topic coverage
  (`PERSONAL_TOPICS`, `personal_covered`). Covered personal questions are sent with `"must_be_stated": true`, so the
  existing ladder already skips the second try and the generic defaults; they are also kept out of the "else No"
  rule, out of `learnable`, and out of the saved-answer reuse. The reply schema gets an optional `basis`; `quoted`
  checks it word for word (ignoring case and punctuation) against the resume, applicant facts and Standard answers that
  were sent. For work-authorization and sponsorship answers the server adds `stated`: the facts it can read plainly
  from your Standard answers (`stated_status`), which the Workday filler uses as your position in its claim check.
- The server also refuses, for every site, a work-status answer that claims citizenship, permanent residency or a
  green card, and a work-status question that names another country nothing you wrote names. Other sites have no claim
  or country check of their own, and until now the AI never answered these questions there.
- Workday engine: country check before asking, claim check after (`ctx.choose` + `vetChoiceClaims` with
  `statusFacts(bank, stated)`), `basis` carried into field rows and the audit, and the reason a required field was left
  empty put into the stop message.
- So the review list can show Workday answers at all (today a Workday run logs no answers there), the run's record
  (`filler_record.record_report`) writes its AI answers to the application's answer log, with the basis as the note,
  and `finish_application` keeps them when the panel sends no answers (it never does for Workday).

## Interface
Names the code will expose. Tests are written against these before the code exists.

Server, `server/ai.py` (`answer_questions(conn, questions, resume_text, jd='', job_url=None, style='', location_note='')`, signature unchanged):
- `ai.PERSONAL_TOPICS`: a list of `(regex, source)` pairs, `source` one of `'standard'` (Standard answers only),
  `'bank'` (Standard answers, or a saved bank answer that isn't `auto`), `'resume'` (always covered). Topics: work
  authorization (bank), sponsorship and visas (bank), notice period (bank), government employment (standard),
  relatives and personal relationships (standard), board seats and conflicts of interest (standard), non-compete and
  non-solicitation (standard), years of related or professional experience (resume). `ai.PERSONAL_FACTS` stays as the
  union of their patterns.
- `ai.personal_covered(text, standard, facts) -> bool`: every personal topic the question touches is covered, and a
  work-status question that names a country other than the United States is covered only if what you wrote names it.
- `ai.NOT_COVERED`: `"Nothing you've written covers this. Add your position on it to Standard answers on the dashboard."`
  The `reason` of every `needs_standard` result.
- `ai.quoted(basis, trusted_text) -> str | None`: the basis (stripped) when it has at least 3 words, at most 300
  characters, and its words appear in that order in `trusted_text` (lower case, punctuation ignored); else `None`.
- `ai.stated_status(standard_text) -> dict`: `{'work_authorized': 'yes'|'no', 'needs_sponsorship': 'yes'|'no'}`, each
  key present only when a sentence states it plainly (negation before the topic words, or after a colon or question
  mark following them: "Sponsorship: No"), the sentence names no country other than the United States, no other
  sentence says the opposite, and, for sponsorship, the sentence has no hedge (but, however, unless, until, except,
  after, expire, currently, OPT, CPT, H-1B, STEM, EAD). "I am authorized to work in the US and will not need
  sponsorship" → `{'work_authorized': 'yes', 'needs_sponsorship': 'no'}`.
- `ai.ANSWER_SCHEMA`: each reply item may have `"basis": string` (optional).
- Results from `answer_questions` for a personal question:
  - not covered: `{'status': 'needs_standard', 'answer': '', 'reason': ai.NOT_COVERED}`, never sent to the AI;
  - covered, answered, basis checks out: `{'status': 'answered', 'answer': <exact option or text>, 'reason': None, 'source': 'ai', 'basis': <quote>}`,
    plus `'stated': ai.stated_status(standard)` for work-authorization and sponsorship questions when it isn't empty;
  - covered, but unknown, no basis, a basis not found, or (work status) an answer naming citizenship, permanent
    residency, a green card, asylum or refugee status: `{'status': 'unknown', 'answer': '', 'reason': ...}`, after one AI call,
    with no second try, default or automatic "No".
- `ai.learnable(q, result)` is `False` for every personal question, so `/ai/answer` makes no `auto` bank entry for them.

Server, answer log (`server/filler_record.py`, `server/store.py`):
- `filler_record.record_report(conn, report, events, application_id)`: when `application_id` is given, every field in
  `report['pages'][*]['fields']` with `status` `'filled'` and `source` in `store.AI_SOURCES` (`ai`, `ai_generic`,
  `default`) is written to `application_answers` (question, kind, options, answer, source, required,
  `note = 'Based on: "<basis>"'` when the field has a basis, `review = 'pending'`), replacing that application's earlier
  rows. It reaches the dashboard's "AI answers to review" list (`GET /api/review`). Called by `POST /smart-fill/record`
  (Workday in your Chrome) and by `record_run` (Workday on the server).
- `store.finish_application(conn, application_id, outcome, reason, answers, ...)`: an empty or missing `answers` keeps
  the rows already logged for that application.

Workday engine (`smart-filler/src/`, copied to `filler/workday/engine/`):
- `recovery.statusFacts(bank, stated = {})`: the saved bank facts first (as today); a fact the bank lacks is taken from
  `stated` (`'yes'` or `'no'` only).
- `recovery.isWorkStatus(question) -> bool`: a work-authorization or sponsorship question (`STATUS_Q` or the
  authorization pattern `statusScope` already uses).
- `fillApplication(page, { ..., ai, choose, jobText, jobRegion })` (unchanged options). On a page's AI path:
  - a work-status field whose `statusScope` isn't ok is not sent to the AI; its row is
    `{ question, status: 'unknown', reason: 'Not answered: your answers are for the United States, and this needs a fact you have not given: <fact>', missing: [<fact>], required, kind, options }`;
  - an answer with status `needs_standard` gets the row reason `"Nothing you've written covers this: add your position on it to Standard answers on the dashboard."`;
  - an answered work-status field with options goes on the page only when `vetChoiceClaims(await choose(...), options, statusFacts(bank, answer.stated), question)`
    is ok and its label is the AI's answer; otherwise its row is `status: 'unknown'` with the reason;
  - an AI-filled row is `{ question, answer, source, status: 'filled', required, basis }` (`basis` only when the server gave one).
- Stop message (`result.reason` when a required field is empty): `"<page>: required field(s) left for you: <question> (<reason>)"`
  when the filler knows why it was left; `needsYou[*].todo`: `Fill in "<question>": it's required and nothing is in it. <reason>`.
- Audit: `field.outcome` events and the answer kind of `ai.response` carry `basis`.
- Mock site: `stepPage(2, { ncr: true })` is the Application Questions page with the seven NCR Atleos questions in
  their real wording, all required. The option lists are made up for the mock (the live run didn't record them):
  - `ncrSponsor` dropdown "Do you now, or will you in the future, require sponsorship?": Yes, No
  - `ncrNotice` dropdown "What is your notice period?": Immediately, Two weeks, One month, More than one month
  - `ncrYears` dropdown "How many years of related job experience do you have in the applied role?": Less than 1 year, 1-3 years, 4-6 years, 7-10 years, More than 10 years
  - `ncrGovernment` radio "Are you currently employed by any department, agency or instrumentality of any national, regional, state or local government?": Yes, No
  - `ncrRelations` radio "Do you now, or have you in the past, have any personal relationships, such as friendships or family relationships, with an NCR Atleos employee?": Yes, No
  - `ncrBoard` radio "Do you have any Board of Director commitments and/or business relationships that may pose a competing interest?": Yes, No
  - `ncrNoncompete` radio "Are you subject to a non-compete agreement, a non-solicitation agreement, or any other potential restriction?": Yes, No

  Tests use it with `page.route('**/step/2', ...)`, the way `engine.test.js` uses `ethnicityBoxes`.

## Size budget
- Files to change: ~16 (listed in Steps), plus the two acceptance test files and `server/test_server.py`.
- Lines added/removed: ~850 in all. About 260 in code (`server/ai.py` ~110, `engine.js` ~55, `filler_record.py` ~20,
  `mock-workday.js` ~20, `recovery.js` ~8, `audit.js` ~4, `store.py` ~3), about 60 in the extension's synced copies,
  about 400 in tests (the test-writer's acceptance tests and the four rewritten `Answers` tests), and the rest in help
  text, docs and this work item's files.
- New libraries: none.

## Steps (in order)
1. `server/ai.py`:
   - split `PERSONAL_FACTS` into `PERSONAL_TOPICS`; add `personal_covered`, `NOT_COVERED`, `quoted`, `stated_status`,
     and the other-country regex (same list as `recovery.js` `OTHER_NAME` / `OTHER_SHORT`);
   - in `answer_questions`, the personal branch becomes: not covered → `needs_standard`; covered → sent with
     `must_be_stated`, no saved-answer reuse and no saving into `ai_answers`;
   - in `ask()`, a personal answer needs a `quoted` basis and, for work status, no citizenship-type claim; add `basis`
     (and `stated`) to the result;
   - add `PERSONAL_FACTS` to the "else No" exclusions and to `learnable`;
   - `basis` in `ANSWER_SCHEMA`; the prompt's `must_be_stated` rule asks for it, says personal topics are included, and
     that a job posting's minimum never answers a `must_be_stated` years question.
2. `server/filler_record.py` `record_report`: write the AI answers to `application_answers`. `server/store.py`
   `finish_application`: keep logged rows when no answers are sent. (`server/server.py` needs no change.)
3. `smart-filler/src/recovery.js`: `statusFacts(bank, stated)`, export `isWorkStatus`.
4. `smart-filler/src/engine.js`: country check before the AI call, claim check after, `basis` in rows, a per-page map of
   why a field was left (cleared where `unresolved` is), used by `blockersOf` / `describe` / `todo`.
5. `smart-filler/src/audit.js`: `basis` in `field.outcome` and the answer `ai.response`.
6. `smart-filler/mock/mock-workday.js`: the `ncr` variant of page 2.
7. `node filler/workday/sync-engine.mjs`, so `filler/workday/engine/` matches.
8. Help text: `finder/src/ui.html` (Standard answers help), `README.md` (*AI safety*), `docs/no-stop-filler.md`
   ("Never the AI" paragraph becomes the new rule).
9. Run every test listed in CLAUDE.md for the parts changed, and the syntax check.

## Tests that prove it
The test-writer writes these from the spec before the code exists. Expected files:
`server/test_acceptance_20261122_workday_fewer_stops.py` (underscores: a Python module name can't have dashes) and
`smart-filler/test/acceptance-20261122-workday-fewer-stops.test.js`.

| Acceptance criterion | Test or check |
|---|---|
| AC-1 | server acceptance test: AC-1's Standard answers, the seven NCR questions, fake AI; which are sent and answered, which are `needs_standard` and never in the request |
| AC-2 | server acceptance test: AC-2's Standard answers, all seven answered |
| AC-3 | server acceptance test: every answer has a `basis` from what was sent; a reply whose basis isn't there is not used |
| AC-4 | server acceptance test: a covered personal question the AI calls unknown stays unknown, one AI call, no default |
| AC-5 | smart-filler acceptance test: mock site with `ncr`, fake AI answering from AC-2's Standard answers, reaches Review (`ready`), `submitted` stays 0 |
| AC-6 | smart-filler acceptance test: same site, notice period `needs_standard`; stops before Next; the message names the question and says nothing written covers it |
| AC-7 | smart-filler acceptance test: AC-5's `pages` rows (and audit `field.outcome`) carry each `basis` |
| AC-8 | server and smart-filler acceptance tests: US authorization Yes, sponsorship No; Canada left with the reason; "Yes, I am a U.S. citizen" never chosen |
| AC-9 | server acceptance test: `/ai/answer` adds no `auto` bank entry for these; a Workday report posted to `/smart-fill/record` with an application id puts them in the review list (`application_answers.review = 'pending'`) and `finish` with no answers keeps them |
| AC-10 | `server/test_server.py::Answers.test_demographics_and_ids_never_reach_the_ai`, `::Answers.test_work_authorization_says_nothing_about_citizenship_or_clearance`, unchanged |
| AC-11 | acceptance test reading `finder/src/ui.html`, `README.md` and `docs/no-stop-filler.md` for the new rule |
| AC-12 | every `server/test_*.py` one at a time, `cd smart-filler && npm test`, `node filler/test-harness/match-tests.js`, `.claude/scripts/syntax-check.sh` |

The four `test_server.Answers` tests the spec names change to the new rule, with the owner's approval in the spec
(*Flagged concerns* 2). One of them is now called `test_standard_answers_on_a_non_compete_are_not_sent` (renamed by
item `20261122-stale-tests-on-main`, merged as PR #7).

## Risks
- Riskiest step: letting the AI apply your Standard answers to these topics at all. In **Auto Submit** a wrong reading
  could be sent without you seeing it. The coverage gate, the quoted-basis check, the work-status country and claim
  checks, and "no defaults" reduce that risk; they don't remove it. The owner accepted this in the spec.
- `stated_status` is a plain reading of your sentences. When it misreads, it usually disagrees with the AI, and the
  question is left for you (the safe direction). It gives no fact when a sentence is hedged or two sentences disagree.
- `finish_application` now keeps logged answers when it gets none. Only the Workday path sends none; a regular form
  always sends its fields. A fresh application has no earlier rows, so nothing else changes.
- Regular (non-Workday) sites now get AI answers on these topics too, as the intent asks. They don't run the Workday
  claim check; the server's own citizenship and other-country refusals cover the worst cases there.
- The Workday engine's AI path changes for every run: the existing Smart Filler suite must stay green.
- `server/test_server.py` is also touched by PR #12 (two `setUp` lines, left alone here); a small rebase after it merges.

## Options considered and rejected
- Parsing your Standard answers in the Workday engine instead of the server: the engine never sees them, so they would
  have to be sent to it and plumbed through the panel, the CLI and `run.js`. The server already holds them.
- Taking the AI's answer to a work-status question as it is: requirement 4 asks for the same checks a saved answer gets.
- Using the claim check's choice when it differs from the AI's answer: two readings that disagree are a sign of a
  misreading, so the question is left for you instead.
- Reusing saved AI answers for these topics: the saved row has no basis, and asking again costs one Haiku call.
- Saving these answers as unapproved `auto` bank entries: the spec decided against it (*Flagged concerns* 4).
- Having the panel send a Workday run's answers to `finish`: two run paths (your Chrome, the server) and
  `filler/panel/panel.js` holds the Auto/Manual switch. The run's record already reaches the server on both paths.
- Logging every Workday field (not only AI answers) to the answer log: a bigger change than the review list needs.

## Departures from the spec, decided in this plan
- The spec's *areas* don't list `server/filler_record.py` and `server/store.py`. Without them AC-9's review list can't
  hold Workday answers, because a Workday run logs none there today. `store.py` is one of the files the owner approves.
- The server-side refusals for citizenship-type claims and other countries on work status (every site) are not in the
  spec's design. They carry requirement 4 to sites that have no Workday engine.
- `server/server.py` is in the spec's areas but needs no change.

## Rollback
Revert the PR on GitHub. That restores the 2026-11-20 rule (personal topics never go to the AI) in one step. Answers
already submitted to employers can't be taken back; rows already written to the answer log stay, and can be rejected
on the dashboard.

## Divergences
- Steps: none beyond the departures from the spec this plan already named (`server/filler_record.py` and `server/store.py`
  touched for AC-9; server-side citizenship and other-country refusals; `server/server.py` unchanged), all approved
  with the plan.
- The system prompt names the personal topics in its own words ("notice, government work, relatives, board roles"),
  not the questions' wording: a locked test checks that the words of a question nothing covers never reach the AI.
- The test-writer's end-to-end tests run the real server (`smart-filler/test/fixtures/fewer-stops-server.py`) with a
  stand-in for the paid model, instead of a fake AI in JavaScript, so they check the server's rules too.
- Size: 1,350 changed lines in all (`git diff --shortstat origin/main...HEAD`: 19 files, 1273 insertions, 77
  deletions) against a budget of ~850, so 1.6 times it. Code came in near the estimate (about 300 lines, plus 72 in the
  extension's synced copies); the tests are about 805 lines against the 400 estimated, because the end-to-end tests
  start the real server and carry a careful stand-in model; this plan and the verification record are about 230.

## Progress
The builder adds one line after each step, so a fresh session can pick up exactly here.
The watchdog also reads it.
- 2026-11-23 11:55 Plan committed. Baseline on this branch before any change: every `server/test_*.py` OK (test_server: 146 tests), `match-tests.js`: All 79 checks passed. Waiting for the owner's approval (risk: high).
- 2026-11-23 12:25 Baseline Smart Filler suite before any change: `ℹ pass 259 ℹ fail 0`.
- 2026-11-23 12:40 Owner approved the plan as written (in chat: "Approve"), including the two departures from the spec. Notice-period wording not widened.
- 2026-11-23 13:10 Acceptance tests locked: server 13 of 15 fail for the missing feature (AC-8 Canada and AC-10 pass by design), Smart Filler 6 of 6 fail, the four rewritten Answers tests fail on today's rule.
- 2026-11-23 13:45 Step 1-2 done: server/ai.py (coverage, basis, stated, guards), filler_record.py and store.py (answer log). test_server: Ran 146 OK; acceptance: only the AC-11 help-text tests left.
- 2026-11-23 14:30 Steps 3-8 done: engine, recovery, audit, mock NCR page, extension sync, help text. Every server test file OK (test_server 146, acceptance 15), Smart Filler acceptance 6/6, match checks 79, finder 152, syntax ok. Full Smart Filler suite running.
- 2026-11-23 15:05 Full Smart Filler suite: ℹ tests 265 ℹ pass 265 ℹ fail 0. Verify round 1 started.
- 2026-11-23 15:40 Verify round 1: PASS
- 2026-11-23 16:40 Simplifier: one move in engine.js. Re-ran: acceptance 6/6, extension-workday 12/12, engine 42/42, syntax ok, evidence-check: all evidence holds up. Closed out.
- 2026-11-23 16:55 PR opened: https://github.com/nanecitaha/JopApplyAutomation/pull/14
