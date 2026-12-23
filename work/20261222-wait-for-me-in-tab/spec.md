---
id: 20261222-wait-for-me-in-tab
risk: high
areas:
  - filler/panel/panel.js
  - filler/panel/panel.html        # the note beside the switch
  - filler/content.js              # only if needed for requirements 6 and 7
  - filler/workday/wait.js         # reused as it is; no change expected
  - smart-filler/test/acceptance-20261222-wait-for-me-in-tab.test.js
  - README.md
  - docs/no-stop-filler.md
---

# Spec: Wait for me on Greenhouse, Lever, Ashby and other sites

## Summary
**Wait for me** already lets a Workday job pause so you can fix a problem. This makes the same switch work in Auto
batches on every other site. When a form can't be submitted because of something you can fix on the page, the filler
waits for you, with a countdown and an alarm, instead of dropping the job as Needs you.

## Requirements
1. The existing **Wait for me**, minutes and **Sound** boxes on the Run screen also apply to jobs filled in the tab (every
   site that is not Workday), in **Auto** batches. No new settings. With Wait for me off, nothing changes.
2. **It waits** when a job would end as Needs you before Submit, because of:
   - a CAPTCHA, a sign-in page, an email verification step or a spam warning on the page;
   - no form fields found on the page;
   - a resume that could not be attached;
   - a required question with no answer;
   - no Submit button on the page (the form may have more steps).
3. **It never waits**, and the job ends as today, when:
   - the page has a sensitive or ID question that blocks Auto Submit today (`SENSITIVE`), even if there is another problem
     as well;
   - Submit has been clicked, or clicking it was tried (from the `/submitting` record on);
   - an Auto time limit ran out;
   - the page stopped answering or could not be read, or the tab was closed or never opened;
   - the job looks closed, or is skipped by the job check.
4. **While it waits:** the job's tab and window come to the front. The panel shows the reason (the same text the job would
   have ended with), a countdown, **I fixed it, continue** and **Skip now**. The alarm rings as it does for Workday if
   Sound is on.
5. **I fixed it, continue:** the filler reads the page again, fills what is still empty, and runs every check before Submit
   again, on the page as it is now. An old problem that is gone no longer counts. If all is clear, it submits as usual.
   If something still blocks it, it waits again with a fresh countdown, or ends the job if requirement 3 applies.
6. What the owner typed or picked on the page is never changed or cleared by going on, and is logged as the owner's answer
   (`manual`).
7. A resume that is already attached, by the filler or by the owner, is not made or uploaded again. After a "resume could
   not be attached" stop, it counts as attached only if the page shows it: the upload field holds a file, or the site
   has replaced the field with the file. Otherwise it waits again.
8. If the owner submitted the form on the page during the wait, and the page shows a confirmation when they press
   continue, the job is recorded as Applied. Nothing is filled or submitted again.
9. **Skip now**, or the countdown reaching 0: the job ends as Needs you with the original reason (plus "(nobody answered in
   N minutes)" on a timeout), and the batch goes on.
10. Pressing the batch **Stop**, or closing the tab, during a wait ends the wait at once. Stop ends the batch as it does
    today. A closed tab ends the job as Needs you.
11. The Auto time limits keep their current rule: the minutes set are added once to the 90 seconds and to the 8 minutes.
    If a limit runs out during a wait, the wait closes and the job ends as Needs you with the time-limit reason.
12. If the owner switches the batch to Manual during a wait, continuing goes to the usual Manual check, not to Submit.
13. The note beside the switch, `README.md` and `docs/no-stop-filler.md` no longer say it is for Workday only. They
    list what it does not cover (requirement 3).

## Design
**Plain language.** Today the panel fills the page once, checks it once, and gives up if a check fails. Now, a check that
fails for a reason you can fix opens the same waiting box that Workday uses. When you press continue, the panel goes back
to "fill and check". It submits only when every check passes.

**Technical.**
- `filler/panel/panel.js`: `applyToCurrent` becomes a loop around fill → `autoBlockReason` → `autoSubmit`. Each pass
  uses a fresh `fillPage` result, so old blockers are not carried over. `fill` in `content.js` already leaves a field that
  has a value alone.
- The wait is `waitHook` from `filler/workday/wait.js` (imported the way `workdayFiller()` imports its module), with
  `ask: askInPanel`, the clamped minutes, `focus` as in `applyWorkdayHere`, and a stop that covers `batch.stop`, a closed
  tab and `jobWatch.reason`. `askInPanel` (kind `wait`) already handles the countdown, buttons and alarm.
- Whether a stop may wait is decided by where it happens, not by matching its text. The "no Submit button" return in
  `autoSubmit` comes before the click, so it may wait. Every later return may not.
- `doResume` is not called again once a resume is attached (requirement 7). A CAPTCHA or sign-in page found at the first
  scan stops the resume and the AI questions today, so those run for the first time after continue.
