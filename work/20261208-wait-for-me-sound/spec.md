---
id: 20261208-wait-for-me-sound
risk: medium
areas:
  - filler/panel/panel.html
  - filler/panel/panel.js
  - filler/panel/panel.css
  - filler/lib/alarm.js            # new: start/stop a repeating alarm sound
  - filler/workday/run.js          # sign-in wait start/end
  - filler/workday/wait.js         # only if the alarm must stop on the Stop/closed path here
  - smart-filler/test/acceptance-20261208-wait-for-me-sound.test.js
  - README.md
---

# Spec: Sound alarm when "Wait for me" is waiting

## Summary
The Run screen gets a **Sound** switch next to **Wait for me**. It is on by default and remembered. While the Workday
filler is waiting for you, a short alarm plays and repeats about every 30 seconds until the wait ends. That covers a
"Wait for me" stop and the 10-minute sign-in and email-verification waits. With Sound off, nothing makes a sound.

## Requirements
1. The Run screen (`filler/panel/panel.html` batch block, next to `#waitForMe`) has a **Sound** check box, id
   `waitSound`. It is on by default. It is saved with the other Run-screen choices and restored when the panel opens.
   The new key must be added to both key lists in `saveSettings` and `saveRunPrefs` (`panel.js` ~590 and ~607).
2. **Sound on:** the alarm starts when any of these waits starts, and stops when that wait ends:
   - a **Wait for me** stop (the panel's wait box: kind `wait`). It ends on **I fixed it, continue**, **Skip now**,
     the countdown reaching 0, **Stop**, or the job's window or tab closing;
   - the **email-verification** wait (the panel's box with **Retry now**: kind `done`). It ends on an answer, success,
     timeout, Stop, or the page closing;
   - the 10-minute **sign-in** wait (`waitForPerson` in `filler/workday/run.js`). It ends when the sign-in is done,
     on timeout, on Stop, or when the page closes.
3. The alarm is a short sound (about 1 to 2 seconds) played at the start and then about every 30 seconds while the
   wait lasts. When a new wait starts in the same job, the alarm starts again.
4. The Sound switch alone decides. The sign-in and email-verification waits ring with Sound on even when Wait for me
   is off (owner, 2026-12-08: "those too").
5. **Sound off:** no sound is made, and every wait behaves exactly as today.
6. Turning Sound off while an alarm is going stops it at once.
7. Every wait still lasts the same time and ends the same ways as today. No new reason to stop or skip.
8. README.md's Wait for me section describes the Sound switch.

## Design
**Plain language.** Everything happens in the side panel, the same page that runs the batch and shows the wait box.
A small helper plays a beep made by the browser itself (no sound file and nothing downloaded). The panel turns it on
when a wait box opens and off when the box closes. The sign-in wait shows no box today, so it gets the same on/off
calls where it starts and ends.

**Technical.**
- New `filler/lib/alarm.js`: `startAlarm()` and `stopAlarm()`. It uses the Web Audio API (an `AudioContext` with an
  oscillator), so no sound file ships. It repeats on a 30-second interval. `startAlarm()` while one is running
  restarts the timing and does not stack a second one. It records its state on the panel page, for example
  `document.body.dataset.alarm = 'on' | 'off'`, plus a count of beeps played. That lets the tests check it without
  hearing it.
- **Autoplay:** Chrome can refuse audio that no click started. Create or `resume()` the `AudioContext` on the click
  that starts the run (batch Start, or Fill), so later beeps are allowed. If Chrome still refuses, the helper must not
  throw or stop the run. The waits go on silently, and the panel status line says the sound could not play.
- `filler/panel/panel.js` `askInPanel` (~747-795): for kinds `wait` and `done`, call `startAlarm()` when the box opens
  if `settings.waitSound` is on, and call `stopAlarm()` in the existing `done()` path, which every exit already
  goes through.
- `filler/workday/run.js` `waitForPerson` (~108-122): the panel passes in an `alarm` object (`{ start, stop }`, a no-op
  when Sound is off). It is called when the sign-in wait begins and in a `finally` on every way out.
- `wait.js`: no change is expected, because its `finally` aborts the ask, which runs `done()`. The builder confirms
  that Stop and a closed window both reach `stopAlarm()`.
- Does not apply when Workday is set to fill on the server (`workdayWhere: server`): there is no panel wait there.

## Acceptance criteria
- AC-1: When I open the side panel, the Run screen shows a **Sound** check box next to "Wait for me", ticked. When I
  untick it and reopen the panel, it is still unticked.
- AC-2: With Sound on and "Wait for me" on, when a Workday job stops and waits, the alarm starts with the wait box,
  and it plays again about every 30 seconds while I don't answer.
- AC-3: The alarm stops when I press **I fixed it, continue**, press **Skip now**, let the countdown reach 0, press
  **Stop**, or close the job's window.
- AC-4: If the job waits again after I press continue, the alarm starts again.
- AC-5: With Sound on, the email-verification wait (the box with **Retry now**) and the 10-minute sign-in wait also
  start the alarm, even with "Wait for me" off. It stops when that wait ends.
- AC-6: With Sound off, no wait makes a sound. Turning Sound off during an alarm stops it at once.
- AC-7: If Chrome refuses to play the sound, the run carries on and the wait works as before. The panel says the
  sound could not play.
- AC-8: README.md's Wait for me section describes the Sound switch.

## Real-world check
- Automated: in the real extension panel loaded in Playwright Chromium (as
  `smart-filler/test/acceptance-20261203-wait-for-human.test.js` does), open a wait box and check the alarm state
  and beep count (`data-alarm`), its stopping on each exit, the switch default and remembering, and Sound off.
  Timings may be shortened in tests through an option of the helper, never by changing the 30 seconds used in the app.
- Live: `npm run test:workday-live` (never `--submit`), because `run.js` changes. Healthy: `ℹ fail 0`.
- Owner check after merge: start a batch with Wait for me on and hear the alarm when a job waits, with the panel
  behind another window.

## Policies applied
None. There are no policy skills in `.claude/skills/`. CLAUDE.md rules checked: plain JavaScript and no build step
(met: Web Audio, no library); live Workday test for Workday changes (required above). The answer tiers, AI checks
and Auto Submit rules are untouched.

## Flagged concerns
- **The sign-in and email waits ring even with "Wait for me" off.** This is the owner's choice (2026-12-08), but it
  means a user who never turned on Wait for me now hears an alarm on sign-in waits, because Sound is on by default.
  Confirm that is wanted.
- **Chrome autoplay and hidden-panel timers are not yet verified.** Chrome may delay a 30-second timer, or refuse
  sound, when the panel is not in front. The builder checks this in real Chrome. If it fails, the fix might need an
  `offscreen` document, which is a new manifest permission and needs the owner's approval.
- **Unlinked copies** fill Workday on the server by default, so they get no wait and no alarm. That is unchanged and
  out of scope.

## Risk
Medium. It touches the Workday filler's sign-in wait (`run.js`), so it needs the live test. Otherwise it is a small,
easily undone change in the panel, and it touches no data, answers, money or security.

## Out of scope
- Greenhouse, Lever, Ashby and the other sites (no Wait for me yet).
- Workday filling on the server.
- A choice of sounds, a volume control, phone or email alerts, desktop notifications.
