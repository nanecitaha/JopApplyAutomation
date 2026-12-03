---
id: 20261203-wait-for-human
risk: high
areas:
  - smart-filler/src/engine.js
  - filler/workday/engine/        # the copy, made by filler/workday/sync-engine.mjs
  - filler/workday/run.js
  - filler/panel/panel.js
  - filler/panel/panel.html
  - filler/panel/panel.css
  - filler/lib/                   # a new small helper for the wait setting and countdown, if needed
  - smart-filler/test/acceptance-20261203-wait-for-human.test.js
  - README.md
  - docs/no-stop-filler.md
---

# Spec: Wait for human response (Workday Smart Filler)

## Summary
A new **"Wait for me"** switch on the extension's side panel. When it is on and a Workday application hits a problem
that would end the job as **Needs you**, the filler pauses instead. It brings its window to the front and shows the
reason, a countdown and two buttons. You fix the problem in the window and press **"I fixed it, continue"**, and the
filler carries on. Or you press **"Skip now"**, or let the time run out, and the job ends as Needs you as it does today.
Also, the pause between Auto jobs moves to the panel's first screen, as a number from 5 to 60 seconds.

## Requirements
1. The panel's Run screen (`#run`, next to the batch Start button) has a **"Wait for me"** check box and a **minutes**
   box (whole minutes, 1 to 30). The check box is off by default, the minutes box starts at 5, and both are saved and
   restored the next time the panel opens.
2. The setting applies to every Workday fill started from the panel in Chrome: batch jobs (Manual and Auto) and
   **Fill this page**.
3. **Switch off:** behaviour is exactly as today.
4. **Switch on:** wherever the Workday filler would end a job as `needs_human`, for any reason, it waits instead:
   - the filler's Chrome window and tab come to the front;
   - the panel shows the reason (the same text the job would have ended with), a countdown (mm:ss), and two buttons:
     **"I fixed it, continue"** and **"Skip now"**.
5. **"I fixed it, continue":** the filler reads the page again and carries on from the page it is on. If the same
   or another stop happens later in the same application, it waits again with a **fresh countdown** of the full
   minutes set (owner, 2026-12-03). Each wait ends in a continue or a skip, so the job never waits forever.
6. **"Skip now"**, or the countdown reaching 0: the job ends as `needs_human` with the original reason, the same as
   today, and a batch moves on. A timeout adds "(nobody answered in N minutes)" to the reason.
7. Closing the filler's window or tab, or pressing the batch **Stop**, while it waits ends the wait the same way it
   ends a run today.
8. After a continue, every check is the same as today: the Review checks, the answer tiers, the AI checks, and
   Auto Submit's checks before Submit. The filler itself never types a tier 1 ID number and never solves a CAPTCHA.
   Only the person does those, in the window.
9. The 10-minute sign-in wait and the 10-minute email-verification wait are unchanged, with the switch on or off.
   If either runs out, the job hits a stop as today, and with the switch on that stop waits like any other.
10. Each wait is logged in the run's report: the reason, when it started, and how it ended (`continued`, `skipped`,
   `timed_out`, `closed`).
11. **Pause between Auto jobs** moves from Settings to the Run screen, as a box in seconds, at least 5 and at most 60.
    A value outside that range is set to the nearest limit. A saved value below 5 (the old minimum was 1) shows as 5.
    It is used where it is today: after a job in an Auto batch.
12. **Auto batch clocks (90 seconds with no progress, 8 minutes in total, `filler/lib/limits.js`):** when they run on
    a job and the switch is on, the minutes set are added to both limits. Today these clocks never run on Workday
    jobs (`job.filler === 'smart'` turns them off), so for this item that is a written rule with nothing to change.
    It takes effect when the in-tab filler gets this feature.
13. The rule files say all of this: `docs/no-stop-filler.md` (line 7, "never waits for a person", and line 226, the
    clocks) and `README.md` (the Needs you list near line 140 and the Smart Filler section near line 176).