- The AI may be asked again after a continue, but only about questions still blank. The caps per application (60 answer
  calls, 40 field-agent actions) stay as they are and are not reset by a continue: `fillPage` resets the field-agent
  count (`agentReset`) today, so the loop must skip that reset after the first pass.
- `filler/lib/limits.js`: no change. `batchLoop` already passes `limitsFor(waitMinutes)`.
- If `wait.js` turns out to need a change, that touches Workday, and `npm run test:workday-live` is required.

## Acceptance criteria
- AC-1: With Wait for me **off**, an Auto job on a page with a visible CAPTCHA ends as **Needs you** at once and the
  next job starts, as today.
- AC-2: With it **on**, that job does not end. Its tab comes to the front, and the panel shows the CAPTCHA reason, a
  countdown from my minutes, and **I fixed it, continue** and **Skip now**. The alarm rings if Sound is on, and not if off.
- AC-3: When the CAPTCHA is gone and I press continue, the filler attaches the resume, fills the form, submits it, and
  the job is **Applied**.
- AC-4: When it waits for a required question with no answer, and I answer it and press continue, the job is submitted
  with my answer unchanged. My answer is in the job's log as mine (`manual`).
- AC-5: When I press continue without fixing it, nothing is submitted, and it waits again with the full minutes.
- AC-6: When the resume could not be attached, I attach it by hand and press continue, my file is sent and no second
  resume is uploaded. If no file is attached, it waits again.
- AC-7: When there is no Submit button because the form has another step, I click to the next step and press continue, and
  the filler fills that page and goes on.
- AC-8: When I submit the form myself during the wait and press continue on the confirmation page, the job is
  **Applied**, and the site received exactly one application.
- AC-9: **Skip now** ends the job as **Needs you** with the original reason. A countdown that reaches 0 adds "(nobody
  answered in N minutes)". In both cases the next job starts.
- AC-10: A page with an SSN or other ID question ends as **Needs you** at once, with no wait, even with a CAPTCHA on it.
- AC-11: After Submit was clicked, a CAPTCHA or a rejected form ends the job as today, with no wait.
- AC-12: Pressing **Stop** during a wait closes the box and ends the batch. Closing the tab ends that job as Needs you.
- AC-13: If an Auto time limit runs out during a wait, the box closes and the job ends as Needs you with the time-limit
  reason. Nothing is submitted.
- AC-14: If I switch to Manual during a wait and press continue, the filler does not press Submit.
- AC-15: The note beside the switch, README.md and docs/no-stop-filler.md describe the wait for these sites and no longer
  say "Workday only".

## Real-world check
- Automated: the real extension panel in Playwright's Chromium, running a real Auto batch over mock forms on localhost,
  as `filler/test-harness/e2e-batch.js` does (it already has CAPTCHA, SSN, rejected and Lever- and Ashby-like pages).
  Limits and minutes may be shortened on the panel page under test, never in the app's own code.
- `node filler/test-harness/e2e-batch.js`: no new failures compared with main (3 of 52 already failed on 2026-12-19).
- Live, by the owner after merge: one Auto job on a real Greenhouse, Lever or Ashby form with Wait for me on. This really
  submits an application, so only the owner starts it. The builder writes the steps in `verification.md`.
- The live Workday test is not needed unless `filler/workday/` or `smart-filler/src/` changes.

## Policies applied
None. There are no policy skills in `.claude/skills/`. CLAUDE.md rules checked: Auto Submit rules (see concern 1), answer
tiers and AI safety checks (unchanged), plain JavaScript with no build step, mock pages allowed outside Workday.

## Flagged concerns
1. **Auto Submit.** No check before Submit is removed or loosened, but jobs that end as Needs you today will be submitted
   by the filler after you fix them and press continue. Workday already works this way (owner, 2026-12-03: "keep the same
   review checks"). Merging this spec accepts the same for the other sites.
2. **Your fixes may reach the answer bank.** The extension already saves the form's answers when Submit is clicked, and
   that includes what you typed on the page. The wait adds no saving of its own, and AI answers are still never saved.
3. **Attaching a resume by hand on some sites.** If a site hides the attached file in an unusual way, the filler can't see
   it and waits again. You can submit the form yourself and press continue (AC-8).
4. **Decided by the owner, 2026-12-22 (asked to skip these):** no wait after Submit, no wait on sensitive or ID questions,
   and the time limits are not paused. A second long wait in one job can therefore be cut off.

## Risk
High. It changes the path that submits real applications in Auto on every site except Workday. A mistake could send a form
twice or send an incomplete one. It is off by default, touches no stored data or sign-in, and is undone by unticking the
box or reverting the PR.

## Out of scope
- Problems after Submit, sensitive or ID questions, and pausing the time limits (owner, 2026-12-22).
- Workday, Manual batches and the single-page Fill button.
- Any change to what counts as Needs you, the checks before Submit, the answer tiers or the AI checks.
