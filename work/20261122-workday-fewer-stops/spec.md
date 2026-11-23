---
id: 20261122-workday-fewer-stops
risk: high
areas:
  - server/ai.py
  - server/server.py
  - server/test_server.py
  - server/test_acceptance_20261122-workday-fewer-stops.py
  - smart-filler/src/engine.js
  - smart-filler/src/recovery.js
  - smart-filler/src/audit.js
  - smart-filler/mock/mock-workday.js
  - smart-filler/test/
  - filler/workday/engine/
  - finder/src/ui.html
  - README.md
  - docs/no-stop-filler.md
---

# Spec: Workday runs answer from your saved answers and instructions instead of stopping

## Summary
Today a Workday run stops on personal and legal questions unless your answer bank has them, even when your Standard
answers on the dashboard already say your position. These are work authorization, sponsorship, non-compete, notice
period, years of experience, government jobs, relatives at the company and board seats. After this change, the AI
answers them by applying your Standard answers, your saved answers or your resume. Each answer names the words of
yours it relied on. When nothing you wrote covers a question, the run still stops, but now it tells you to add that
topic to Standard answers.

## Requirements
1. **Personal topics may go to the AI when something you wrote covers them.** These are the topics in
   `server/ai.py` `PERSONAL_FACTS`. Coverage is decided before any AI call, the same way it is today for pay and legal
   topics (`stated_topics`, `topic_is_covered`):
   - work authorization, sponsorship, notice period: your Standard answers, or a saved bank answer that is yours
     (not an unapproved `auto` one);
   - non-compete and non-solicitation, government employment, relatives and personal relationships, board seats and
     conflicts of interest: your Standard answers only, as for legal topics today;
   - years of related or professional experience: your resume (it is always sent).

   Not covered: the answer is `needs_standard` and nothing is sent to the AI, as today.
2. **No guessing on these topics.** A covered question the AI still can't answer stays unanswered. It never gets the
   second AI try, the generic default (which picks the first "Yes" option), or the automatic "No" used for licenses
   and certifications.
3. **Every answer names its basis.** For these topics the AI must return a short quote from your Standard answers, a
   saved answer or the resume, next to the answer. The server checks that the quote really appears in what was sent.
   If it doesn't, the answer is thrown away and the question is left for you. The basis travels with the answer into
   the Workday run report and the application's answer log.
4. **Work status keeps today's safety checks.** An AI answer to a work-authorization or sponsorship question gets the
   same checks a saved answer gets:
   - the country check: a U.S. position doesn't answer a question about another country;
   - the claim check: an option that claims something you haven't stated, such as citizenship, is never chosen.

   Your Standard answers count as your stated position for these checks.
5. **Not saved to the bank by itself.** Like today's pay and legal answers, an AI answer on these topics is not saved
   as an `auto` bank entry. It appears in the dashboard's "AI answers to review" list, and approving or correcting it
   there saves it as your own answer.
6. **A stop says what to do.** When a Workday run stops on such a question, the stop message names the question and
   says nothing you've written covers it, so you know to add it to Standard answers.
7. **Help text matches the rule.** The dashboard's Standard answers help (`finder/src/ui.html:139`), the README's
   *AI safety* section (`README.md:151`) and `docs/no-stop-filler.md` (the "Never the AI" paragraph) describe the new
   rule.

## Design
In plain language: before asking the AI, the server checks whether anything you wrote mentions the topic. If
nothing does, it stops there, as today. If something does, it asks the AI to apply your words and quote them, then
checks the quote. The Workday filler then runs its usual country and claim checks on the answer before putting it on
the page.

Technical approach:
- `server/ai.py`:
  - Replace the blanket `PERSONAL_FACTS` → `needs_standard` branch in `answer_questions` with per-topic coverage,
    using Standard answers, non-`auto` bank facts and the resume as listed in requirement 1.
  - Mark covered personal questions `must_be_stated`, so the existing ladder skips the second try and the defaults.
    Keep them out of the "else No" rule.
  - Add an optional `basis` field to `ANSWER_SCHEMA` and the prompt, required for `must_be_stated` items. Check it
    with a normalized substring match against the Standard answers, bank facts and resume text sent. Put it in the
    result as `basis`.
  - Exclude personal topics from `learnable` / `learned_entries`.
- Workday engine (`smart-filler/src/engine.js`, around the AI path at `:1014`; `recovery.js` `statusFacts`,
  `statusScope`, `vetChoiceClaims`):
  - Run the country and claim checks on AI answers to work-status questions.
  - Let `statusFacts` take the person's position from Standard answers when the bank has none.
  - Carry `basis` into field rows and the report (`audit.js`).
  - Put the reason into the `required_empty` stop text (`describe`, `:466-482`).
  - Then run `node filler/workday/sync-engine.mjs`, so the extension's copy matches.
- `smart-filler/mock/mock-workday.js`: add the NCR Atleos questions (real wording, already in
  `server/test_server.py:606-612`) to a questions page, for the end-to-end check.
- Existing tests that encode the 2026-11-20 rule change to the new rule (see *Flagged concerns*):
  - `server/test_server.py` `Answers.test_personal_and_legal_facts_never_go_to_the_ai`
  - `Answers.test_standard_answers_cover_legal_and_are_sent`
  - `Answers.test_protected_questions_stay_unknown_and_get_no_second_try`
  - `Answers.test_a_bank_answer_covers_work_and_pay_but_never_legal`

