---
id: 20261220-wait-signin-chooser
---

# Plan: "Waiting for you to sign in" ends on Workday's sign-in chooser, so the run loops at sign-in

## Approach
Smart Filler has two copies of "wait until the person has signed in" (one for the Chrome extension, one for batch
runs). Both only ask "is a password box showing?". They will both ask one shared question instead: "is a password box
showing, or is the 'Sign in with email' choice showing?". While either is there, the wait goes on.

The shared question is a small function in the engine, `signedIn(page)`. It reads the page with the engine's own page
reader (`readPage`, through `look`) and uses the engine's own chooser test (`emailSignIn`), so the wait and the
engine always agree about what a sign-in page is. If the page can't be read (for example, mid-navigation), it
answers "not signed in", as today. The loop around it (2-second checks, 10-minute limit, Stop, closed window, alarm)
does not change.

## Interface
- `smart-filler/src/engine.js`: `export signedIn(page) -> Promise<boolean>`. `page` is a Playwright page (or the
  extension's own page object, which has the same `evaluate`). `true` only when no password box is visible **and** no
  visible button is labelled "Sign in with email" (any case). `false` when the page can't be read. It types and
  clicks nothing.
- `filler/workday/engine/engine.js`: the same file, copied by `node filler/workday/sync-engine.mjs`.
- `waitForPerson` in `filler/workday/run.js` and `smart-filler/src/cli.js` is internal (not exported). Each calls
  `signedIn(page)` every 2 seconds and says "Signed in: filling…" when it is `true`.

## Size budget
- Files to change: 4 (listed in Steps), plus tests and the work item's own documents
- Lines added/removed: ~25
- New libraries: none

## Steps (in order)
1. `smart-filler/src/engine.js`: add and export `signedIn(page)` next to `signInAgain`.
2. `filler/workday/engine/engine.js`: run `node filler/workday/sync-engine.mjs` (copies the file; no hand edits).
   It also copies `accounts/src/signup.js`, which must come out unchanged here.
3. `filler/workday/run.js`: `waitForPerson` uses `signedIn(page)` in place of its own password-box count.
4. `smart-filler/src/cli.js`: the same.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | A live test in `smart-filler/test/live/acceptance-20261220-wait-signin-chooser.test.js`: opens the real Accenture apply page signed out (fresh browser, nothing typed or clicked), waits for the chooser, and expects `signedIn(page)` to be `false`. `npm test` does not run it (owner's rule: no mock Workday pages, no live test in `npm test`). |
| AC-2 | `smart-filler/test/acceptance-20261220-wait-signin-chooser.test.js`: a plain, non-Workday page with no password box and no chooser gives `true`. |
| AC-3 | `node filler/test-harness/match-tests.js` and `cd smart-filler && npm test` |

End to end: `cd smart-filler && npm run test:workday-live`, stopping at Review, never `--submit`, and only when no
other live run is in progress (the owner has one real Workday account).

## Risks
- Riskiest step: the check being too strict, so that the wait never ends after a real sign-in. Only the exact label
  "Sign in with email" counts, which a signed-in page doesn't show; the header's "Sign In" button is not counted.
- What could break: `readPage` ignores a password box that is fully see-through, which the old check counted. The
  engine already uses `readPage` to decide whether it is on a sign-in page, so the two now agree.
- As today, a page with neither a password box nor the chooser (such as Google's own email step after "Sign in with
  Google", or a page still drawing itself) counts as signed in. The spec doesn't ask for more.

## Options considered and rejected
- Copy a second DOM check into both `waitForPerson` functions (rejected: two more copies of a test the engine has).
- Also wait while the header shows "Sign In", as the intent mentions (rejected: the accepted spec's requirement 1
  leaves it out, and the header could show it on pages the run can fill without an account).

## Rollback
Revert the PR on GitHub. No data or settings change.

## Divergences
- AC-1's live look is a helper (`smart-filler/test/live/signin-chooser.js`) that `run.js` calls, not a test file that
  opens the page itself: an older locked test forbids live test files from loading Playwright or the engine.
- The look uses a visible Chrome window (owner: "Allow the window"), because Accenture refuses a headless one.
- Two locked tests were changed with the owner's OK ("Allow 4 postings", "Unlock and edit"): the postings-count test of
  20261123-workday-real-url-tests now accepts 2 to 4; and `visiblePasswordBoxes` was renamed to `visibleSignInBoxes` in
  this item's live look and test. The older item's own spec still says "2 or 3", and its report still cites the test's
  old name: editing that folder makes the evidence check re-judge the whole merged item. The approval is in this spec.
- Size: code is 4 files, 12 lines added and 8 removed, against a budget of ~25. Tests, evidence and documents bring the
  whole branch to 14 files, about 380 lines added.

## Progress
- 2026-12-20 21:45 Plan committed
- 2026-12-20 21:50 Tests written by the test-writer, 6 of 6 fail because signedIn is missing; not committed yet. Blocked on the owner: Accenture answers a headless browser with HTTP 429 ("Security Check"), so AC-1 needs the owner's OK for a visible, signed-out, read-only window, or another way to check it. Also: test_ac3_postings_list_has_2_or_3_workday_postings already failed before this item (postings.json lists 4).
- 2026-12-20 22:06 Owner allowed the visible window for AC-1; the builder made that one switch in signin-chooser.js. Recorded in spec.md, Flagged concerns.
- 2026-12-20 22:06 Implemented signedIn and used it in both waitForPerson copies; AC-1 (live look) and AC-2 tests pass
- 2026-12-20 22:17 smart-filler suite 267 pass, 3 fail: 2 needed server/venv in this worktree (installed, re-run), 1 is the 2-or-3 postings test. Live run: 6 pass, 3 fail: 2 are the closed Highmark posting, 1 is the new helper's field name visiblePasswordBoxes, which 20261123's live test_ac10 refuses. Fix mode blocks both test edits; waiting for the owner's OK to unlock.
- 2026-12-20 22:19 Owner: "Unlock and edit". The test-writer made the two approved test edits; fix mode is back on.
- 2026-12-20 22:23 Live run 2 (stopped at Review): 7 pass, 2 fail, 5 skipped; both fails are the closed Highmark posting. Output in evidence/workday-live.txt
- 2026-12-20 23:15 Verify round 1: PASS (this item's 3 criteria). evidence-check.sh still reports 7 problems, all for 20261123-workday-real-url-tests: it is checked because its spec line changed here, and it was merged with accepted failures (AC-6 FAIL, AC-7 UNVERIFIED).
- 2026-12-20 23:16 Simplifier: nothing to change. Closed out; opening the PR
- 2026-12-20 23:30 Review fixes: round 1. Restored the older spec's line (finding 1) and corrected why the two live tests fail (nit 1). evidence-check.sh: all evidence holds up