## Design
**Plain language.** The filler already has a way to ask you something in the panel and wait for an answer: it does
this for email verification codes (`askInPanel` in `filler/panel/panel.js`, with the `#askBox` buttons). This feature
reuses that box for a new kind of question, "wait", with two buttons and a countdown. In the filler, wherever a job
would end as Needs you, it first checks whether waiting is on. If it is, it asks the panel and waits for the answer.

**Technical.**
- `smart-filler/src/engine.js` (`fillRun`, ~line 2055): a new optional `opts.waitForHuman(reason)` hook, returning
  `'continue'` or `'skip'`. Where the loop would return `result('needs_human', reason)`, it calls the hook if one is
  given. On `'continue'` it goes back to the top of the page loop, which re-reads the page. On `'skip'`, or with no
  hook, it returns as today. The builder may do this in one central place (for example the `result()` helper with
  the loop re-entered) rather than at each of the ~20 return sites, but every `needs_human` return in `fillRun` must
  go through it. The page history and audit from before the wait are kept, not restarted.
- After editing the engine, run `node filler/workday/sync-engine.mjs` so the extension's copy matches.
- `filler/workday/run.js`: passes `waitForHuman` when the panel's setting is on. It is built like `waitForVerification`
  (~line 225): it calls the panel's ask with kind `wait`, the reason and the deadline, brings the tab and window to
  the front (`chrome.windows.update` / `chrome.tabs.update`), and ends early on `stop.stopped` or `page.isClosed()`.
  Each wait gets its own full countdown.
- `filler/panel/panel.js`: `askInPanel` gets kind `wait`: the reason, a ticking countdown, the button labels
  "I fixed it, continue" and "Skip now", and the wait's own deadline as its time limit (in place of the fixed 10 minutes).
  The Run screen gets the "Wait for me" check box, the minutes box and the pause box. They are saved with the other
  panel settings. `autoDelay` is clamped to 5–60 and taken off the Settings screen.
- The server's own window (`workdayWhere: 'server'`, `cli.js` started by the server) has no way to receive the
  panel's answers. On that route the switch has no effect, and the panel says so beside the switch while that route
  is chosen. Owner, 2026-12-03: Chrome only for now, no server-side changes.
- `filler/lib/limits.js`: `limitsFor(waitMinutes)` (or an equivalent) returns the 90-second and 8-minute limits with
  the wait added. `batchLoop` uses it when it creates the clock.

## Acceptance criteria
- AC-1: When I open the side panel, the Run screen shows a **"Wait for me"** check box (off) and a minutes box (5)
  next to Start. When I change them and reopen the panel, my choices are still there.
- AC-2: With "Wait for me" off, a Workday job that hits a stop ends as **Needs you** right away and the batch moves
  on, as today.
- AC-3: With "Wait for me" on, a Workday job that hits a stop does **not** end. The filler's window comes to the
  front, and the panel shows the stop's reason, a countdown starting from the minutes I set, and the buttons
  **"I fixed it, continue"** and **"Skip now"**.
- AC-4: When I fix the problem in the window and press **"I fixed it, continue"**, the filler carries on from that
  page and the job goes on to Review (Manual) or through its usual Submit checks (Auto).
- AC-5: When I press "I fixed it, continue" and the application stops again (the same problem or a new one), the
  countdown starts again from the full minutes I set (with 5 minutes set: back to 5:00, even if I answered after 3).
- AC-6: When I press **"Skip now"**, or the countdown reaches 0, the job ends as **Needs you** with the original
  reason (plus "nobody answered in N minutes" on a timeout), and a batch goes on to the next job.
- AC-7: Closing the filler's window, or pressing Stop, while it waits ends the job the same way as today.
- AC-8: After a continue, nothing skips a check: a job with a required question still unanswered on Review does not
  get submitted in Auto, the same as today.
