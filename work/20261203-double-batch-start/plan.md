---
id: 20261203-double-batch-start
---

# Plan: Two quick clicks on "Start batch" run two batches at once

## Approach
The panel will remember that a batch is "starting" from the moment Start is clicked, and turn the Start button off
at once. A second click while the first start is still talking to the server does nothing. If the start fails
(server down, no tab, `/batch/start` says no), the flag is cleared and the button works again. A batch that does
start behaves exactly as before.

Technically: in `filler/panel/panel.js`, add `let starting = false;` next to `let batch = null;`. In `startBatch`,
check `if (batch || busy || starting) return;`, then set `starting = true` and `$('batchStart').disabled = true`
before the first `await`. The part up to creating `batch` goes inside `try { ... } finally { starting = false; if
(!batch) $('batchStart').disabled = false; }`. The batch loop and its own `try/catch/finally` are unchanged.

## Interface
- `startBatch()` in `filler/panel/panel.js` (unchanged name and arguments). A call made while an earlier call is
  still starting returns without calling the server.
- `let starting` (module variable, inside the `// ---------- batches ----------` section, so the reproduction's slice
  of the file includes it).

## Size budget
- Files to change: 1 code file (`filler/panel/panel.js`), 1 new test file, plus work-item docs.
- Lines added/removed: ~15 in `panel.js`; test ~100.
- New libraries: none.

## Steps (in order)
1. `filler/test/acceptance-20261203-double-batch-start.test.js` (test-writer): built from
   `work/20261203-double-batch-start/repro-double-start.js`, one test per AC. Fails today on AC-1.
2. `filler/panel/panel.js`: add `starting`, set it and disable the button before the first await, clear it in a
   `finally` around the start-up part.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `filler/test/acceptance-20261203-double-batch-start.test.js` AC-1 (two calls 50 ms apart: one `/batch/start`, no "Cannot set properties of null") |
| AC-2 | same file, AC-2 (`/batch/start` returns `ok: false`, then a later call starts a batch) |
| AC-3 | same file, AC-3 (one call shows the same messages as before the change) |

## Risks
- Riskiest step: making sure every early return (no tab, server unreachable, `ok: false`) clears `starting`; a
  `finally` covers them all, including an unexpected throw.
- What could break: the Start button staying off after a failed start. AC-2 checks this.

## Options considered and rejected
- Disabling only the button, without a flag: rejected because `startBatch` can be called from code paths other
  than the click, and the test calls it directly.
- Refusing a second open run on the server: out of scope (intent).

## Rollback
Revert the PR on GitHub.

## Divergences
None. Size: panel.js +16/-8 (budget ~15), test 126 lines (budget ~100), within budget. Simplifier pass skipped: the code change is one 16-line guard.

## Progress
- 2026-12-03 Plan committed
- 2026-12-03 Failing test committed (55a9c92); fix applied in filler/panel/panel.js: AC tests 3 pass, 0 fail
- 2026-12-03 Verify round 1: PASS (evidence-check: all evidence holds up)
- 2026-12-03 Fix mode off; intent status done; closed out
