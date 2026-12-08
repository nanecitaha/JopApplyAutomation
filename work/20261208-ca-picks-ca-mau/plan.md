---
id: 20261208-ca-picks-ca-mau
---

# Plan: Saved answer "CA" picks "Cà Mau" instead of California

## Approach
The option matcher now knows the US state and territory codes. A saved answer like "CA" or "NY" picks the option whose
name is that state's full name ("California", "New York"), as a perfect match. And a one- or two-letter answer no
longer wins the "option starts with the answer as a word" rule just because removing accents made the option's first
word look the same ("Cà Mau" → "ca mau"): for short answers that rule compares the option as written, accents kept.

Technical detail, all in `bestOption` in `filler/lib/match.js`:
- A `US_STATES` map (two-letter code → lower-case full name, 50 states + DC + PR, GU, VI, AS, MP).
- If `a` (normalized answer) is a key and the option's normalized text equals the full name, score 1.
- The prefix rule (`t.startsWith(a + ' ') || a.startsWith(t + ' ')`) uses, when `a.length <= 2`, the option lower-cased
  without accent folding (`String(o).toLowerCase().trim()`), so "cà mau" does not start with "ca ".

## Interface
- `JAFMatch.bestOption(options, answer, hints) -> index | -1` (unchanged signature; new behaviour per AC-1..AC-3).

## Size budget
- Files to change: 1 code file (`filler/lib/match.js`) plus the acceptance test file.
- Lines added/removed: ~15 in match.js.
- New libraries: none.

## Steps (in order)
1. `filler/lib/match.js`: add `US_STATES`; in `bestOption`, the state-code exact match and the unfolded prefix check for short answers.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `filler/test/acceptance-20261208-ca-picks-ca-mau.test.js` (CA among states and Vietnamese provinces → California) |
| AC-2 | same file (CA with only Cà Mau / Cao Bằng → -1) |
| AC-3 | same file (NY → New York) |
| AC-4 | `node filler/test-harness/match-tests.js` → `All 79 checks passed.` |

## Risks
- Riskiest step: the short-answer prefix change. A two-letter answer that relied on an accented first word now matches less; that is the point of requirement 2.
- What could break: a short answer like "US" or "No" matching an option such as "US Citizen" — still works, because without accents the raw text starts with the same word. Yes/No are scored by earlier rules.
- Workday (`smart-filler`) calls the same `bestOption`, so it gets the fix too; it does not change Workday's own state recovery (`smart-filler/src/recovery.js`, another work item's file).

## Options considered and rejected
- Importing the state map from `smart-filler/src/recovery.js`: the extension can't import Node modules, and that file belongs to another work item.
- Dropping accent folding for all answers: breaks "Málaga" = "Malaga", which the match tests check.
- A Greenhouse-only rule: the owner's rule says fix the generic engine.

## Rollback
Revert the PR on GitHub.

## Divergences
- The short-answer rule also had to cover the word-overlap fallback (`similarity`), not only the prefix rule: after the prefix fix, "CA" still scored "Cà Mau" 0.53 through shared word "ca". Both now use `legacyNormalize(o)` (accented letters dropped, not folded) for answers of 1–2 letters, instead of plain lower-casing.
- Size: match.js +17 / -3 (budget ~15). Whole branch: 7 files, +172 / -3, which includes the locked test, plan, verification and the real AtriCure option list kept as evidence.
- Live Workday run (`npm run test:workday-live`, no --submit): Acxiom reached Review; Flexera page.goto timeout, Highmark job closed, Summit stopped on My Experience From/To dates. None stopped at State; none of these touches non-ASCII option text with a 1–2 letter answer.

## Progress
- 2026-12-08 11:59 Plan committed
- 2026-12-08 Failing test committed (e0286ef): AC tests 1 pass, 4 fail before the fix
- 2026-12-08 Fix applied in filler/lib/match.js: AC tests 5 pass, 0 fail; match-tests 105 checks passed
- 2026-12-08 Verify round 1: FAIL (INCOMPLETE: real-world Greenhouse check unverified; all 4 ACs PASS, evidence-check passes)
- 2026-12-08 Real AtriCure State/Province list (4854 options) checked: main picks "Cà Mau" for CA, branch picks California (evidence/real-list-check.txt)
- 2026-12-08 Verify round 2: FAIL (INCOMPLETE: all 4 ACs PASS; only the in-extension Greenhouse form fill is left, which needs the owner. Fix mode off)
- 2026-12-08 Simplifier: no changes. Re-run: match-tests 105 passed, filler tests 8 pass 0 fail, evidence-check holds up. Intent status done; PR opened
