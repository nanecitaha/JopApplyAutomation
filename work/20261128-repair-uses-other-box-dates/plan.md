---
id: 20261128-repair-uses-other-box-dates
---

# Plan: AI repair must not fill a job or school box with another box's saved answer

## Approach
When the filler puts a job or school into a numbered box, it will remember, for that box, what `experience.json`
said for each of the box's fields (or that it said nothing). The AI repair step then uses only that remembered value
as the field's "saved answer" for any field inside a job or school box. If `experience.json` had nothing, the repair
step does not call the AI for that field; it is marked "not in experience.json; only you can fill it" and left for
the owner. Fields outside job and school boxes work exactly as before (bank answer first, then a filled field whose
label ends the same).

Technical detail:
- `fillBox` records `ctx.boxValues.set(`${ctx.step}|${label}|${field.question}`, answer ?? '')` for every box field
  it visits (`label` is the box heading, e.g. "Education 1"; the "current" checkbox records "Yes"/"No"; a "To" skipped
  because the job is current records '').
- `recoverFields`: after `placeFields` has set `field.entry`, a field is a box field when `ctx.experience` is set,
  `ctx.entryStep === `${state.step.n}:${state.step.name}``, `field.entry` is non-empty and
  `ENTRY_PARTS.some(([, re]) => re.test(field.question))` (the same test the normal fill uses at engine.js:975).
  For a box field: `original = ctx.boxValues.get(key) || ''`; if empty, `skip(field, 'not in experience.json; only
  you can fill it')` and `continue` before any AI call or repair count. `bankAnswer`/`previous` are not used for it.
- Same edit, byte for byte, in `filler/workday/engine/engine.js` (the two files are identical today).
- `vetRepair` and every other safety check are untouched.

## Interface
No new exports. Observable behaviour (through the existing `fill`/`run` entry points the recovery tests already use):
- `ctx.repair(packet)` is **not** called for a box field whose `experience.json` value is missing.
- The recovery report entry for that field has `eligible: false` and
  `ineligible: 'not in experience.json; only you can fill it'`; the needs-human to-do line reads
  "(Not sent to the AI: not in experience.json; only you can fill it.)" and never "changes your saved answer".
- For a box field whose `experience.json` value exists but did not stick, `ctx.repair` is called with
  `packet.original` equal to that box's own `experience.json` value.
- A field outside job/school boxes: `packet.original` is the answer bank's answer, as before.
- Internal: `ctx.boxValues` (Map) on the run context.

## Size budget
- Files to change: 2 source files (+ 1 acceptance test file from the test-writer)
- Lines added/removed: ~15 per engine copy (~30 total), plus tests
- New libraries: none.

## Steps (in order)
1. `smart-filler/src/engine.js`: add `boxValues: new Map()` to the run ctx; record values in `fillBox`; use them in
   `recoverFields` for box fields, skipping with the plain reason when empty.
2. `filler/workday/engine/engine.js`: copy the same file over (they must stay identical; `diff` checks it).
3. Run `npm test` in `smart-filler`, `node filler/test-harness/match-tests.js`, syntax check, and the live Workday test.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `smart-filler/test/acceptance-20261128-repair-uses-other-box-dates.test.js` (AC-1 test) |
| AC-2 | same file (AC-2 test) |
| AC-3 | same file (AC-3 test) |
| AC-4 | same file (AC-4 test) |
| Real-world | `cd smart-filler && npm run test:workday-live` (stops at Review, never `--submit`) |

## Risks
- Riskiest step: the box-field test in `recoverFields`. If `field.entry` (from `boxLabels`) does not match the label
  `fillBox` used, a box field whose value exists would be wrongly skipped. Both come from the same numbered-heading
  rule, and `fillBox` re-finds its box by that same label, so they match.
- What could break: a box field that previously got a lucky bank answer via repair will now stop for the owner. That
  is the intended behaviour (Tier 2).

## Options considered and rejected
- Filtering bank entries by question wording ("From", "To") in repair: rejected, it would miss other parts and still
  allow another box's value via `previous`.
- Changing `vetRepair`: rejected, the intent and spec forbid touching the AI safety checks.

## Rollback
Revert the PR on GitHub.

## Divergences
- Size: source change is 24 added / 8 removed lines across the two engine copies (budget ~30). Tests add ~280 lines
  (generic acceptance file plus a live acceptance file read from the live run record).
- Live Workday check could not exercise this change: Alkami and Green Dot were already applied to on 2026-11-27
  (Workday shows "You applied for this job"), and Highmark sign-in fails (separate bug, on hold). No box-repair case
  came up, so the live AC checks skipped. Summit Racing (the spec's real input) is not in postings.json.
- Simplifier proposed one cosmetic edit (hoist a repeated map lookup); not applied, to keep the tested code as run.

## Progress
- 2026-12-03 Plan committed
- 2026-12-03 Fix committed (bfa78fa); smart-filler npm test 214/214, match-tests 105/105
- 2026-12-03 Verify round 1: FAIL (INCOMPLETE: AC-1..AC-4 PASS; live Workday run blocked by Gmail token preflight)
- 2026-12-03 Live Workday run 2026-12-03T22-55-37-615Z: ℹ pass 3 ℹ fail 2 ℹ skipped 6. All 3 postings needs_human: every AI call got http_401 from the Job Apply server ("Missing or wrong access key"); Highmark sign-in needs_human. Environment blocker, not this change. Waiting on owner.
- 2026-12-03 Live Workday run 2026-12-03T23-08-36-613Z (after owner fixed port 5070): ℹ pass 3 ℹ fail 2 ℹ skipped 6. Alkami and Green Dot: "You applied for this job on November 27, 2026", no form; Highmark: "Still on the sign-in form after signing in" (on-hold bug). Not caused by this change.
- 2026-12-03 Simplifier: no changes. evidence-check: all evidence holds up. Closed out; status done.
- 2026-12-03 Review fixes: round 1. Owner waived live proof for this item ("Merge without live proof"); recorded in spec.md Flagged concerns; verification.md updated with the real live runs; intent status kept done to match PASS-with-waiver.
- 2026-12-03 Owner switched to live proof ("yea I switch"): waiver text removed from spec.md; postings.json now Highmark + Summit Racing R007072 (Alkami, Green Dot removed: already applied).
- 2026-12-03 Live run 2026-12-03T23-19-19-587Z (Highmark + Summit): ℹ tests 11 ℹ pass 5 ℹ fail 2 ℹ skipped 4. Live AC-1 and AC-4 pass on Summit; live AC-2 skipped; failures are Highmark sign-in (on hold). Follow-up PR, since #51 merged first.
- 2026-12-03 Review fixes: round 2 (PR #52). AC-6 wording corrected (Summit fails AC-6 by design); owner acceptances ("Yes, accept") and Owner-approved test change for postings.json recorded in verification.md.
