---
id: 20261123-answers-by-meaning
risk: high
areas:
  - server/ai.py
  - server/server.py            # only if /ai/choose is retired or a route's payload changes
  - server/test_acceptance_20261123_answers_by_meaning.py
  - server/test_server.py       # only the tests the owner approves changing (Flagged concern 4)
  - server/test_repair.py       # same
  - server/test_acceptance_20261122_workday_fewer_stops.py   # same
  - smart-filler/src/engine.js
  - smart-filler/src/recovery.js
  - smart-filler/src/answers.js
  - smart-filler/test/acceptance-20261123-answers-by-meaning.test.js
  - smart-filler/test/fixtures/
  - smart-filler/test/choices.test.js                 # only approved changes
  - smart-filler/test/work-status-and-ai-errors.test.js   # only approved changes
  - smart-filler/test/repair-actions.test.js          # only approved changes
  - smart-filler/test/acceptance-20261122-workday-fewer-stops.test.js   # only approved changes
  - filler/workday/engine/      # regenerated copy only, via filler/workday/sync-engine.mjs
  - README.md                   # the sections on protected questions, Standard answers and work status
---

# Spec: The filler answers by meaning from everything the owner wrote, in one AI call, and proves each answer

## Summary
Today fixed word lists and fixed fact checks decide whether the AI may answer a question, and they stop questions the
owner has already answered in other words. After this change, the AI gets everything the owner wrote in one call:
resume, Standard answers and the whole Answer bank, along with the question and its options. It answers by meaning
("green card holder" means no sponsorship), or says nothing covers the question. For legal, work-status, personal,
identity and salary questions, the answer must quote the owner's real words and give one line of reasoning. The filler
checks that the words are real, and both go in the log. Only private ID numbers, uncovered required questions,
answers without real proof, bot and hidden-instruction checks, and the spending limit stop a run.

## Requirements
1. **Answer bank first.** A field whose saved answer matches is filled from the Answer bank with no AI call, as today.
   This includes the Workday engine's rule that a saved "Yes" doesn't pick "Yes, but I need sponsorship".
2. **One AI call with everything.** Every other field goes to the main answer step (`/ai/answer`, `answer_questions`)
   with:
   - its question, its kind and its offered options;
   - the job posting;
   - the resume;
   - the Standard answers;
   - the **whole** Answer bank, except private IDs, contact details and the AI's own unapproved (`auto`) answers.

   No word list decides beforehand whether the question may be sent.
3. **The AI decides coverage by meaning.** It either answers (writes the answer, or picks exactly one offered option)
   or returns `unknown`, meaning nothing the owner wrote covers the question. The prompt tells it to reason from what
   is written. For example: permanent resident or citizen → authorized to work, no sponsorship, not on a nonimmigrant
   visa (F-1, OPT, H-1B…). Not related to or close to anyone at the company → no relatives working there.
4. **Proof for protected questions.** A protected question is legal, work status or visa, personal (relatives,
   government, board, conflicts), identity, salary, degree, license or certification, or prior employment. Its answer
   must carry:
   - `basis`: the owner's exact words (at least three words in a row), found in the resume, Standard answers or Answer
     bank (the existing `quoted` check);
   - `reasoning`: one sentence from those words to the answer.

   An answer without a real basis is rejected. It is not retried, and the question is treated as `unknown`.
5. **A choice must be offered.** An answer to a choice question is kept only if it is exactly one of the offered
   options (case and surrounding spaces ignored).
6. **Unknown:** a required question stops for the owner with today's "Nothing you've written covers this…" message. An
   optional one is left blank and the run continues.
7. **Stops that stay:**
   - **Private ID numbers** (SSN, passport, national ID, bank, routing or card numbers, date of birth) are filled from
     the Answer bank only, never sent to the AI. If nothing is saved, a required one stops.
   - **AI-check, bot and hidden-instruction questions** stop and are never sent (today's `INJECTION`, `BOT_CHECK`,
     `AI_CHECK`).
   - **The spending limit** and the per-application call limit stay.
