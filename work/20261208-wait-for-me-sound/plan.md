---
id: 20261208-wait-for-me-sound
---

# Plan: Sound alarm when "Wait for me" is waiting

## Approach
A new small helper in the extension, `filler/lib/alarm.js`, makes a short beep with the browser's own sound maker
(Web Audio: no sound file, nothing downloaded) and repeats it every 30 seconds until told to stop. The side panel
gets a **Sound** check box next to **Wait for me**, on by default and remembered. When the panel opens a wait box
(a "Wait for me" stop, or the email-verification box with **Retry now**) and Sound is on, it starts the alarm; every
way that box closes already runs one `done()` function, which stops it. The 10-minute sign-in wait has no box, so the
panel hands the Workday filler an `alarm` object and `waitForPerson` in `run.js` calls `start()` when it begins and
`stop()` in a `finally`. Chrome may refuse sound no click started, so the Start and Fill buttons "unlock" the sound
first; if it is still refused, nothing throws, the wait goes on silently, and the Run screen says so.

## Interface
- `filler/lib/alarm.js`, a classic script loaded by `panel.html` before `panel.js`. It defines `window.JAFAlarm`:
  - `JAFAlarm.startAlarm()`: plays one beep now and then one every `JAFAlarm.every` ms until stopped. Calling it while
    an alarm is going restarts the timing (one alarm only, never two at once). Sets `document.body.dataset.alarm = 'on'`
    and `document.body.dataset.alarmBeeps = '0'`, then counts each beep.
  - `JAFAlarm.stopAlarm()`: stops at once (cuts off a beep that is playing, clears the timer). Sets
    `document.body.dataset.alarm = 'off'`. Safe to call when no alarm is going.
  - `JAFAlarm.unlock()`: creates or resumes the `AudioContext`. Called from a click (Start, Fill, ticking Sound) so
    later beeps are allowed. Never throws.
  - `JAFAlarm.every`: the repeat time in ms, `30000`. Tests may set it lower on the panel page; the app never does.
  - Beeps: `document.body.dataset.alarmBeeps` is the number of beeps rung by the current (or last) alarm, counted
    each time the alarm rings, whether or not Chrome let it be heard.
  - Refused sound: when the `AudioContext` cannot be made, throws, or is not `running` after `resume()`, the helper
    sets `document.body.dataset.alarmBlocked = '1'` and shows `#alarmNote` on the Run screen with the text
    "The alarm sound could not play in this Chrome." It never throws and never stops the run. The context is looked
    up as `window.AudioContext` at the moment it is first made (so a test can replace it before that to simulate
    Chrome refusing).
  - Before any alarm, `document.body.dataset.alarm` is `'off'` (set when the script loads).
- `filler/panel/panel.html`: in the Run screen's row with `#waitForMe`, a check box
  `<label class="inline check"><input id="waitSound" type="checkbox"> Sound</label>`, and below the row a hidden
  `<div id="alarmNote" class="muted" hidden>`.
- `filler/panel/panel.js`:
  - `DEFAULTS.waitSound = true`. `loadSettings` sets `#waitSound` from `settings.waitSound` (missing means on).
    `saveSettings` and `saveRunPrefs` both keep `waitSound`. A change on `#waitSound` saves it; unticking it calls
    `JAFAlarm.stopAlarm()` at once; ticking it calls `JAFAlarm.unlock()`.
  - `askInPanel`: for kinds `wait` and `done`, when `settings.waitSound` is on, `JAFAlarm.startAlarm()` after the box
    opens. `done()` (every exit: answer, Skip, timeout/countdown, a newer question, the signal aborting on Stop or a
    closed page) calls `JAFAlarm.stopAlarm()`. Kinds `code` and `password` make no sound.
  - Batch Start and Fill call `JAFAlarm.unlock()` on their click when Sound is on.
  - `applyWorkdayHere` passes `alarm: { start, stop }` to `fillWorkday`: `start` runs `JAFAlarm.startAlarm()` only if
    `settings.waitSound` is on; `stop` always runs `JAFAlarm.stopAlarm()`.
- `filler/workday/run.js`: `fillWorkday({ ..., alarm = null })`. `waitForPerson(text)` calls `alarm?.start()` when it
  begins and `alarm?.stop()` in a `finally` on every way out (signed in, timeout, Stop, page closed). Errors from
  either call are swallowed.
- `filler/workday/wait.js`: no change. Its `finally` aborts the ask's signal on Stop and on a closed page, which runs
  the panel's `done()` and so `stopAlarm()`.

## Size budget
- Files to change: 6 (`filler/lib/alarm.js` new, `filler/panel/panel.html`, `filler/panel/panel.js`,
  `filler/workday/run.js`, `README.md`, plus this plan), and the acceptance test file from the test-writer.
- Lines added/removed: ~110 code lines (alarm.js ~55, panel ~30, run.js ~6, README ~3), tests extra.
- New libraries: none. No manifest change (no new permission).

