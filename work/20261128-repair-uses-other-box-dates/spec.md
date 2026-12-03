---
id: 20261128-repair-uses-other-box-dates
risk: medium
areas:
  - smart-filler/src/engine.js
  - filler/workday/engine/engine.js
---

# Spec: AI repair must not fill a job or school box with another box's saved answer

## Summary
When a job or school box field is empty because `experience.json` has nothing for it, the AI repair step currently
borrows a "saved answer" from the answer bank or from another job's box (on Summit Racing: a job's start date offered
as the university's start date). After this change, the repair step uses only that box's own `experience.json`
value, and with none it skips the field and leaves it for the owner.

## Requirements
1. In `recoverFields`, a field that sits in a job or school box (it has an entry label and matches `ENTRY_PARTS`, on
   the step where `fillExperience` ran) takes its `original` only from its own `experience.json` entry, never from
   `bankAnswer` or from `previous` (another field whose label ends the same).
2. With no such value, the field is skipped with the reason "not in experience.json; only you can fill it", and no AI
   call is made for it.
3. The same change in both copies of the engine.

## Design
In `recoverFields`, before computing `original`, check whether the field is a box field (the same test the normal fill
uses at `engine.js:975`, plus the field's `entry`). If so, look up the value the box fill used (`fillBox` can record
`{entry label, part} → experience value` on `ctx`), and use that or skip.

## Acceptance criteria
- AC-1: With the bank holding `From = 01/2019` and an Education box whose "From" has no `experience.json` value, the
  repair step makes no AI call for that field and records it as skipped with a reason naming experience.json.
- AC-2: With a Work Experience box whose "From" is in `experience.json` but did not stick, the repair still runs, and
  its `original` is that box's own `experience.json` value, not the bank's or another box's.
- AC-3: A field outside job and school boxes still takes its `original` from the bank as before.
- AC-4: The owner's needs-human message for the AC-1 field does not say "changes your saved answer".

## Real-world check
- Real input: the Summit Racing posting (`summitracing.wd5.myworkdayjobs.com/.../R007072`) with the owner's account.
- End-to-end: `cd smart-filler && npm run test:workday-live` (stops at Review, never `--submit`). On a posting with a
  school entry missing dates, the run stops with "not in experience.json" and `ai_calls` holds no repair row for it.

## Policies applied
Answers by tier (dates and school names are Tier 2: only from a similar saved answer; a different job's date is not
similar).

## Flagged concerns
Touches the AI repair path (CLAUDE.md: don't change AI safety checks without asking). This change narrows what the AI
is shown; it does not loosen `vetRepair`. Owner to confirm.
- 2026-12-03, owner override (owner's words in chat, relayed by the orchestrator about Important #1 of the ai-review on
  PR #51: "Merge without live proof"): for this item only, the owner waived the CLAUDE.md rule that a Workday change
  must pass `npm run test:workday-live` (`ℹ fail 0`) before merge. The live runs could not exercise this change
  (Alkami and Green Dot already applied to, Highmark sign-in is an on-hold bug, Summit Racing not in `postings.json`).
  The rule stays in force for every other item.

## Risk
Medium: changes repair behaviour on every Workday page with job and school boxes. Easy to undo (one function).

## Out of scope
- Typing a MM/YYYY value into a year-only box.
- Filling the missing school dates.
