---
id: 20261123-looser-ai-answers
risk: high
areas:
  - server/ai.py
  - server/test_acceptance_20261123_looser_ai_answers.py
  - smart-filler/src/recovery.js
  - smart-filler/src/engine.js
  - smart-filler/test/acceptance-20261123-looser-ai-answers.test.js
  - prompts/
---

# Spec: The AI may answer more questions, and picks the closest match for identity questions

## Summary
Today a run stops whenever a question has no saved answer, or when an identity question's
choices don't match the saved answer word for word (saved "Prefer not to say", offered
"Undisclosed"). After this change, identity questions pick the choice that means the same as
the saved answer. Ordinary questions can be answered by the AI even with nothing saved. Optional
questions with nothing to go on are left blank. Legal and private questions stay as strict as
they are today.

## Requirements
1. **Identity questions** (gender, sex, sexual orientation, transgender, pronouns, race,
   ethnicity, Hispanic/Latino, veteran or military status, disability):
   - with a saved answer, pick the one offered choice that means the same thing, even if the
     words differ (for example decline ↔ "Undisclosed" / "I don't wish to answer", "Man" ↔ "Male");
   - if no choice means the same thing, treat it as having no saved answer;
   - with no saved answer: required → stop for the owner; optional → leave blank.
   - The AI never picks an identity answer that the saved answer doesn't support.
2. **Ordinary questions** (everything not in 1 or 3): the AI may answer even with no saved
   answer, using the owner's resume and profile.
3. **Strict questions stay as today.** These keep needing a saved (or same-meaning) answer:
   work authorization, sponsorship and visa, consent and terms, criminal history, salary, and
   private IDs (SSN, passport, bank, card, date of birth, age). If nothing is saved: required →
   stop, optional → blank.
4. **Optional with nothing to go on:** an optional question that has no saved answer and no
   similar one, in groups 1 and 3, is left blank and the run continues.
5. **Log:** every answer records where it came from: "saved answer", "closest match to saved
   answer \"…\"", or "AI guess". A field left blank records "left blank: optional, no saved answer".
6. The checks for "are you a bot/AI" questions, the Auto Submit rules and the resume tailor
   are unchanged.

## Design
Plain language: one shared rule decides which of three groups a question falls in (identity,
strict, ordinary). The server and the Smart Filler use the same rule.

Technical:
- `server/ai.py` `repair_field`: drop the early `stop` when `original` is empty for ordinary
  questions, and let the model answer with the owner's profile. Keep the early stop for the
  identity and strict groups (`DEMOGRAPHIC`, `NEVER_AI` and the legal words). Allow a
  "same meaning" pick for identity questions that have a saved answer.
- `smart-filler/src/recovery.js` `PROTECTED` / `vetRepair` and `engine.js` `protectedChoice`:
  for identity questions, accept the AI's choice when it is one offered option and the server
  marked it as a match to the saved answer. Keep the exact-answer rule for the strict group.
  Optional fields with no answer are left blank instead of blocking the page.
- Add a `source` to each logged answer.

## Acceptance criteria
- AC-1: On the saved FedEx Freight Workday gender question ("Please select your gender."
  Female | Male | Undisclosed), with a saved answer "Prefer not to say", the filler picks
  "Undisclosed" and goes on to the next page without stopping.
- AC-2: The same question with a saved answer "Male" picks "Male", never another choice.
- AC-3: A required identity question with no saved answer stops for the owner with a reason
  that names the question.
- AC-4: An optional identity question with no saved answer is left blank, and the run goes on.
- AC-5: A required ordinary question with no saved answer (for example "How did you hear about
  us?") gets an answer from the AI, and the log shows "AI guess".
- AC-6: A required work-authorization or sponsorship question with no saved answer still stops,
  as it does today.
- AC-7: An optional strict question (for example salary) with no saved answer is left blank.
- AC-8: If no identity choice means the same as the saved answer (saved "Prefer not to say",
  choices only Female | Male), a required question stops and an optional one is left blank.
- AC-9: Every filled or skipped field in the log shows its source (saved / closest match / AI guess / left blank).
- AC-10: No test submits to a real site: all checks use saved pages, mock forms, or the fake test bank.

## Real-world check
- Real input: the saved FedEx Freight Workday page in `smart-filler/test/fixtures/` (add one if missing).
- End-to-end: a Smart Filler browser test on that saved page that stops at Review without submitting.
- Live check after merge: the owner's next Workday batch.

## Policies applied
None (no policy skills in `.claude/skills/`). CLAUDE.md's rule on AI safety checks applies, see below.

## Flagged concerns
- **This loosens the AI safety checks.** The owner asked for it (intent, 2026-11-23) and must
  confirm by merging. What loosens: (a) ordinary questions can now be answered with no saved
  answer; (b) identity questions accept a same-meaning choice, not only the exact words;
  (c) optional questions with nothing saved are skipped instead of stopping.
- **AI guesses can be wrong**, and a batch with Auto Submit can send them without anyone looking.
  Is that acceptable, or should a run that contains any "AI guess" wait for you instead of auto-submitting?
  The spec does not change Auto Submit; changing it would need your go-ahead.
- Assumed: the strict group is the list in requirement 3. Tell us if anything should move groups.

## Change (owner-approved, 2026-11-23)
Work-authorization and sponsorship questions with RELATED saved facts may be answered by the AI reasoning from those facts
only (source `ai-reasoned`); with none, they still stop. IDs, money, age, bank and consent stay saved-answer-only. Source
labels: built-in default answer = `default`, real AI answer = `ai-guess`.

## Risk
High: it changes what the AI is allowed to answer on real applications, and a wrong answer
sent to an employer can't be taken back. The code change is small and easy to undo.

## Out of scope
- New saved answers or answer-bank screens.
- Workday account creation (20261123-workday-account-creator).
- Changing Auto Submit or the resume tailor.
- The Chrome extension's own filler, unless it shares the same rule (the plan checks this).
