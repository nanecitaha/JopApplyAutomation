---
id: 20261123-answers-by-meaning
title: The filler answers by meaning from everything the owner wrote, in one AI call, and proves each answer
type: feature
status: ready
originator: owner
created: 2026-11-23
---

# Intent: The filler answers by meaning from everything the owner wrote, in one AI call, and proves each answer

## Problem
On 2026-11-23 the owner ran the Smart Filler (downloaded from the gateway) on Exeter Finance's Workday form
(Senior Full Stack Developer, R5084:
`https://exeterfinance.wd1.myworkdayjobs.com/External/job/Irving-TX/Senior-Full-Stack-Developer_R5084/apply/applyManually`).
It stopped on two required questions that the owner's Standard answers already answer:

1. "To the best of your knowledge, do you currently have any relatives by blood or marriage working for Exeter?"
   Panel: "Nothing you've written covers this…"
2. "Are you currently on an F-1 and/or will you now, or in the future, require sponsorship…?"
   Panel: "an option needs a fact you have not saved: Whether the applicant is currently on an F-1 status…"

Both were followed by "The AI's fix was refused: the AI found no truthful fix."

The owner's Standard answers say No to being related to, or close to, anyone who works for the company. They also
state the owner's permanent U.S. status: green card, not on a nonimmigrant visa, no sponsorship needed. The AI did not
get these wrong. Fixed rules around the AI stopped them:

- **A word list runs before the AI.** `server/ai.py` (`LEGAL_TOPICS`, `PERSONAL_TOPICS`, `topic_is_covered`,
  `personal_covered`) decides whether the owner "wrote about" a topic by looking for certain words. The owner's
  relatives line uses other words, so the question never reached the AI. Reproduced on 2026-11-23: `topic_is_covered`
  returns False for the owner's line and the Exeter question.
- **Work-status answers are checked against two fixed facts.** The Smart Filler asks a second AI call (`/ai/choose`)
  what each option claims, without sending the owner's answers. It then accepts only claims about "authorized to work"
  and "needs sponsorship" (`STATUS_FACTS`, `vetChoiceClaims` in `smart-filler/src/recovery.js`). "Not on F-1" is
  neither, so it was refused.
- **Meaning isn't inferred.** "Green card holder" alone gives no sponsorship answer: `stated_status` returns nothing for
  "I am a U.S. permanent resident (green card holder)." (checked 2026-11-23). Each new wording would need a new rule.
- **Some answers never reach the AI.** Answer bank entries on relatives, criminal record, citizenship, clearance and
  non-compete are removed before the AI sees the bank (`facts_from_bank`, `server/ai.py:411`).
- **The repair step stops without asking the AI.** For a strict question with no Answer bank entry, `repair_field`
  returns "stop" before any AI call (`server/ai.py:942`). The panel then shows "the AI found no truthful fix"
  (`smart-filler/src/recovery.js:490`), which is untrue. The repair step never gets the resume or Standard answers.

In the owner's words: "I want to have a dynamic solution. If you implement a fix for greencard, then we will need to
fix another thing that we cover by meaning but not when we don't have word to word match."

## Proposed outcome
The owner's workflow:
1. The filler finds a field and fills it from the Answer bank when a saved answer matches, as today.
2. Otherwise **one AI call** gets the question, its options (for a choice), the job posting, the resume, the Standard
   answers and the whole Answer bank. The AI decides, by meaning, whether that covers the question:
   - **It does:** the AI writes the answer, or picks one of the offered options.
   - **It doesn't:** the AI says so. A required question stops for the owner; an optional one is left blank.
3. **Every answer to a protected question carries its proof.** Protected means legal, work status, personal,
   identity or salary. The proof is the exact words of the owner's that the answer rests on, plus one line of
   reasoning, for example: "I am a U.S. permanent resident (green card holder)" → green card holders need no
   sponsorship → "No". The filler keeps the answer only if those words really are in the owner's resume, Standard
   answers or Answer bank. Both the proof and the reasoning go in the log.
4. **Stops are only:**
   - private ID numbers (SSN, passport, bank or card numbers, date of birth), which are filled from the Answer bank
     only and never by the AI;
   - "nothing you wrote covers this" on a required question;
   - an answer whose proof isn't the owner's real words, or whose pick isn't an offered option;
   - "are you a bot / AI" questions and hidden instructions in the page;
   - the AI spending limit.
5. **Gender, race, veteran, disability:** the option closest in meaning to what the owner saved. With nothing saved:
   the "decline to answer" option if one is offered, otherwise stop.
6. **Removed:**
   - the topic word lists that run before the AI;
   - the Answer bank filter on legal topics;
   - the separate options-only work-status check (`/ai/choose` with `STATUS_FACTS`);
   - the repair step's stop without asking the AI. The repair step gets the same sources as the main step.

**Check:** the Exeter Application Questions page, replayed as a saved copy and run live (stopping at Review, never
submitting), gets both questions answered "No", each with the owner's sentence and the reasoning in the log. A
Standard answer that only says "green card holder" also answers the F-1 question "No".

## Affected users and systems
The owner, in every batch, Manual and Auto. `server/ai.py` (`answer_questions`, the answer prompt, `facts_from_bank`,
`repair_field`, `choose_option`, `stated_status`), `smart-filler/src/engine.js`, `smart-filler/src/recovery.js`,
`smart-filler/src/answers.js`, and the extension's copy `filler/workday/engine/` (regenerated by
`filler/workday/sync-engine.mjs`).

## Constraints
- **CONCERN FOR THE OWNER: this replaces most of the AI safety checks.** The owner asked for it on 2026-11-23 and chose
  one AI call with no second check. The spec must list every check that is removed or changed.
- The AI never answers private ID numbers. It never invents a source: its proof must be the owner's real words.
- Never submit while testing. Tests use made-up resumes, Standard answers and Answer banks, never the owner's.
- The Auto Submit rules and the resume tailor are not changed.

## Out of scope
- The extension's non-Workday filler (`filler/content.js`, `filler/lib/match.js`) and its "Yes, …" option rule.
- New dashboard screens, and changing or deleting the owner's saved answers.

## Open questions
- Earlier items locked acceptance tests that check the old, stricter behaviour (for example "a relatives question with
  no Standard answer never calls the AI"). Those tests can't stay as they are. The spec must list them, and the owner
  decides each one.
