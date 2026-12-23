---
id: 20261222-wait-for-me-in-tab
title: Wait for me on Greenhouse, Lever, Ashby and other sites
type: feature
status: ready
originator: owner
created: 2026-12-22
---

# Intent: Wait for me on Greenhouse, Lever, Ashby and other sites

## Problem
**Wait for me** (work item 20261203-wait-for-human) works only on Workday. On every other site the extension fills the
form in the tab, and an Auto batch job that hits a problem ends as Needs you at once, even when the owner is at the
computer and could fix it in seconds. Owner, 2026-12-03: "we need to implement that to rest of it too. Remind me later."
Manual batches already wait for the owner to check and submit, so this is about Auto batches.

## Proposed outcome
- The same **Wait for me**, minutes and **Sound** boxes on the Run screen also cover these sites. No new settings.
- **Off:** nothing changes.
- **On:** when an Auto job would end as Needs you because of a problem before Submit that the owner can fix on the page
  (a required question with no answer, a CAPTCHA on the form, a resume that did not attach, and the like), it waits
  instead. Its tab and window come to the front. The panel shows the reason, a countdown, **I fixed it, continue** and
  **Skip now**, and the alarm rings if Sound is on.
- **Continue:** the filler reads the page again, keeps what the owner typed, and runs the same checks before Submit. If
  it stops again, it waits again with a fresh countdown.
- **Skip now, or the countdown reaching 0:** the job ends as Needs you with the same reason, and the batch moves on.

## Affected users and systems
- The owner (and other approved users) running Auto batches from the extension on any site that is not Workday.
- `filler/panel/panel.js` (the in-tab batch and its checks before Submit), `README.md`, `docs/no-stop-filler.md`.

## Constraints
- Unchanged: the checks before Submit, the Auto Submit rules, the answer tiers and the AI safety checks.
- The filler never types ID numbers and never solves CAPTCHAs. The owner does those on the page.
- What the owner types during a wait is not saved to the answer bank by the wait itself.
- `README.md` and `docs/no-stop-filler.md` say "Workday only" today, and are updated.
- The extension stays plain JavaScript with no build step.

## Out of scope
Owner, 2026-12-22, asked to skip the first three. They keep today's behaviour:
- Problems after Submit was clicked (a CAPTCHA, an email code, a rejected form): no waiting.
- Sensitive or ID questions that block Auto Submit today: no waiting, straight to Needs you.
- The Auto time limits: the minutes are added once to the 90 seconds and the 8 minutes, as the rule already says. A
  second long wait in the same job can be cut off.
- Workday, Manual batches and the single-page Fill button.
- Jobs whose tab was closed or never opened.

## Open questions
None.
