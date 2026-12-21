---
id: 20261220-signup-marketing-i-agree
---

# Plan: The account creator ticks Accenture's marketing "I Agree" box

## Approach
A box labelled only "I agree", "I accept" or "I understand" says nothing by itself. So before ticking one, the creator
reads the text that belongs to it, and when that text asks to receive information, surveys, news, offers, marketing or
job opportunities, treats the box like any other marketing box: left unticked, or the run stops if the site requires it.

Technical detail, from the live Accenture page (read 2026-12-20, nothing typed or sent):
- The box is wrapped 6 levels deep with only "I Agree" beside it. The first wrapper with more text is the `<form>`
  itself (739 characters). It holds a privacy notice as well as the marketing sentence just above the box.
- So `nearBox`'s `context` can be the whole form, shared by every box in it. Judging a box by all of it would leave a
  privacy "I agree" box unticked because of another box's marketing sentence.
- `nearBox` therefore also returns `own`, the text that belongs to this box: the wrapper's text when the wrapper holds
  no other field, otherwise the text between the previous field (and its label) and this box. When that is empty, `own`
  is `context`.
- A new word list, `OPT_IN`, holds the opt-in wording. It asks for opt-in phrases ("to receive information", "about new
  job opportunities"), not the bare words, because privacy notices also say "information" and "job opportunities".

## Interface
Nothing new is exported. `createAccount(page, { url, email, password, acceptTerms, repair, log, ... })` keeps its
arguments, results and messages:
- log line `Left the box "<label>" unticked.`
- stop message `The sign-up form requires the box "<label>", and marketing or text-message boxes are never ticked.`
- retry stop message `The site requires the box "<label>" before creating the account, and it was not ticked: it is a marketing, job-alert or text-message box.`

## Size budget
- Files to change: ~5, besides the work item and the test
- Lines added/removed: ~50, counting the extension's identical copy (~20 of its own in `signup.js`)
- New libraries: none

## Steps (in order)
1. `accounts/src/signup.js`: add `OPT_IN`; return `own` from `nearBox`; use both in `fillSignup` (a label, or the own
   text of a short label) and in `tickRequiredBox`.
2. `node filler/workday/sync-engine.mjs`: refresh `filler/workday/accounts/signup.js`.
3. `README.md` and `docs/site-accounts.md`: one sentence each, saying a short "I agree" box is judged by its own text.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `accounts/test/acceptance-20261220-signup-marketing-i-agree.test.js::test_ac1_...` |
| AC-2 | `accounts/test/acceptance-20261220-signup-marketing-i-agree.test.js::test_ac2_...` |
| AC-3 | `cd accounts && npm test`: `fail 0` |
| Real page | the changed rules run on Accenture's Create Account page, without sending; `npm run test:workday-live` |

## Risks
- Riskiest step: deciding which text belongs to a box when the whole form is one wrapper.
- What could break: a required privacy box whose own notice uses opt-in wording is left unticked and the run stops,
  naming the box. That is the safe direction.

## Options considered and rejected
- Adding "job opportunities" and the rest to `NOT_TERMS`, as the spec's design sketches: that list is also checked
  against the whole form's text, so privacy boxes ticked today could stop being ticked. A separate list, checked
  against the label and the box's own text only, leaves those paths alone.
- Checking `context` instead of `own`: fails on a form with a privacy box and a marketing box.
- Asking the AI about every short label: the spec keeps the AI question unchanged.

## Rollback
Revert the PR on GitHub.

## Divergences
- `OPT_IN` is its own list instead of additions to `NOT_TERMS` (the spec's design sketch), for the reason under *Options considered*.
- The live run did not end `fail 0`: the Highmark posting is closed (see *Progress*).
- Size: budget ~50 lines in ~5 files; actual +66 -12 in 4 files (the extension copy doubles `signup.js`), besides the tests and work item.
- Review nits 1 and 3 fixed (more opt-in wording, narrowed in round 2; boxes named by an aria label, or "I agree (optional)"), with `accounts/test/signup-opt-in-wording.test.js`. Nit 2 keeps its behaviour until the owner decides. Nit 4 (text below its box) is left: around any one box, "box, text, box, text" and "text, box, text, box" look the same, so a simple guess could break boxes handled correctly today. No real site is known to use the first layout.
- Round 2 finding fixed: the wording added for nit 1 also matched privacy and terms sentences. It is now its own list, `MAYBE_OPT_IN`, which counts only when the text has no terms or privacy wording. Trade-off: a marketing sentence in that wording that shares its text with a privacy notice is ticked.

## Progress
- 2026-12-20 Plan committed
- 2026-12-20 Failing tests written by the test-writer and locked (6 fail for the missing rule; the AC-2 guard passes)
- 2026-12-20 Implemented; the locked tests pass
- 2026-12-20 `accounts` tests, run file by file in a scratch clone whose `main` is `origin/main`: pass 49, fail 0. In this checkout `test_ac7_the_ai_checkbox_question_is_unchanged` (20261203) fails only because local `main` is behind `origin/main` (known, bug-hunt-20261220)
- 2026-12-20 Live Workday run (no --submit): pass 6, fail 2, skipped 5. Both failures are the closed Highmark posting, and Summit Racing stops on From/To dates; both are recorded in earlier items. Every site already had an account, so the sign-up form was not exercised
- 2026-12-20 Simplifier: no edits needed
- 2026-12-20 Verify round 1: FAIL (INCOMPLETE: AC-1, AC-2 and AC-3 pass; only the live run's fail 0 is open, blocked by the closed Highmark posting, so another round would not change it)
- 2026-12-20 Review fixes: round 1
- 2026-12-20 Live Workday run 2, on the review fixes (no --submit): pass 6, fail 2, skipped 5, the same Highmark and Summit results; no sign-up ran (`evidence/workday-live-2.txt`)
- 2026-12-20 Verify round 2: FAIL (INCOMPLETE: AC-1, AC-2 and AC-3 pass; the real-world check is still open for the same reason as round 1)
- 2026-12-20 Review fixes: round 2
- 2026-12-20 Verify round 3: FAIL (INCOMPLETE: AC-1, AC-2 and AC-3 pass; the real-world check is still open because no live run makes a new account)
