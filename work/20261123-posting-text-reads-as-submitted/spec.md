---
id: 20261123-posting-text-reads-as-submitted
risk: medium
areas:
  - smart-filler/src/engine.js
  - filler/workday/engine/engine.js
  - smart-filler/test/
---

# Spec: A Workday posting that mentions a submitted application is recorded as Applied

## Summary
The Workday filler can mistake a job posting for a confirmation page when the posting's text says something like
"once your application has been submitted". The job is then recorded as Applied without being filled or sent. The
filler will only report "submitted" after the application has actually started.

## Requirements
1. On the first page of a run (the job posting), and on any page before the application's first step, confirmation
   words never end the run as `submitted`.
2. After Submit is clicked in this run, the confirmation check works as today.
3. A page with a step bar or form fields is never a confirmation, as today.

## Design
In `fillRun` (`smart-filler/src/engine.js`), only take the early `DONE` check once the run has left the posting: a
step has been seen (`state.step.n`), or Apply/Apply Manually has been pressed, or a sign-in was done. The check after
Submit (`:2198`) is unchanged. Then run `node filler/workday/sync-engine.mjs` so the extension's copy matches.

## Acceptance criteria
- AC-1: The failing test in `intent.md` passes: the posting with "Once your application has been submitted, …" goes
  on to the application (status is not `submitted`), and the control still does.
- AC-2: The mock's `/done` page is still reported as `submitted` after a run that clicked Submit (the existing Auto
  submit tests in `smart-filler/test/` pass).
- AC-3: `smart-filler/test/extension-workday.test.js` passes (the extension's copy matches its source).
- AC-4: `cd smart-filler && npm test` has `ℹ fail 0`.

## Real-world check
- Real input to test with: a saved copy of a real Workday posting page with a confirmation-like sentence added to its
  description, in `smart-filler/test/fixtures/`.
- End-to-end check: the mock Workday site, never submitting.

## Policies applied
README: Rules for Auto Submit ("`Applied` means a confirmation was seen").

## Flagged concerns
- This touches when a run counts as submitted, which feeds the Applied status. The change is stricter only: fewer
  pages count as confirmations. The owner should confirm that a rerun opened directly on an old confirmation page
  may now end as Needs you instead of Applied.

## Risk
Medium: the Workday engine's main loop, and the Applied record. The change is small and only removes a false
positive.

## Out of scope
- The extension's Manual-batch watcher (`SUBMITTED_TEXT`), which runs only after Review.
