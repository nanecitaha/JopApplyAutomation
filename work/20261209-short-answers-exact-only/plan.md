---
id: 20261209-short-answers-exact-only
---

# Plan: Short answers match only exactly or through a saved list of short forms

## Approach
A saved answer of one or two letters/digits ("No" is two, "CA", "N", "Y") will pick an option only when the option
says exactly the same thing, or when the saved short-form list says they mean the same (CA = California, N = No).
Otherwise the matcher gives up (-1), and the existing path hands the field to the AI field agent or leaves it for
the owner. Longer answers keep today's matching. The accent-erasing rule from PR #69 is removed.

Technical: in `bestOption` (`filler/lib/match.js`), right after `a = normalize(answer)`, if `a.length <= 2`:
`return options.findIndex(o => normalize(o) === a || normalize(o) === SHORT_FORMS[a])` (with `Object.hasOwn`
guard). Rename `US_STATES` to `SHORT_FORMS`, add `y: 'yes', n: 'no'`. Delete `p` and use `t` in its two places.

## Interface
- `bestOption(options, answer, hints) -> index | -1` (unchanged signature, exported as today)
- `SHORT_FORMS` table inside `filler/lib/match.js` (internal; not exported)

## Size budget
- Files to change: 1 code file (`filler/lib/match.js`) plus the acceptance test
- Lines added/removed: ~10 in match.js
- New libraries: none

## Steps (in order)
1. `filler/lib/match.js`: rename `US_STATES` → `SHORT_FORMS`, add `y`/`n`; add the short-answer early return in
   `bestOption`; remove `p`/`legacyNormalize` use from `bestOption`.
2. Run `node filler/test-harness/match-tests.js`, the acceptance test, and the Workday live run.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1..AC-8, AC-10 | `filler/test-harness/acceptance-20261209-short-answers-exact-only.js` |
| AC-9 | `node filler/test-harness/match-tests.js` |
| Real-world | `cd smart-filler && npm run test:workday-live` ends `ℹ fail 0` |

## Risks
- Riskiest step: short answers that used to match loosely (e.g. "Y" → "Yes, I am authorized") now return -1 and go to
  the AI / owner. That is what the owner asked for; existing match-tests show whether any current check relied on it.
- What could break: a Workday dropdown that only had a long "Yes, …" option for a bank answer "Y"; it now goes to
  the field agent instead.

## Options considered and rejected
- Keeping word-start matching but without accent erasing: rejected by the owner ("no cutting words").

## Rollback
Revert the PR on GitHub.

## Divergences
None.

## Progress
- 2026-12-09 Plan committed