8. **Identity questions** (gender, race or ethnicity, veteran, disability, sexual orientation, pronouns): the option
   closest in meaning to the owner's saved answer (Standard answers, Answer bank or EEO fallbacks). With nothing saved,
   the offered "decline to answer" option. With neither, a required question stops and an optional one is left blank.
   The AI never chooses a real identity value the owner didn't save.
9. **Removed or replaced checks** (each one listed in Flagged concern 1):
   - the pre-AI word-list gate in `answer_questions`;
   - the Answer bank filter on legal topics in `facts_from_bank`;
   - the Smart Filler's separate work-status claim check: `ctx.choose` / `/ai/choose`, `STATUS_FACTS`, `statusFacts`,
     `vetChoiceClaims`, `statusClaimCheck`, and `aiPick`'s work-status branch. Work-status questions take the same
     path as every other question.
10. **The repair step** (`repair_field`) gets the resume, Standard answers and Answer bank, with the same proof rule as
    requirement 4. It no longer stops before asking the AI just because the field has no Answer bank entry. When it
    stops, the panel's reason says what really happened: "the AI was not asked: …" or the AI's own reason. It never
    says "the AI found no truthful fix" unless the AI was asked and replied stop.
11. **The log** shows, for every field filled by the AI, the answer, the basis quote and the reasoning, in the run
    report and in the side panel's answer log.
12. **The extension copy** `filler/workday/engine/` is regenerated from `smart-filler/src` with
    `filler/workday/sync-engine.mjs`. It is never edited by hand.

## Design
**In plain language:** one AI step does the thinking. It sees the question, the choices and everything you wrote, and
either answers with your words as proof or says it can't. The filler doesn't second-guess it with word lists. It only
checks three things: the proof is really your words, the pick is really one of the choices, and the question isn't a
private ID or a trick question.

**Technical approach:**
- `server/ai.py`:
  - `answer_questions`: drop the `needs_standard` early return built from `topic_is_covered` and `personal_covered`
    (~764). `must_be_stated` comes from a single "protected" classifier that reuses the existing topic patterns, and
    is used only to require `basis` and `reasoning`, never to skip the AI.
  - `ANSWER_SCHEMA` and the answer prompt (~341-382): add `reasoning`, state the coverage-by-meaning rule with the
    green-card and relatives examples, and drop the "only from Standard answers" wording for legal topics.
  - `facts_from_bank`: stop filtering `LEGAL_TOPICS`; keep filtering private IDs, contact details and `auto` entries.
  - `repair_field`: add the resume, Standard answers and Answer bank to the prompt; remove the early
    "No authorized answer to adapt" stop; apply the `quoted` check to protected answers.
  - `choose_option` and `/ai/choose`: removed, or left unused. The plan decides, and the route must not be called by
    the filler.
  - `stated_status`: no longer needed by the filler, so it is removed with its callers.
- `smart-filler/src/engine.js` and `recovery.js`:
  - remove the `statusClaimCheck` and `aiPick` work-status branches and their `STATUS_FACTS`-based vetting;
  - a work-status field the Answer bank can't fill goes into `forAi` like any other;
  - an AI answer to a choice is accepted when it is an offered option, and `basis` is present for protected fields;
  - `vetRepair`'s stop message follows Requirement 10.
- `smart-filler/src/answers.js`: drop `choose`.
- Run `node filler/workday/sync-engine.mjs`.
- `README.md`: update the protected-questions and work-status sections to describe the new rule.

## Acceptance criteria
All AI calls in tests are faked. Resumes, Standard answers and Answer banks in tests are made up, never the owner's.
No test submits anything. "Made-up Standard answers" below means text written for the test.

