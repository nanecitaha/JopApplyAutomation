---
id: 20261127-workday-click-submit-applied
risk: high                # Auto Submit rule change (README "Applied means a confirmation was seen")
areas:
  - smart-filler/src/engine.js
  - filler/workday/engine/engine.js
  - smart-filler/test/acceptance-20261127-workday-click-submit-applied.test.js
  - README.md
---

# Spec: On Workday, clicking Submit marks the job Applied

## Summary
Today, after the Workday filler clicks Submit, it looks for a "thank you" message. If it doesn't find one, the job
ends as needs-you, even when Workday did take the application (Alkami, 2026-11-27). From now on, on Workday, a
Submit click with no error on the page marks the job **Applied**. Nothing about *when* the filler submits changes.

## Requirements
1. **Workday only.** In the Workday engine (`smart-filler/src/engine.js`, and the extension's identical copy
   `filler/workday/engine/engine.js`), after the filler clicks Submit and the page settles:
   - If the page shows Workday's own error text (`state.errors`), the result stays `needs_human` with
     "The site did not take it: …", as today.
   - Otherwise the result is `submitted`, whether or not a confirmation message was found. The reason says which:
     "The site confirmed the application." when the confirmation text matched, and
     "Clicked Submit; Workday showed no error." when it didn't.
2. `submitted` already maps to **Applied** everywhere it's read (the extension panel, the batch, the live test's
   ledger). No change to that mapping.
3. Every check before the click stays as it is: the blocker list, page errors, invalid or empty required fields, the
   Submit-button check and `beforeSubmit`. This change only affects what happens **after** the click.
4. The extension's copy of the engine stays byte-identical to `smart-filler/src` (the existing copy check).
5. **README** (the owner's rules), updated in the same change:
   - Status table, `Applied`: "A confirmation page appeared, or you marked it. On Workday: Submit was clicked and
     Workday showed no error (owner's decision, 2026-11-27)."
   - Rules for Auto Submit: "`Applied` means a confirmation was seen" becomes "`Applied` means a confirmation was
     seen, or on Workday, that Submit was clicked with no error on the page (owner's decision, 2026-11-27)."
   - The Workday paragraph ("The panel records Applied when Workday confirms it …") says the same.
6. Other sites are unchanged. They keep "Applied means a confirmation was seen" and `Unconfirmed`.

## Design
The decision after the click becomes a small exported function, for example
`afterSubmit({ body, errors }) → { status, reason }`, in `smart-filler/src/engine.js`. It's used at the one place that
now returns "Clicked Submit, but no confirmation showed." That message goes away. The extension copy is re-synced.

## Acceptance criteria
- AC-1: When `afterSubmit` gets page text with no confirmation and no errors, then it returns `submitted` with the
  reason "Clicked Submit; Workday showed no error."
- AC-2: When it gets page text that matches the confirmation text, then it returns `submitted` with "The site confirmed
  the application."
- AC-3: When it gets Workday error text, then it returns `needs_human` and the reason starts "The site did not take it:".
- AC-4: The text "Clicked Submit, but no confirmation showed." no longer appears in `smart-filler/src` or
  `filler/workday/engine`.
- AC-5: `smart-filler/src/engine.js` and `filler/workday/engine/engine.js` are identical (the existing copy check passes).
- AC-6: README's status table, Auto Submit rules and Workday paragraph say Workday's Applied as in requirement 5.
- AC-7 (owner's run only): on a real Workday posting, `npm run test:workday-live -- --submit` with `submit` typed ends
  as submitted / Applied in the ledger. Agents never pass `--submit`, so the verifier marks this "owner's run".

AC-1 to AC-3 are plain function tests on text. They load no Workday page, saved page or fake site, so they follow
the "no mock Workday tests" rule.

## Real-world check
- Real input: the owner's Alkami run on 2026-11-27, which showed a real confirmation the filler didn't match.
- End-to-end check: `npm run test:workday-live` without `--submit` (builder and verifier) shows nothing changed up to Review.
- Live check: the owner's own `--submit` run (AC-7).

## Policies applied
README "Rules for Auto Submit"; CLAUDE.md "Don't change … the Auto Submit rules without asking the owner" (asked and
decided in chat, 2026-11-27); "No mock or fake Workday tests".

## Flagged concerns
1. **Auto Submit rule change.** Today `Applied` needs a seen confirmation. On Workday it now only needs a click with
   no error showing. If Workday quietly fails without showing error text, the job says Applied though nothing was
   sent, and it is never retried. The owner chose this ("Click = Applied (Workday)", 2026-11-27).
2. **Errors after the click stay needs-you.** The owner's words were "it shouldnt wait for the confirmation". This
   spec reads that as "don't wait for a thank-you message", not "ignore errors Workday shows". If the owner wants
   Applied even when Workday shows an error, say so before building.
3. A CAPTCHA or email code that appears only after Submit: these show no Workday error text, so they'd now count as
   Applied. Workday rarely does this, but the README row for `NeedsHuman` mentions it ("stopped after Submit by a
   CAPTCHA or email code"). The builder checks whether the engine already catches these before the result (blockers
   are read again before the click, not after). If not, it is flagged in the PR rather than built.
4. The Alkami job from 2026-11-27 needs marking Applied by hand. This change doesn't fix past rows.

5. **Owner's decision at plan approval (2026-11-27).** First "I don't want the code to check for anything hit click
   and pass", then revised the same day: "okay it can looks for these while waiting then go, if they don't appear
   still count as applied". So requirement 1 and AC-3 stand as written: Workday error text during the post-click
   settle → `needs_human`; otherwise `submitted`. No CAPTCHA or email-code check after the click (concern 3 stays a
   noted risk). README wording: "On Workday, a Submit click counts as Applied" unless Workday shows an error.

## Risk
High: it changes what Applied means for Workday, and a wrong Applied is never retried. The code change is about 15
lines in one function plus its copy, easy to revert.

## Out of scope
- Other sites, and the extension's generic (non-Workday) filler.
- Recognising Workday's confirmation text better.
- The Highmark bug (on hold).