- AC-9: The run's report lists each wait with its reason, start time and how it ended.
- AC-10: The Run screen has **"Pause between Auto jobs (seconds)"**. Typing 3 saves 5, typing 90 saves 60, and the
  box is no longer on the Settings screen. An Auto batch waits that many seconds after each job, as it does today.
- AC-11: The 90-second and 8-minute limits get the wait minutes added when the switch is on, and are unchanged when
  it is off (checked with the limits helper, since these clocks don't run on Workday jobs today).
- AC-13: With the switch on or off, a new account's email verification and the sign-in wait still wait up to 10
  minutes, as today.
- AC-12: README.md and docs/no-stop-filler.md describe the switch, and no longer say the filler never waits.

## Real-world check
- Real input to test with: real Workday postings from `smart-filler/test/live/postings.json`, through
  `npm run test:workday-live` (never with `--submit`). Unchanged behaviour with the switch off is shown by a run
  that ends with `ℹ fail 0`.
- Automated tests: the limits helper (AC-11) and the pause range (AC-10) as plain unit tests in
  `smart-filler/test/acceptance-20261203-wait-for-human.test.js`, next to `limits.test.js`. There are no mock or
  fake Workday tests (owner's rule), and the panel has no unit tests, so the engine's wait hook is tested without a
  Workday page: a plain test page served locally that makes `fillRun` stop, with a fake `waitForHuman` answering
  `continue` then `skip`. This is allowed only if it is a generic page and not a copy of a Workday page. If the
  builder can't do this without Workday markup, they say so in the plan and AC-3 to AC-7 are checked live instead.
- End-to-end check: the owner runs one Manual Workday job with the switch on and 2 minutes set, and watches AC-3 to
  AC-7. The builder writes this as a short checklist in `verification.md`.

## Policies applied
None. This repo has no policy skills. Rules applied from CLAUDE.md and README.md: Auto Submit rules (unchanged,
see concern 3), answer tiers (unchanged), live Workday test rule, extension stays plain JavaScript.

## Flagged concerns
1. **The server's own window:** decided. Owner, 2026-12-03: "lets focus on chrome for now, no server side run changes
   needed". The switch does nothing on that route, and the panel says so.
2. **Workday time limits:** decided. Owner, 2026-12-03: the 10-minute sign-in wait and the 10-minute email-verification
   wait stay as they are, with the switch on or off ("since user will need it when they are watching the
   application"). These are not stops, so they don't use the "Wait for me" countdown. No overall time limit is added
   to Workday jobs. The 90-second and 8-minute clocks still don't run on Workday jobs, so adding the wait time to them
   (AC-11) only takes effect when the in-tab filler gets this feature.
3. **Auto Submit (CLAUDE.md asks to flag any change).** After a continue, an Auto batch still submits on its own
   when Review is clean, with the same checks. The owner said in chat on 2026-12-03: "auto submit or human submit
   is different, these changes are related to the part that needs human. keep the same review checks." No Auto
   Submit rule changes.
4. **Countdown on each stop:** decided. Owner, 2026-12-03: each stop starts a fresh full countdown (AC-5).
5. **Pause between jobs:** used only after a job in an Auto batch. In a Manual batch the next job opens as soon as you
   press Applied, Needs me later or Skip (there is no time limit at Review in Manual). The spec keeps that. The pause is
   also one of the settings a linked copy takes from the website, and the new box edits the same setting.
6. **Engine test without Workday pages:** decided. Owner, 2026-12-03: the builder may write non-Workday test cases
   for this.

## Risk
High. It changes how every Workday job ends when it hits a problem, in the engine shared by both Workday routes,
and it runs on real applications that are submitted for real in Auto. It touches about 7 files across the engine,
the extension and the docs. It is off by default, so it is easy to undo: switch it off, or revert the change.

## Out of scope
- The in-tab filler (Greenhouse, Lever, Ashby and others). It comes later; the owner asked to be reminded.
- The server's own window (owner, 2026-12-03: Chrome only for now).
- Any change to what counts as Needs you, the Review checks, the answer tiers or the AI checks.