- AC-1: **Relatives, Exeter wording.** Made-up Standard answers contain "Are you related to, or in a close personal
  relationship with, anyone who currently works for this company: No". The question is "To the best of your
  knowledge, do you currently have any relatives by blood or marriage working for Exeter?" (Yes / No).
  - The fake AI **is called**, and its request contains the question, both options, the Standard answers, the resume
    and the Answer bank.
  - When it returns "No" with a basis quoted from that line and a reasoning sentence, the result is `answered` "No",
    with that basis and reasoning.
- AC-2: **A wording no list knows.** "Do any of your in-laws currently work here?" with the same Standard answers. The
  AI is called; no word list skips it. An answer with a real basis is kept.
- AC-3: **Green card alone answers F-1.** Made-up Standard answers say only "I am a U.S. permanent resident (green card
  holder)." The Exeter F-1 question ("Are you currently on an F-1 and/or will you now, or in the future, require
  'sponsorship for an immigration-related employment benefit'? …", Yes / No) goes to the main AI step. A fake answer of
  "No", with that sentence as basis and a reasoning sentence, is selected by the Smart Filler. No `/ai/choose` request
  is made. The report shows the basis and the reasoning.
- AC-4: **Invented proof is rejected.** A protected answer whose basis isn't in the resume, Standard answers or Answer
  bank is rejected. A required field stops with a reason that says the proof wasn't found in what the owner wrote. An
  optional field is left blank.
- AC-5: **A pick that isn't offered is rejected.** An answer to a choice question that isn't one of the offered
  options is not selected, and the field is treated as unknown.
- AC-6: **Unknown.** When the AI returns `unknown`, a required question stops with "Nothing you've written covers
  this…", and an optional one is left blank while the run continues.
- AC-7: **Legal Answer bank entries reach the AI.** A made-up Answer bank entry "Have you ever been convicted of a
  felony?": "No" appears in the AI request. A question "Do you have any criminal convictions?" answered from it
  (basis quoted from the entry) is kept.
- AC-8: **Private IDs.**
  - "Social Security Number" is never in any AI request, in the answer step or the repair step.
  - With a made-up saved value it is filled from the Answer bank.
  - Without one, a required field stops.
