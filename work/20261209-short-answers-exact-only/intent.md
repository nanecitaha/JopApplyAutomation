---
id: 20261209-short-answers-exact-only
title: Short answers match only exactly or through a saved list of short forms; else the AI tries, then the owner
type: bugfix
status: draft
originator: owner
created: 2026-12-09
---

# Intent: Short answers match only exactly or through a saved list of short forms

## Problem
The fix for "CA" picking "Cà Mau" (work item 20261208-ca-picks-ca-mau, PR #69) made the option matcher cut a
short answer's options into pieces and erase their accents. Now a saved "No" picks the town "Séno" (it becomes
"s no"), and "N" picks "Hà Nội" (it becomes "h n i"). Checked on main:
- "No" from [Séno, Bamako, Kayes] → Séno
- "N" from [Hà Nội, Hồ Chí Minh] → Hà Nội

The owner, in chat on 2026-12-09:
- "we can't do it like that" (no cutting words or erasing accents to match)
- "we can save this known short form"
- "Let AI try first"

## Proposed outcome
For a short saved answer (one or two letters, like "CA", "NY", "N", "Y"):
1. An option that is exactly the answer is chosen.
2. Otherwise, an option that the saved list of short forms says means the same is chosen. Examples: CA = California,
   NY = New York, Y = Yes, N = No.
3. Otherwise, no option is chosen by the matcher. When the AI is on, the field agent (the AI) tries to pick the option
   that means the same.
4. If the AI doesn't fill it, the field is left for the owner.

The list of short forms lives in one place, so the owner can ask for more to be added later (for example "UK =
United Kingdom").

## Affected users and systems
The extension's option matcher (`filler/lib/match.js`). The Workday filler (`smart-filler/`, `filler/workday/`)
uses the same matcher.

## Constraints
- No cutting words into pieces and no erasing accents in order to match a short answer.
- An option the filler chose that isn't the owner's own words stays marked for the owner to check, and is not
  saved to the answer bank (already true since 20261208-autosave-overwrites-bank).
- The AI safety checks and the Auto Submit rules don't change.

## Out of scope
- How longer answers (three or more letters) are matched.
- The server's copy of the protected-question check, County filled from the job's city, and saving the site's
  error text. These are separate follow-ups.

## Open questions
None.