## Acceptance criteria
- AC-1: **Only covered questions are answered.** Set up:
  - Standard answers: "I will not require sponsorship. I have no non-compete."
  - Nothing saved on these topics.
  - The seven NCR Atleos questions.

  Then:
  - sponsorship, non-compete and years of related experience go to the AI and are answered;
  - notice period, government employment, personal relationships and board commitments are left for you and are never
    sent to the AI.
- AC-2: **Covered questions don't stop.** When the Standard answers also say "My notice period is two weeks. I have
  never worked for any government. I have no personal relationships with anyone at the companies I apply to. I hold no
  board seats and have no competing business interests.", all seven NCR questions are answered and none is left for
  you.
- AC-3: **Answers show their basis.** Every answer from AC-1 and AC-2 comes with a quote from the Standard answers or
  the resume. An AI reply whose quote isn't in what you wrote is thrown away, and that question is left for you.
- AC-4: **No guessing.** When the AI returns "unknown" for a covered personal question:
  - it stays unanswered;
  - the AI is called only once (no second try);
  - no generic "Yes" or automatic "No" is filled in.
- AC-5: **End to end, no stop.** On the mock Workday site with the NCR questions added, with AC-2's Standard answers
  and no bank answers for these topics, a run reaches Review without stopping, and nothing is submitted.
- AC-6: **End to end, stop that says why.** On the same site with Standard answers that don't mention notice period,
  the run stops before Next. The message names the notice-period question and says nothing you've written covers it.
- AC-7: **Basis in the report.** In AC-5's run report, each of those answers shows its quoted basis.
- AC-8: **Work status stays careful.**
  - With Standard answers "I am authorized to work in the US and will not need sponsorship" and nothing in the bank:
    "Are you legally authorized to work in the United States?" gets Yes, and the sponsorship question gets No.
  - "Are you legally authorized to work in Canada?" is left for you with the reason.
  - An option such as "Yes, I am a U.S. citizen" is never chosen.
- AC-9: **Not saved by itself.** After AC-5's run, no new `auto` bank entry exists for any of these questions. Each
  one is in the dashboard's "AI answers to review" list.
- AC-10: **Unchanged rules still hold.** These existing tests still pass, unchanged:
  - `test_demographics_and_ids_never_reach_the_ai`: SSN, gender and age never reach the AI;
  - `test_work_authorization_says_nothing_about_citizenship_or_clearance`: citizenship and clearance still need
    their own Standard answers.
- AC-11: **Help text.** The dashboard's Standard answers help, the README's *AI safety* section and
  `docs/no-stop-filler.md` say:
  - these topics are answered from your Standard answers, saved answers or resume;
  - a topic nothing covers is left for you.
- AC-12: **All green.** Every server test file (run one at a time), the Smart Filler suite, the filler match checks
  and the syntax check pass.

## Real-world check
- Real input to test with: the NCR Atleos questions in their real wording, from the live run on 2026-11-20. No saved
  real page in `smart-filler/test/fixtures/` has these questions yet, so the builder adds them to the mock Workday
  site.
- End-to-end check: AC-5 and AC-6 run the real Smart Filler in a browser against the mock site, never submitting.
- Live check after merge (owner): **Fill** on one real Workday job in Manual mode, stopping at Review. Check every
  personal answer against your Standard answers before you submit.

## Policies applied
The owner's rules in CLAUDE.md and the README:
- no change to the AI safety checks without asking (this is the change being asked for);
- never invent the owner's answers (requirements 1–3);
- never submit to a real site while testing.

## Flagged concerns
1. **This loosens an AI safety rule on purpose.** Since 2026-11-20 the AI never answers these topics. After this,
   it answers them from your Standard answers. In **Auto Submit**, a wrong reading of your Standard answers could be
   sent without you seeing it. The quote check and the work-status checks reduce the risk; they don't remove it.
   *Do you accept that?* **Owner, 2026-11-22: yes.**
2. **Existing tests change.** Four `test_server.Answers` tests (listed under *Design*) check the 2026-11-20 rule,
   which this item replaces. They will be rewritten to the new rule, recorded as `Owner-approved test change:` in
   `verification.md`. *Do you approve changing those four tests?* **Owner, 2026-11-22: yes.** This is the approval for the `Owner-approved test change:` line.
3. **Overlap with the bug hunt (PR #2, item `20261122-stale-tests-on-main`).** That item updates three of the same
   tests and the same help text to the *old* rule. *Should this item own those tests and the help text, leaving item 2
   with only the migration test and the LinkedIn test?* **Owner, 2026-11-22: yes.**
4. **Not saved automatically.** The intent suggested saving these AI answers as unapproved suggestions. This spec
   instead doesn't save them at all, as with pay and legal answers today. The next form asks the AI again from your
   Standard answers, which is cheap. Approving one on the dashboard saves it. *Is that all right?* **Owner, 2026-11-22: yes.**
5. **Years of experience from the resume.** "How many years of related experience do you have in this role?" will
   be answered from your resume, the same way other years questions are today. *Is that what you want?* **Owner, 2026-11-22: yes.**

## Risk
High:
- it deliberately changes an AI safety rule;
- in Auto Submit its answers can be sent to employers without review;
- it touches the server, the Workday engine and its extension copy, tests and help text.

It is easy to undo (one rule in `server/ai.py`), but an answer already submitted can't be taken back. The owner
approves `plan.md` before any code is written.

## Out of scope
- CAPTCHAs, email codes and sign-in problems.
- Demographic and private-ID questions (unchanged: bank only).
- Work Experience and Education sections (filled from `private/experience.json`).
- Ordinary dropdowns where no option matches your saved wording (already handled by the AI's option choice).