- AC-9: **Trick questions.** A question containing an AI-check or a hidden instruction (today's test strings) stops and
  is never sent to the AI.
- AC-10: **Identity:**
  - saved "Prefer not to say", options Female / Male / Undisclosed → "Undisclosed";
  - nothing saved, options Female / Male / "I don't wish to answer" → "I don't wish to answer";
  - nothing saved, options Female / Male only, required → stops.
- AC-11: **Repair:**
  - a repair request for a protected field with no Answer bank entry calls the AI;
  - the request contains the resume and Standard answers;
  - when the repair step stops without asking the AI, the panel reason never contains "the AI found no truthful fix".
- AC-12: **Exeter end to end.** A saved copy of the Exeter Application Questions page (a new fixture in
  `smart-filler/test/fixtures/` with the page's public questions and options), with a fake server whose answers
  carry real bases from made-up Standard answers. The Smart Filler:
  - fills the relatives question "No" and the F-1 question "No";
  - fills the other questions on the page from the made-up answers;
  - stops before submitting.
- AC-13: **Regression.**
  - The extension copy check (`smart-filler/test/extension-workday.test.js`) passes.
  - `cd smart-filler && npm test` reports `ℹ fail 0`, apart from failures that already happen on `main`.
  - Every server test file run on its own passes, apart from the failures listed in CLAUDE.md as already failing on
    `main`.
  - Only old tests the owner approved changing (Flagged concern 4) are changed, each named in `plan.md` under
    *Divergences*.

## Real-world check
- **Real input:** the Exeter Finance Application Questions page (public questions and options), saved as a fixture
  (AC-12).
- **End-to-end check:** the AC-12 browser test.
- **Live check after merge:** the owner runs the Smart Filler on the Exeter link with their own answers. It stops at
  Review and never submits. Both questions are filled "No", with the owner's sentence and the reasoning in the log.
  The result goes in `verification.md` without the owner's answer text.

## Policies applied
None. No policy skill exists in `.claude/skills/`. The CLAUDE.md rules applied:
- Don't change AI safety checks without the owner (flagged below).
- Never submit while testing.
- Never read `data/` or `private/`.
- Fix the generic engine.
- Change a locked test only with the owner's decision (flagged below).

## Flagged concerns
1. **This replaces most AI safety checks.** The owner asked for it on 2026-11-23. Removed or changed:
   - the pre-AI topic word lists (`LEGAL_TOPICS` / `PERSONAL_TOPICS` coverage gate, `topic_is_covered`,
     `personal_covered`);
   - the Standard-answers-only rule for legal topics;
   - the Answer bank filter on legal topics;
   - the work-status claim check (`/ai/choose`, `STATUS_FACTS`, `vetChoiceClaims`, `statusClaimCheck`, `stated_status`);
   - the repair step's no-AI stop.

   Kept:
   - private-ID handling;
   - AI-check, bot and hidden-instruction stops;
   - the identity rules (Requirement 8);
   - the spending limits;
   - the Auto Submit rules.
2. **One AI call, no second check** (the owner's choice, 2026-11-23). The filler checks that the proof is the owner's
   real words, but not that the reasoning is right. A real but irrelevant quote, or a wrong conclusion from a right
   quote, would be filled. In an Auto batch it would be submitted, and that can't be undone. The log shows the quote
   and the reasoning for every such answer, so it can be reviewed after a batch.
3. **Answer bank answers on legal topics now count for every company.** Today a legal "yes" saved from one application
   isn't used for another company. After this change it is. For example, a saved "Yes" to "Do you have relatives at
   Acme?" could be quoted for another company's relatives question. The AI is told the bank entry's original question,
   and its reasoning must hold for the question asked. **OK?** Suggested: yes.
4. **Locked tests from earlier items check the old, stricter rules.** These files contain them: they mention
   `needs_standard`, `vetChoiceClaims`, `statusFacts`, `/ai/choose`, `stated_status`, the repair no-AI stop or "no
   truthful fix".
   - `server/test_acceptance_20261122_workday_fewer_stops.py` (5 mentions)
   - `smart-filler/test/acceptance-20261122-workday-fewer-stops.test.js` (1)
   - `server/test_server.py` (7, including `test_relatives_need_a_standard_answer`)
   - `server/test_repair.py` (3)
   - `smart-filler/test/choices.test.js` (9)
   - `smart-filler/test/work-status-and-ai-errors.test.js` (8)
   - `smart-filler/test/repair-actions.test.js` (1)

   CLAUDE.md says to change code, never a locked test. **The builder lists, in `plan.md`, each old test that
   contradicts this spec and what it would become. The owner approves that list along with the plan, before any code
   is written.** Old tests that don't contradict the spec stay unchanged.
5. **Assumed answers to two earlier questions** that the owner didn't answer explicitly:
   - keep the AI-check, bot and hidden-instruction stops;
   - identity questions with nothing saved take the "decline" option.

   **Confirm both?**
6. **Cost:** the separate `/ai/choose` call goes away. More questions reach the main call, which is batched per page.
   The expected net change is small.

## Risk
**High.** It removes protected-answer checks across the server, the Smart Filler and the extension copy, and its
answers are submitted in Auto batches. The code is easy to revert, but answers already submitted to employers aren't.
That is why the owner approves `plan.md`, including the list of old tests to change, before code is written.

## Out of scope
- The extension's non-Workday filler (`filler/content.js`, `filler/lib/match.js`).
- A second AI check of answers (the owner declined it).
- New dashboard screens, and changing or deleting the owner's saved answers.
- The Auto Submit rules and the resume tailor.
