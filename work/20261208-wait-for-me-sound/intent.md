---
id: 20261208-wait-for-me-sound
title: Sound alarm when "Wait for me" is waiting
type: feature
status: draft
originator: owner
created: 2026-12-08
---

# Intent: Sound alarm when "Wait for me" is waiting

## Problem
With **Wait for me** on (Workday in this Chrome, work item 20261203-wait-for-human), a job that hits a stop waits for
the owner: its window comes to the front and the panel shows a countdown. But it is silent. If the owner is not
looking at the screen, they don't notice, the countdown runs out and the job ends as Needs you anyway. The same
happens with the 10-minute sign-in and email-verification waits. Owner, 2026-12-08: "the filler should make a sound
or alarm to warn user."

## Proposed outcome
- The Run screen, where a batch is started and where the **Wait for me** box is, gets a **Sound** switch next to it.
  On by default, and the last choice is remembered like the other Run-screen boxes.
- **Sound on:** each time the filler starts waiting for the owner, a short alarm plays, and it repeats about every
  30 seconds until the wait ends: **I fixed it, continue**, **Skip now**, the countdown reaching 0, Stop, or closing
  the window. A later stop in the same job starts the alarm again.
- This covers every wait on the owner:
  - a **Wait for me** stop (only when Wait for me is on), and
  - the 10-minute **sign-in** and **email-verification** waits (these happen whether or not Wait for me is on).
- **Sound off:** no sound; everything else works as today.
- The alarm plays even when the panel is not in front, as long as Chrome is open and the computer's sound is on.

## Affected users and systems
- The owner (and other approved users) running Workday applications from the extension, in Auto and Manual batches
  and with Fill.
- `filler/panel/` (the Sound switch and the alarm), `filler/workday/wait.js` and `filler/workday/run.js` (when a
  wait starts and ends), the sign-in and email-verification waits, and README.md's Wait for me section.

## Constraints
- Unchanged: how long waits last, what counts as Needs you, the Review checks, the Auto Submit rules, the answer
  tiers and the AI safety checks.
- The extension stays plain JavaScript with no build step. No new libraries. The sound file, if any, ships inside
  the extension (nothing downloaded at run time).
- Workday changes need `npm run test:workday-live` before the PR (never with `--submit`).

## Out of scope
- The in-tab filler for Greenhouse, Lever, Ashby and other sites (it has no Wait for me yet).
- Workday filled in the server's own window (`workdayWhere: server`), where Wait for me does nothing.
- Choosing between several sounds, a volume control, phone or email alerts.

## Open questions
- Should the sign-in and email-verification waits also make the sound when the Sound switch is on but Wait for me
  is off? Suggested: yes, the Sound switch alone decides (owner said "those too").
- If Chrome blocks sound until the panel has been clicked once, the spec decides how to make sure it plays (for
  example the Start button counts as that click) and says so.
