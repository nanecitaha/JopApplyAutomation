---
id: 20261208-autosave-overwrites-bank
---

# Plan: Auto-save on Submit overwrites a saved answer with the filler's own wrong pick

## Approach
When the filler fills a choice field (dropdown, radio, buttons, checkboxes, searchable list) from an exact bank match,
it checks whether the option it chose is the saved answer's own words. If not (for example saved "CA", chosen "Cà Mau"),
the fill is shown as "to verify" (status `fuzzy`) instead of `filled`. Auto-save already never saves an unconfirmed
`fuzzy` fill, so the bank keeps "CA". If the person changes the field by hand, the page value no longer equals what the
filler put there, so it is saved as today.

Technical detail, all in `filler/content.js`:
- New helper `ownWords(entry, value)`: true when every chosen part of `value` (split on `;` for checkboxes) equals,
  after `M.normalize`, a part of `entry.answer`; or the answer is a bare yes/no and the option's first word is the same
  yes/no ("Yes" → "Yes, I am authorized"); or the option contains one of the entry's own `hints` (words the owner wrote).
- In `fill`, after a successful fill from an exact, non-verify match of a choice kind (`select`, `radio`, `buttons`,
  `checkbox`, `combo`): if `!ownWords(m.entry, getValue(f))`, status is `fuzzy` and the report entry gets `picked: true`.
- In `saveItems`, the "never save unconfirmed fuzzy" skip lets a `picked` field through only when its value differs
  from `autoValue` (the person changed it). It is then linked to the entry as today (`kind` is `exact`).

## Interface
No new exported names. Behaviour seen through the content script's message API (`callContent`):
- `fill` → the State item's `status` is `fuzzy` (not `filled`) when the chosen option isn't the saved answer's words.
- Clicking Submit/Next, or `save`, → no `saveItems` item for that field while it still holds the filler's pick; after
  the person picks another option by hand → `{ question: 'State', answer: '<their pick>', entryId: 'state' }`.

## Size budget
- Files to change: 1 code file (`filler/content.js`) plus 1 new test file (`filler/test/acceptance-20261208-autosave-overwrites-bank.test.js`).
- Lines added/removed: ~20 in content.js, ~100 in the test.
- New libraries: none (Playwright is already in `filler/node_modules`).

## Steps (in order)
1. Test-writer: `filler/test/acceptance-20261208-autosave-overwrites-bank.test.js` from the intent's reproduction (AC-1..AC-3); AC-4 is the existing match-tests harness.
2. `filler/content.js`: add `ownWords`, mark picked fills `fuzzy` + `picked` in `fill`.
3. `filler/content.js`: `saveItems` lets a picked field through only when the person changed it.
4. Run the filler test, `node filler/test-harness/match-tests.js`, `.claude/scripts/syntax-check.sh`.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `filler/test/acceptance-20261208-autosave-overwrites-bank.test.js` (Submit sends no item overwriting `state`) |
| AC-2 | same file (fill status for State is not `filled`) |
| AC-3 | same file (hand-picked "California" is sent on Submit) |
| AC-4 | `node filler/test-harness/match-tests.js` → `All 79 checks passed.` |

## Risks
- Riskiest step: deciding what counts as "the saved answer's own words". Too strict and many ordinary fills ("United
  States" → "United States of America") turn yellow "to verify"; too loose and "CA" → "Cà Mau" passes (it is a prefix
  match, so prefix matches can't count). Yes/no and owner hints are allowed to keep the common cases quiet.
- What could break: more fields show as "to verify" in the panel. Those are not saved until confirmed — the rule we want.
- Known side effect (not changed here, panel.js is outside this item): on a "to verify" card, "✗ Different question"
  records the question as not matching the entry. For a picked fill the question was right and the option wrong, so
  the owner should use the field itself (pick the right option) rather than that button. Flagged for a follow-up.
- Workday: Workday runs use `smart-filler/`, not this code path, so no Workday live run is needed; they share the bank,
  which this change protects.

## Options considered and rejected
- Skipping every auto-filled value whose page text differs from the saved answer in `saveItems` only, leaving status
  `filled` (rejected: AC-2 needs the fill flagged for review).
- A new status such as `picked` (rejected: the panel only knows `fuzzy` as "to verify", and panel.js is outside this item).
- Clearing the field instead of filling it (rejected: stops every application on harmless wording differences).

## Rollback
Revert the PR on GitHub. Only `filler/content.js` behaviour changes; no data is migrated.

## Divergences
None.

## Progress
- 2026-12-08 Plan committed
- 2026-12-08 Failing test committed (AC-1, AC-2 failed; AC-3, AC-4 guard)
- 2026-12-08 Fix in filler/content.js: picked options flagged fuzzy and not auto-saved; filler tests pass 7/7, match-tests 105/105
- 2026-12-08 Verify round 1: PASS
- 2026-12-08 Simplifier: no changes needed; evidence-check passes
- 2026-12-08 Size: filler/content.js +16/-3, new test file ~110 lines (budget ~20 and ~100): within budget
