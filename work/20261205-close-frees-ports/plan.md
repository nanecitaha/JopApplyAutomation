---
id: 20261205-close-frees-ports
---

# Plan: Close Job Apply frees the ports even when the launcher is gone

## Approach
Close keeps asking a live launcher to close, exactly as today. After that, whether or not a
launcher was there, it looks at the app's three ports and stops whatever is still listening on
them: a polite stop first, then a forced one after a few seconds. It prints how many it stopped.
When the launcher is gone, the dashboard's **Close app** button starts that same Close command
in the background instead of refusing.

Technical:
- `launcher.free_ports(ports, grace=STOP_GRACE_SECONDS, sleep=time.sleep)` finds listening pids per
  port (`lsof -t -iTCP:<port> -sTCP:LISTEN`; Windows: `netstat -ano -p TCP`, LISTENING rows),
  never its own pid, sends SIGTERM (Windows `taskkill /PID <pid> /T`), waits until every port is
  free or `grace` runs out, then SIGKILL (Windows `taskkill /F /T`) and waits up to 3 s more.
  Returns `(stopped_pids, busy_ports)`.
- `launcher.stop_running(lock, ports)`: the existing launcher branch (unchanged messages), then
  `free_ports(ports)`. Messages:
  - launcher closed, nothing else: "Job Apply is closed." (as today)
  - no launcher, nothing on the ports: "Job Apply is not running." exit 0
  - leftovers stopped: "Stopped N leftover service(s) on ports …." plus "Job Apply is closed." exit 0
  - a port still busy: "Port P is still in use." exit 1
  - launcher did not close in time: as today, exit 1 (ports are still freed first).
- `launcher.close_ports(args, status_path)`: the ports Close clears: server, dashboard and gateway
  from the config/arguments (defaults 5070, 4173, 8470), plus any `port` listed in
  `app-status.json`'s services (so a copy started on other ports, such as the tests' spare ports, is
  cleared too). Sorted, no duplicates, no `None`.
- `main`: `if args.stop: return stop_running(lock, close_ports(args, status_path))`.
- `finder/src/ui.js` `requestClose(dataDir, now, start = spawnStop)`: when managed, write the close
  request as today. When not managed, call `start(dataDir)` and return `{ closing: true }`.
  `spawnStop(dataDir)` runs `python3` (`python` on Windows) `<ROOT>/launcher.py --stop --no-browser
  --data-dir <dataDir>` plus `--config <JOB_APPLY_CONFIG>` when that is set, with
  `detached: true, stdio: 'ignore'`, then `unref()`. The child outlives the dashboard it stops.
- README "Running → Close": Close also frees ports 5070, 4173 and 8470 (or the configured ones),
  stopping whatever program is on them.

## Interface
- `launcher.free_ports(ports, grace=STOP_GRACE_SECONDS, sleep=time.sleep) -> (list[int] stopped_pids, list[int] busy_ports)`
- `launcher.stop_running(lock, ports) -> int` (exit code)
- `launcher.close_ports(args, status_path) -> list[int]`
- `python3 launcher.py --stop [--data-dir DIR] [--config FILE] [--server-port N] [--dashboard-port N] [--gateway-port N]`
- `finder/src/ui.js`: `requestClose(dataDir, now = Date.now(), start = spawnStop) -> { closing: true }`;
  `POST /api/app/close` answers 200 `{ closing: true }` when the status file is missing or stale.

## Size budget
- Files to change: ~5 (`launcher.py`, `finder/src/ui.js`, `README.md`, plus the acceptance tests
  `test_acceptance_20261205-close-frees-ports.py`-style file and `finder/test/acceptance-20261205-close-frees-ports.test.js`)
- Lines added/removed: ~90 in code and docs, tests extra (~250)
- New libraries: none.

## Steps (in order)
1. `launcher.py`: add `free_ports` and `close_ports`; change `stop_running(lock, ports)`; pass ports from `main`.
2. `finder/src/ui.js`: `spawnStop` and the new not-managed branch of `requestClose`.
3. `README.md`: Close section.
4. Run every test listed in CLAUDE.md for the parts changed (launcher, finder), syntax check, verifier.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | Python acceptance test: real launcher on spare ports + temp data dir, kill -9 the launcher, `launcher.py --stop`, real sockets show the ports free |
| AC-2 | Python acceptance test: real launcher running, `--stop` prints "Job Apply is closed.", ports free |
| AC-3 | Python acceptance test: nothing running, prints "Job Apply is not running.", exit 0 |
| AC-4 | Python acceptance test: a SIGTERM-ignoring listener on a spare port is forced off by `free_ports` / `--stop` |
| AC-5 | Node acceptance test: real app on spare ports, launcher killed, `POST /api/app/close` answers `{ closing: true }`, ports free within 10 s |
| AC-6 | `python3 -m unittest test_launcher`, `cd finder && npm test` |

## Risks
- Riskiest step: stopping by port also stops a program the owner started by hand on those ports.
  That is the owner's explicit choice (spec, Flagged concerns).
- What could break: `free_ports` killing its own caller (excluded by pid); `lsof` missing (then no
  pids found, port reported busy, exit 1 rather than a crash); the dashboard's detached child dying
  with the dashboard (prevented by `detached` + new session + `unref`).
- Windows `netstat` parsing is untested on this Mac; kept small.

## Options considered and rejected
- Reuse `stop_leftovers` (pids from the status file): rejected, the owner asked to clear the ports
  whatever is on them, and a status file may be missing.
- Have the dashboard kill the server/gateway itself in Node: rejected, duplicates the launcher's logic.
- Restart a dead launcher: out of scope.

## Rollback
Revert the PR on GitHub. Close goes back to only asking the launcher.

## Divergences
- `stop_running(lock, ports=())`: `ports` has a default so the existing tests in `test_launcher.py`, which call `stop_running(lock)`, still run unchanged.
- `finder/src/ui.html` (not in the spec's areas): when the launcher is gone the dashboard hid the panel holding **Close app**, so AC-5's "pressing Close app" was impossible. It now keeps the panel visible (with no process list) when `GET /api/app` says `canClose`.
- `spawnStop` refuses (409, "started by hand") when `JOB_APPLY_CONFIG` is not set, and `GET /api/app` adds `canClose`. Reason: a dashboard the launcher did not start can't know its copy's ports, and the first version ran a real `launcher.py --stop` on the default ports from the existing test `ui.test.js` ("closing only works when the launcher runs it"). That restarted the owner's running services once on 2026-12-05 during this build; the launcher was alive and restarted them. Every dashboard the launcher starts has `JOB_APPLY_CONFIG`, so requirement 3 is unchanged for real use, and the existing test stays as it is.
- Size: budget ~90 lines in code and docs; actual 110 added / 25 removed in `launcher.py`, `finder/src/ui.js`, `finder/src/ui.html`, `README.md` (5 files changed against 3 planned code/doc files, the extra being `ui.html`). Whole branch incl. tests and work files: 8 files, 598 insertions, 25 deletions.

## Progress
- 2026-12-05 Plan committed
- 2026-12-05 Failing tests committed by test-writer (test: failing test for 20261205-close-frees-ports); fix mode on
- 2026-12-05 Implemented free_ports/close_ports/stop_running, dashboard spawnStop, README; guard on JOB_APPLY_CONFIG and Close app button visibility
- 2026-12-05 Verify round 1: PASS
- 2026-12-05 Simplifier pass on free_ports; tests and evidence-check re-run, all pass
- 2026-12-05 Close-out: divergences and size recorded, status done