## Steps (in order)
1. `filler/lib/alarm.js`: the helper as in Interface. One `AudioContext`, made lazily; each beep is an oscillator
   (two short tones, about 1.2 s in all) through a gain node so `stopAlarm()` can cut it off; `setInterval` for the
   repeats.
2. `filler/panel/panel.html`: the Sound box, `#alarmNote`, and the `<script src="../lib/alarm.js">` tag.
3. `filler/panel/panel.js`: default, load, both saves, the change listener, `askInPanel` start/stop, unlock on Start
   and Fill, and the `alarm` object passed to `fillWorkday`.
4. `filler/workday/run.js`: the `alarm` option and the start/stop in `waitForPerson`.
5. `README.md`: one paragraph in the Wait for me section on the Sound switch.
6. Run the tests, `npm run test:workday-live` (never `--submit`), and check in real Chrome (Playwright Chromium with
   the extension) that the alarm rings with the panel page in the background.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `smart-filler/test/acceptance-20261208-wait-for-me-sound.test.js` (panel: Sound box next to Wait for me, ticked by default, remembered after reopening) |
| AC-2 | same file: `askInPanel` kind `wait` with Sound on → `data-alarm=on`, beeps grow with a short `JAFAlarm.every` |
| AC-3 | same file: each exit (continue, Skip now, countdown 0, signal abort = Stop/closed) → `data-alarm=off`, beeps stop growing |
| AC-4 | same file: a second wait after continue → `data-alarm=on` again, beeps restart |
| AC-5 | same file: kind `done` (Retry now) rings with Wait for me off; `fillWorkday`'s sign-in wait calls `alarm.start`/`alarm.stop` (as the test-writer finds practical) |
| AC-6 | same file: Sound off → no `data-alarm=on`, no beeps; unticking during an alarm → `off` at once |
| AC-7 | same file: `window.AudioContext` replaced with one that throws → the wait box still works, `#alarmNote` shown |
| AC-8 | same file: README's Wait for me section mentions the Sound switch |
| Live | `cd smart-filler && npm run test:workday-live` → `ℹ fail 0` |

## Risks
- Riskiest step: autoplay and background timers in real Chrome. A side panel that is not in front may have its
  30-second timer slowed; pages that played sound in the last 30 seconds are exempt from Chrome's heaviest timer
  slowing, and at worst a beep comes a little late. If Chrome refuses sound outright, the run is unaffected and the
  panel says so.
- What could break: a mistake in `askInPanel` could stop a wait box from closing. Every existing wait-box test in
  `acceptance-20261203-wait-for-human.test.js` still runs. The sign-in wait's `finally` must not change its result.

## Options considered and rejected
- A sound file (`.mp3`) in the extension: works, but adds a binary file for no gain over a generated beep.
- An `offscreen` document in the service worker: plays sound with no panel open, but needs a new manifest
  permission (owner approval) and the panel must be open during a Workday run anyway.
- Scheduling all beeps ahead on the audio clock: immune to timer slowing, but harder to count and to stop; the
  simple timer is enough for "about every 30 seconds".
- Chrome notifications: out of scope (spec).

## Rollback
Revert the PR on GitHub. No data or settings migrate; a saved `waitSound` key is simply ignored by the old code.

## Divergences
- None in the code. Size: code and README 114 added, 15 removed (budget ~110). The whole branch is 563 added, 15 removed, most of it the locked acceptance test file and these work notes.
- The live Workday run could not reach `fail 0`. Highmark's posting is closed ("The job is no longer open"), and Summit Racing stops on its From/To date boxes. Both happened the same way in run 2026-12-08T20-07-52Z, before this branch. The live runner uses smart-filler/src/cli.js and loads no filler/ code, so the sign-in alarm in filler/workday/run.js is covered by the panel acceptance test and by reading the code.

## Progress
- 2026-12-08 Plan committed
- 2026-12-08 Acceptance tests written and locked (13 tests, all failing before the code)
- 2026-12-08 Implemented: filler/lib/alarm.js, Sound box in the panel, run.js sign-in wait, README; acceptance tests 13/13 pass
- 2026-12-08 Live run 1 collided with another builder's live run (same Chrome profiles): rerunning after theirs ends
- 2026-12-08 Live run 2 (data/smart-filler/live/2026-12-09T01-27-17-967Z): Acxiom and Flexera ready at Review; Highmark "closed" (job no longer open) and Summit Racing needs_human on From/To dates, both the same in the 2026-12-08T20-07-52Z run before this branch. ℹ pass 6, fail 2, skipped 5. Not caused by this change (the live runner uses smart-filler/src/cli.js, not the extension).
- 2026-12-08 smart-filler npm test: 254 pass, 3 fail; 2 were the missing server/venv in this worktree (pass 5/5 once linked), 1 (postings.json lists 4) fails on main too
- 2026-12-08 Verify round 1: PASS
- 2026-12-08 Simplifier: removed try/catch around alarm calls in run.js; 43/43 panel and wait tests pass, evidence-check passes
