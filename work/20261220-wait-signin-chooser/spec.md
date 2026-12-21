---
id: 20261220-wait-signin-chooser
risk: medium
areas:
  - filler/workday/run.js
  - smart-filler/src/cli.js
  - smart-filler/src/engine.js            # emailSignIn, if it is reused for the check
---

# Spec: "Waiting for you to sign in" ends on Workday's sign-in chooser

## Summary
The wait for a person to sign in ends as soon as no password box is visible. Workday's "Sign in with Google /
Sign in with email" chooser has none, so the run thinks it is signed in and loops. The wait will also require the
sign-in chooser to be gone.

## Requirements
1. `waitForPerson` (extension and batch) treats the page as signed in only when it has no visible password box
   **and** no sign-in chooser button (a visible button whose label is "Sign in with email", or that the engine's
   existing `emailSignIn` test matches).
2. Otherwise it keeps waiting, checking every 2 seconds, up to the same limit, and ends the same way it does today
   when time runs out or the person stops the run.

## Design
Reuse the engine's existing chooser test (`emailSignIn`, already used by `signInAgain` and `signInWith`) in the
page check of both `waitForPerson` copies.

## Acceptance criteria
- AC-1: On the Accenture apply page above, signed out, the check used by `waitForPerson` reports "still waiting"
  (it reports "Signed in: filling…" today).
- AC-2: On a page with no password box and no sign-in chooser, the check reports signed in (no change from today).
- AC-3: `node filler/test-harness/match-tests.js` passes, and the smart-filler tests pass (`ℹ fail 0`).

## Real-world check
- Real input: the Accenture apply page above, signed out (read only, nothing typed).
- End-to-end check: `cd smart-filler && npm run test:workday-live` (stops at Review; never `--submit`).

## Policies applied
None.

## Flagged concerns
- The project has no mock Workday tests (owner's rule). AC-1 is checked on the live page, as in the intent.
- Owner, 2026-12-20: "Allow the window". Each `npm run test:workday-live` run also opens the Accenture page above in a
  visible Chrome window, signed out, with nothing typed or clicked (a headless browser gets a "Security Check"). This
  overrides, for this one page, the rule that the live command contacts only the listed postings, Gmail and the local
  server (20261123-workday-real-url-tests, AC-2). Nothing is ever filled there.
- Owner, 2026-12-20: "Allow 4 postings". The postings-count test of 20261123-workday-real-url-tests (AC-3) accepts 2 to 4
  postings instead of 2 or 3; `postings.json` stays as it is. It is a locked test from another item, changed here.
- Owner, 2026-12-20: "Unlock and edit". That test and this item's own live test were unlocked for two edits: the count
  above, and the live look's field `visiblePasswordBoxes` renamed to `visibleSignInBoxes`, because the live run record
  may hold no field named "password". What the tests check about sign-in is unchanged.

## Risk
Medium: the wait is on the main Workday path. A check that is too strict would keep waiting after a real sign-in;
AC-2 guards that.

## Out of scope
- Why the saved password was refused right after sign-up.
