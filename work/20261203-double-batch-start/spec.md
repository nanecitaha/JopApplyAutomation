---
id: 20261203-double-batch-start
risk: low
areas:
  - filler/panel/panel.js
  - filler/test/
---

# Spec: Two quick clicks on "Start batch" run two batches at once

## Summary
A second click on "Start batch" while the first is still starting will be ignored, so only one batch runs. This
stops the "Cannot set properties of null (setting 'resumeSource')" crash on Greenhouse jobs.

## Requirements
1. `startBatch` refuses to start while another start is in progress, not only once `batch` exists.
2. The Start button is disabled from the moment it is clicked.
3. If a start fails (server down, `/batch/start` says no), the button works again.

## Design
Mark the panel as "starting" (or disable the button) at the top of `startBatch`, before any `await`, and clear it in
every early-return path and in `finally`.

## Acceptance criteria
- AC-1: When `startBatch` is called twice 50 ms apart (the reproduction in `intent.md`), `/batch/start` is called
  once, and no panel message contains "Cannot set properties of null".
- AC-2: When `startBatch` is called once and `/batch/start` returns `ok: false`, a later `startBatch` call starts a
  batch normally.
- AC-3: A single batch behaves as before: the one-click run of the reproduction shows the same messages as today.

The test goes in `filler/test/acceptance-20261203-double-batch-start.test.js` (run with `node --test`), built from
`repro-double-start.js` in this folder.

## Real-world check
- Real input to test with: the reproduction script (real panel code, stubbed Chrome and server).
- End-to-end check: not needed beyond the script; the change is a guard on one button.
- Live check after merge (optional): the owner double-clicks Start once and sees a single batch in the dashboard.

## Policies applied
None.

## Flagged concerns
None.

## Risk
Low: one guard in the panel's start function. Easy to undo.

## Out of scope
- Changing the server's batch handling.
