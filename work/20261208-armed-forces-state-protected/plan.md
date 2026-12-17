---
id: 20261208-armed-forces-state-protected
---

# Plan: Workday treats "State" as a protected (veteran/identity) question

## Approach
The US State list includes three military-mail "states": Armed Forces Americas, Armed Forces Europe and Armed Forces
Pacific. The protected-question check reads the options too, sees "armed forces", and treats State like a veteran
question. The fix: when the check reads the options, it skips options that are exactly these military-mail state names.
Everything else is unchanged: the question's own words still count, and every other option still counts. So
"Are you a veteran … Armed Forces?" stays protected, and State becomes ordinary.

Technical: add `MILITARY_MAIL_STATE = /^\s*armed forces (americas|europe|pacific|africa|canada|middle east)\b/i` and a
helper `optionText(field)` that joins the options minus those matches. `isProtected` and `classifyQuestion` use
`optionText(field)` in place of `(field.options || []).join(' ')`. Same edit in both copies, which stay byte-identical.

## Interface
- `isProtected(field) -> boolean` (unchanged signature) in `smart-filler/src/recovery.js` and `filler/workday/engine/recovery.js`
- `classifyQuestion(field) -> 'identity' | 'strict' | 'ordinary'` (unchanged signature), same two files

## Size budget
- Files to change: 2 code files (+ 1 acceptance test file, plan, verification)
- Lines added/removed: ~10 code lines
- New libraries: none

## Steps (in order)
1. `smart-filler/src/recovery.js`: add `MILITARY_MAIL_STATE` and `optionText`; use it in `isProtected` and `classifyQuestion`.
2. `filler/workday/engine/recovery.js`: copy the same file (they are identical today).
3. Run `npm test` in smart-filler, the match harness, then `npm run test:workday-live` (never `--submit`).

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `smart-filler/test/acceptance-20261208-armed-forces-state-protected.test.js` (both copies) |
| AC-2 | same file: veteran / Armed Forces question stays protected + identity (both copies) |
| AC-3 | same file: "Veteran status" with protected-veteran options stays protected (both copies) |
| AC-4 | `cd smart-filler && npm test` and `npm run test:workday-live` print `ℹ fail 0` |

## Risks
- Riskiest step: changing an AI safety check. A veteran question whose only "armed forces" words are in an option that
  is exactly a military-mail state name would no longer be caught by the options alone. Real veteran questions say
  "veteran" or "armed forces" in the question or in other options, so they stay protected (AC-2, AC-3).
- `server/ai.py classify_question` has the same option-reading logic. It is not in this spec's areas; noted as a follow-up.

## Options considered and rejected
- Stop reading options for the protected check altogether: too broad; option-only signals (e.g. "I am a protected
  veteran") would be lost. Rejected.
- Treat any question that says "state/province/region" as ordinary: "State your veteran status" would slip through. Rejected.

## Rollback
Revert the PR on GitHub.

## Divergences
- Size: 4 files, +124/-4 in all; code is +8/-4 across the two recovery.js copies (budget ~10). The rest is the plan, the test file and verification.md.
- AC-4 not met: the live run printed `ℹ fail 2` for reasons outside this change (Highmark job closed and its account already needs_human; Summit stops on My Experience From/To dates). State was not asked on any posting, so the "State shows California at Review" check could not be done live.
- 2026-12-08 the owner accepted AC-4 being unmet: "Yes, accept it" (recorded in spec.md, Flagged concerns).
- intent.md stays `status: ready` (not `done`) because AC-4 is open; the owner decides.
- 2026-12-16 the owner said "Close it out" in chat, so intent.md is now `status: done`, with AC-4 accepted as unmet.
- Simplifier step skipped: the code change is 8 lines with nothing to simplify.

## Progress
- 2026-12-08 Plan committed
- 2026-12-08 Failing tests committed and locked (4 of 8 fail: AC-1 in both copies)
- 2026-12-08 Fix committed: both recovery.js copies skip military-mail state options when checking protection
- 2026-12-08 smart-filler npm test: 249 pass, 3 fail; 2 were a missing Python env in the worktree (pass after linking it), 1 is pre-existing on main (postings.json lists 4 postings)
- 2026-12-08 Live run 1 collided with another worktree's live run (shared Chrome profiles); only Acxiom ran (ready)
- 2026-12-08 Live run 2 (no --submit): ℹ pass 6, ℹ fail 2. Acxiom and Flexera ready at Review. Highmark: job closed and account needs_human before the run; Summit: My Experience From/To dates left. Neither touches State or this change. State was not asked on any posting (addresses already saved on these accounts).
- 2026-12-08 Verify round 1: FAIL (AC-1..AC-3 PASS; AC-4 FAIL on live-run failures unrelated to this change)
- 2026-12-08 PR opened for the owner's decision on AC-4
- 2026-12-08 Owner accepted AC-4 unmet ("Yes, accept it"); recorded in spec and PR
- 2026-12-16 Closed out after PR #70 merged: intent.md set to `status: done`
