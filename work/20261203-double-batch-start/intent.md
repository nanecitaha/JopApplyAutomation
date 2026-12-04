---
id: 20261203-double-batch-start
title: Two quick clicks on "Start batch" run two batches at once, and one crashes with "Cannot set properties of null (setting 'resumeSource')"
type: bugfix
status: ready
originator: bug-hunt
created: 2026-12-03
---

# Intent: Two quick clicks on "Start batch" run two batches at once

## Problem
The owner saw Greenhouse applications end with
`The batch stopped: Cannot set properties of null (setting 'resumeSource')`.

**Cause.** In the extension's side panel (`filler/panel/panel.js`), `startBatch()` only refuses a second start if a
batch already exists (`if (batch || busy) return`). But the batch is created, and the Start button disabled, only
*after* two server calls (`syncBank` and `/batch/start`). A second click during that second or so passes the check
and starts a second batch. Both loops then share one `batch` variable (the second overwrites the first, so both use
the second run id and fill in the same tab). When one loop ends (here: "3 jobs in a row ended the same way"), its
`finally` sets `batch = null`. The other loop is still filling a Greenhouse page; when that returns,
`applyToCurrent` runs `batch.resumeSource = result.resume.source` (`panel.js:1030`) and crashes with this message.
The catch block then also fails (`batch.runId` on null), so the job it was on is left `in_progress` and is later
marked `abandoned`.

Greenhouse shows it because Greenhouse jobs go through `applyToCurrent`, the one place that sets `resumeSource`
without checking `batch` first. Workday paths (`panel.js:840`, `897`) check `if (batch)`, so they don't crash, but
their results go to the wrong run.

**Evidence from the owner's database (read-only):** on 2026-12-04 two Auto batch runs started 2.4 seconds apart.
The second ended "Stopped: 3 jobs in a row ended the same way" one second before the first was closed as "Replaced
by a new batch", and the job running at that moment ended `abandoned`. The first job of the second run also failed
with "Another debugger is already attached to the tab", because both loops were filling the same tab.

**Steps to reproduce**
1. Open the side panel, choose Auto, set a count.
2. Click "Start batch" twice within about a second.
3. Let one batch stop (for example 3 jobs in a row with the same failure) while the other is filling a Greenhouse job.

**What happens:** "The batch stopped: Cannot set properties of null (setting 'resumeSource')", and the current job is
abandoned. Before that, two batches fill jobs in the same tab at once.

**What should happen:** the second click does nothing (one batch only), and the batch never crashes this way.

**Reproduction command** (runs the panel's real `startBatch`, `batchLoop` and `applyToCurrent`, copied from
`panel.js` at run time, with Chrome and the server stubbed; waits are shortened 100x). The script is
`work/20261203-double-batch-start/repro-double-start.js`:

```
node work/20261203-double-batch-start/repro-double-start.js filler/panel/panel.js
```

Output with two clicks 50 ms apart:
```
startBatch itself then failed: Cannot read properties of null (reading 'runId')
Batch messages shown in the panel:
  Job 1 of 50: Cala Health - x (greenhouse)
  Job 1 of 50: Cala Health - x (greenhouse)
  Cala Health: No form fields found.
  Job 1 of 50: Cala Health - x (greenhouse)
  Cala Health: No form fields found.
  Job 1 of 50: Cala Health - x (greenhouse)
  Stopped. Nothing was processed.
  The batch stopped: Cannot set properties of null (setting 'resumeSource')
```
With one click (`ONE=1 node ...`) the last line and the "startBatch itself then failed" line do not appear.
("Cala Health" is a stub name in the script.)

## Proposed outcome
Only one batch can run in the panel at a time, however fast Start is clicked. A batch that ends never makes another
job crash.

## Affected users and systems
The owner, when starting batches from the side panel. `filler/panel/panel.js` only.

## Constraints
The extension stays plain JavaScript with no build step. Don't change the Auto Submit rules.

## Out of scope
Server-side refusal of a second open run (the server already closes older runs as "Replaced by a new batch").

## Open questions
None.
