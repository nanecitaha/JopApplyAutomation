---
id: 20261203-wait-for-human
title: Wait for human response (Workday Smart Filler)
type: feature
status: ready
originator: owner
created: 2026-12-03
---

# Intent: Wait for human response (Workday Smart Filler)

## Problem
When the Workday Smart Filler hits anything it can't handle, the job ends as Needs you (`needs_human`) at once
and the batch moves to the next job. Examples: a CAPTCHA, a required question with no answer, an input that didn't
take, an AI fix that didn't work, or Next not moving on. Even when the owner is at the computer and could fix it in
a few seconds, the job is dropped and has to be restarted by hand later.

## Proposed outcome
- The extension's side panel gets a **"Wait for me"** switch with a minutes box. It sits on the panel where a batch is
  started and on Fill. Off by default, 5 minutes by default, and it remembers the last choice.
- **Switch off:** nothing changes. The filler never waits for a person, and jobs go to Needs you as today.
- **Switch on:** whenever the Workday filler would end a job as Needs you, for any reason, it waits instead. Its
  window comes to the front. The panel shows the reason, a countdown and two buttons:
  - **"I fixed it, continue"**: the filler goes on from where it stopped.
  - **"Skip now"**: the job goes to Needs you, as today, and the batch moves on.
  - When the countdown runs out, it acts as Skip now.
- After continuing, the job keeps the same Review checks as today. Auto submit and manual submit are unchanged.
- The filler itself still never types ID numbers (tier 1) and never solves CAPTCHAs. The person does those in the
  window.
- **Auto batch limits** (90 seconds with no progress, 8 minutes in all): unchanged when the switch is off. When it is
  on, the wait time the person set is added to both.
- **Pause between jobs** (today 15 seconds, `autoDelay` in the extension settings): moves to the panel's first screen
  as a typed number of seconds, at least 5 and at most 60.

## Affected users and systems
- The owner (and other approved users) running Workday applications from the extension, in Auto and Manual batches
  and with Fill.
- `filler/panel/` (switch, minutes box, countdown, buttons, pause box), `filler/lib/limits.js` (Auto batch limits),
  `filler/workday/` and `smart-filler/src/engine.js` (waiting instead of ending as `needs_human`), and the server's
  page-by-page filler route if Workday runs there.

## Constraints
- Rules to change, with the owner's approval in chat on 2026-12-03:
  - `docs/no-stop-filler.md:7` "The filler never waits for a person on a question": still true with the switch off;
    exception when it is on.
  - `docs/no-stop-filler.md:226` Auto batch limits: the wait time is added when the switch is on.
  - README.md's Needs you description (line 140 and the Smart Filler section) gets the same note.
- Unchanged: the Review checks, the Auto Submit rules, the answer tiers, the AI safety checks. The filler never
  answers tier 1 fields or solves CAPTCHAs.
- Workday changes need `npm run test:workday-live` before the PR (never with `--submit`).
- The extension stays plain JavaScript with no build step.

## Out of scope
- The in-tab filler for Greenhouse, Lever, Ashby and other sites. The owner wants it there too later and asked to be
  reminded.
- Any change to what counts as Needs you, or to the Review checks.

## Open questions
- If Workday runs in the server's own window (`workdayWhere: server`) rather than in Chrome, how do the panel's
  buttons reach it? The spec decides, or limits the feature to one route and says so.
- Does "I fixed it, continue" re-check the page and stop again if the problem is still there? Suggested: yes, and it
  waits again with the time left.
