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
  - Always `status: 'submitted'` (owner's change, see *Divergences*). Errors, CAPTCHA and email codes after the
    click don't change it.
  - Reason, for the log only: `DONE.test(body)` → 'The site confirmed the application.'; otherwise
    'Clicked Submit; on Workday a Submit click counts as Applied.'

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
| AC-3 | same file (error text → still submitted, owner's change) |
| AC-4 | same file: grep `smart-filler/src` and `filler/workday/engine` for the old message |
| AC-5 | `smart-filler/test/workday-plain.test.js` copy check |
| AC-6 | same acceptance file: README contains the new wording |
| AC-7 | owner's own `--submit` run (agents never pass `--submit`) |

## Risks
- Riskiest step: the rule itself. If Workday fails silently with no error text, the job says Applied and is never
  retried (spec concern 1, owner's choice).
- CAPTCHA, email code or Workday error after Submit (spec concerns 2 and 3): the engine reads blockers and CAPTCHA
  only before the click. After the click, nothing is checked, so any of these counts as Applied. Owner's decision.
- What could break: nothing before the click is touched, so no new application can be sent that wasn't before.

## Options considered and rejected
- Better matching of Workday's thank-you text: out of scope, owner chose "Click = Applied".
- Any check after the click (errors, CAPTCHA): the owner said no.

## Rollback
Revert the PR on GitHub. Workday goes back to needing a seen confirmation.

## Divergences
- **Owner's change at plan approval (2026-11-27), relayed with their words:** "I don't want the code to check for
  anything hit click and pass". On Workday a Submit click is always `submitted` (Applied), even when Workday shows
  error text afterwards. This overrides spec requirement 1's error case and AC-3 (which now expects `submitted`), and
  answers Flagged concern 2. README text becomes "On Workday, a Submit click counts as Applied". Every check before
  the click stays. Recorded in `spec.md` under *Flagged concerns*.

## Progress
- 2026-11-27 Plan committed
- 2026-11-27 Owner approved the plan with a change (no checks after the click); recorded under Divergences
- 2026-11-27 Implemented afterSubmit, re-synced the extension copy, updated README
