---
id: 20261127-workday-click-submit-applied
---

# Plan: On Workday, clicking Submit marks the job Applied

## Approach
After the Workday filler clicks Submit, it now decides the result with one small function. If Workday shows its own
error text, the job stays needs-you ("The site did not take it: …"). Otherwise it is submitted (Applied), with a
reason that says whether a thank-you message was seen. Nothing before the click changes.

Technical: add `export function afterSubmit({ body, errors })` in `smart-filler/src/engine.js` next to `DONE`, and
call it at the one place after the Submit click (today `engine.js:2280-2281`). Re-sync the extension copy with
`node filler/workday/sync-engine.mjs`. Update the three README passages.

## Interface
- `afterSubmit({ body = '', errors = '' }) -> { status, reason }` exported from `smart-filler/src/engine.js`
  (and its byte-identical copy `filler/workday/engine/engine.js`).
  - `errors` non-empty (Workday's own error text, read during the existing post-click settle) →
    `{ status: 'needs_human', reason: 'The site did not take it: ' + errors }`
  - else `DONE.test(body)` → `{ status: 'submitted', reason: 'The site confirmed the application.' }`
  - else → `{ status: 'submitted', reason: 'Clicked Submit; on Workday a Submit click counts as Applied.' }`
  - No CAPTCHA or email-code check after the click.

## Size budget
- Files to change: 4 (`smart-filler/src/engine.js`, `filler/workday/engine/engine.js` by sync, `README.md`, this plan)
  plus the acceptance test file.
- Lines added/removed: ~15 code, ~5 README.
- New libraries: none.

## Steps (in order)
1. `smart-filler/src/engine.js`: add `afterSubmit`; replace the two lines after `settle(...)` with
   `const done = afterSubmit(state); return result(done.status, done.reason);`. The old message
   "Clicked Submit, but no confirmation showed." disappears.
2. `node filler/workday/sync-engine.mjs` to re-copy the engine into the extension.
3. `README.md`: status table `Applied` row, Auto Submit rule, Workday paragraph, wording from spec requirement 5.
4. Run `npm test` in smart-filler (includes the copy check), the syntax check, and `npm run test:workday-live`
   without `--submit`.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `smart-filler/test/acceptance-20261127-workday-click-submit-applied.test.js` (no confirmation, no error → submitted) |
| AC-2 | same file (confirmation text → submitted, "The site confirmed the application.") |
| AC-3 | same file (error text → needs_human, "The site did not take it:") |
| AC-4 | same file: grep `smart-filler/src` and `filler/workday/engine` for the old message |
| AC-5 | `smart-filler/test/workday-plain.test.js` copy check |
| AC-6 | same acceptance file: README contains the new wording |
| AC-7 | owner's own `--submit` run (agents never pass `--submit`) |

## Risks
- Riskiest step: the rule itself. If Workday fails silently with no error text, the job says Applied and is never
  retried (spec concern 1, owner's choice).
- CAPTCHA or email code after Submit (spec concern 3): the engine reads blockers and CAPTCHA only before the click.
  After the click only Workday's error text is read, so a CAPTCHA or email code alone counts as Applied. Owner's decision.
- What could break: nothing before the click is touched, so no new application can be sent that wasn't before.

## Options considered and rejected
- Better matching of Workday's thank-you text: out of scope, owner chose "Click = Applied".
- A CAPTCHA or email-code check after the click: the owner said no.

## Rollback
Revert the PR on GitHub. Workday goes back to needing a seen confirmation.

## Divergences
- **Owner's change at plan approval (2026-11-27), relayed with their words:** "I don't want the code to check for
  anything hit click and pass". On Workday a Submit click is always `submitted` (Applied), even when Workday shows
  error text afterwards. This overrides spec requirement 1's error case and AC-3 (which now expects `submitted`), and
  answers Flagged concern 2. README text becomes "On Workday, a Submit click counts as Applied". Every check before
  the click stays. Recorded in `spec.md` under *Flagged concerns*.
- **Owner revised it the same day, replacing the change above:** "okay it can looks for these while waiting then go,
  if they don't appear still count as applied". During the existing settle wait, Workday error text → `needs_human`;
  otherwise `submitted`. Spec requirement 1 and AC-3 apply as merged. No CAPTCHA or email-code check after the click.
- **Owner-approved test change (owner, chat, 2026-11-27, "Yes"):** two locked tests in
  `smart-filler/test/acceptance-20261127-workday-click-submit-applied.test.js` were written for the first change.
  The error-text test now expects `needs_human`; the CAPTCHA/email-code test drops its error case.

- Size: budget ~15 code + ~5 README lines; actual 19 added, 7 removed across `smart-filler/src/engine.js`, its copy and
  README (whole branch with tests and work docs: 7 files, +252/-7).
- **Review answers (owner, chat, 2026-11-27, PR #45):** (1) the wait after Submit: "2.5 seconds". After the click
  the filler keeps reading the page for errors until 2.5 seconds have passed since the click (the 15-second settle cap
  stays); new `watchAfterSubmit` in `smart-filler/src/engine.js`, plain test `smart-filler/test/after-submit-wait.test.js`.
  (2) AC-7: "Skip the test". The owner won't do a `--submit` run for this PR; AC-7 is skipped by the owner.
- Review nits applied: confirmation text is checked before errors (main's order); reason text is now the spec's
  "Clicked Submit; Workday showed no error." (the earlier wording divergence is gone); README `NeedsHuman` and
  `Unconfirmed` rows say "not on Workday"; the engine comment says only Workday addresses reach it.

- 2026-11-27 Plan committed
- 2026-11-27 Owner approved the plan with a change (no checks after the click); recorded under Divergences
- 2026-11-27 Implemented afterSubmit, re-synced the extension copy, updated README
- 2026-11-27 Owner revised the rule (Workday error after the click → Needs you); owner approved changing two locked tests
- 2026-11-27 Tests: smart-filler `npm test` ℹ pass 198 ℹ fail 0; syntax check rc=0. Live run (no --submit, run 2026-11-27T17-33-02-509Z): pass 4, fail 1 (AC-6 of 20261123), skipped 3. All three postings stopped before Review for reasons outside this change: Alkami and Green Dot are already applied (Green Dot's page says "You applied for this job on November 27, 2026", no Apply button, so "page 2: no Next button found"); Highmark is the known school bug (on hold). This change only runs after a Submit click, which the live test never makes.
- 2026-11-27 Verify round 1: FAIL (INCOMPLETE): AC-1 to AC-6 PASS; AC-7 UNVERIFIED, the owner's own --submit run (agents never pass --submit), which no code change can close. Evidence check: every cited test re-ran and passed; locked-test change accepted with the owner's approval; 1 problem (AC-7 not PASS). No second round.
- 2026-11-27 Simplifier: nothing to simplify. Closed out plan and intent; opening PR
- 2026-11-27 Review fixes: round 1 (2.5-second error wait, AC-7 skipped by the owner, nits 1-4)
- 2026-11-27 Verify round 2: FAIL (INCOMPLETE): AC-1 to AC-6 PASS (npm test ℹ pass 204 ℹ fail 0); AC-7 UNVERIFIED, skipped by the owner ("Skip the test"). Evidence check: 1 problem (AC-7 not PASS). Live run not repeated: my 09:33 run's windows still hold the profiles (closing them was not permitted), and these postings can't reach Review.
