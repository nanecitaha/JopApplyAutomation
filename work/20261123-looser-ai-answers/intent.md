---
id: 20261123-looser-ai-answers
title: The AI may answer more questions, and picks the closest match for identity questions
type: feature
status: ready
originator: owner
created: 2026-11-23
---

# Intent: The AI may answer more questions, and picks the closest match for identity questions

## Problem
On 2026-11-23 a live Workday run (FedEx Freight) stopped on "Please select your gender."
(choices: Female | Male | Undisclosed). The field was left empty and the run stopped for the owner.

Today the app never asks the AI about a question that has no saved answer, and for identity
questions it only accepts the exact saved answer. So a saved "Prefer not to say" cannot become
"Undisclosed", and questions the AI could reasonably answer stop the run instead.

The owner's rule, in their own words:
> "gender, race, veteran status, disability gets the one that's most closest to the saved answers,
> rest can be guessed even if there is no saved answer. However, if the question is not required
> and there is no corresponding saved asnwer or similar answer it can skip"

## Proposed outcome
1. **Identity questions** (gender, race/ethnicity, veteran status, disability): the AI picks the
   option closest in meaning to the owner's saved answer. Example: saved "Prefer not to say" →
   picks "Undisclosed". With no saved answer: a required question stops for the owner; an
   optional one is left blank. The AI never invents an identity answer.
2. **All other questions:** the AI may answer even when nothing is saved.
3. **Any optional question** with no saved answer and nothing similar is left blank instead of
   stopping the run.
4. Every answer stays in the log, showing which saved answer it came from, or that it was a guess.

Check: replaying the FedEx gender question (saved page or mock form, never a real submission)
with a saved "Prefer not to say" picks "Undisclosed" and the run continues.

## Affected users and systems
The owner, during batches. Server AI repair step (`server/ai.py`: `repair_field`, `DEMOGRAPHIC`,
`NEVER_AI`) and the Smart Filler guard (`smart-filler/src/recovery.js` `PROTECTED`/`vetRepair`,
`smart-filler/src/engine.js` `protectedChoice`). Possibly the Chrome extension filler if it
shares the same rule.

## Constraints
- **CONCERN FOR THE OWNER: this changes the AI safety checks** (CLAUDE.md requires asking the
  owner). The owner asked for it; the spec must still list exactly which checks loosen.
- Never submit to a real site while testing.
- Auto Submit rules and the resume tailor are not changed.
- Saved answers in the answer bank are not changed or deleted.

## Out of scope
- New saved answers or a new answer-bank screen.
- Workday account creation (work item 20261123-workday-account-creator; its branch is untouched).
- Changing when a batch auto-submits.

## Open questions
- Which questions stay "never guess" beyond identity ones (for example legal questions like work
  authorization, sponsorship, criminal history, salary)? Today `NEVER_AI` lists some; the spec
  should propose a list for the owner to confirm. Suggested: legal/authorization questions keep
  needing a saved or similar answer.
- How close is "closest"? Suggested: same meaning only (decline-to-answer ↔ undisclosed,
  "Man" ↔ "Male"); if no option means the same, treat as no saved answer.
- Should guessed answers be marked in the log so the owner can review them after a batch?
  Suggested: yes.
