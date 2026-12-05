---
id: 20261205-close-frees-ports
risk: medium
areas:
  - launcher.py
  - test_launcher.py
  - finder/src/ui.js
  - finder/test/
  - README.md
---

# Spec: Close Job Apply frees the ports even when the launcher is gone

## Summary
If the Job Apply window (the launcher) dies on its own, the Server, Dashboard and Gateway it started keep
running and keep ports 5070, 4173 and 8470 busy, and Close does nothing. After this change, every
Close clears those ports: whatever is still listening on them is stopped.

Owner, 2026-12-05: "just clear these ports when close is called".

## Requirements
1. `launcher.py --stop` (Close Job Apply on macOS, Close Job Apply.cmd on Windows) first asks a live
   launcher to close, as today. Then, launcher or not, it stops every process still listening on the
   app's ports: server, dashboard and gateway (from the config, else 5070, 4173, 8470). It waits until
   the ports are free (forcing a process that ignores the polite stop), and prints what it stopped.
2. With nothing running and the ports already free, it prints "Job Apply is not running." and exits 0.
3. Dashboard **Close app** when the launcher is gone (status file stale): instead of today's 409, the
   dashboard starts `launcher.py --stop` as a detached process and answers `{ closing: true }`, so the
   page shows "Job Apply is closed" and the ports are cleared.
4. README.md "Running → Close" says Close also frees ports 5070, 4173 and 8470, stopping whatever is on
   them.

## Design
Plain language: Close asks the launcher to close, then makes sure the three ports are empty by stopping
whatever is still on them.

Technical:
- New `free_ports(ports)` in `launcher.py`: for each port, find the listening pids (`lsof -t
  -iTCP:<port> -sTCP:LISTEN` on macOS/Linux, `netstat -ano` on Windows), send SIGTERM (Windows:
  `taskkill /PID <pid> /T`), wait up to a few seconds, then force (SIGKILL / `taskkill /F`). Returns
  what it stopped and any port still busy.
- `stop_running(lock, ports)` calls it after the launcher branch, whether or not there was a holder.
  Exit 0 when all ports are free.
- `finder/src/ui.js` `requestClose`: when not managed, spawn `python3 <ROOT>/launcher.py --stop`
  detached (`python` on Windows) and return `{ closing: true }`.

## Acceptance criteria
- AC-1: With the launcher killed and its Server, Dashboard and Gateway still running, `python3
  launcher.py --stop` stops all three and ports 5070, 4173 and 8470 are free afterwards.
- AC-2: With the launcher running normally, `python3 launcher.py --stop` prints "Job Apply is closed."
  and all three ports are free.
- AC-3: With nothing running, `python3 launcher.py --stop` prints "Job Apply is not running." and exits 0.
- AC-4: A process that ignores the polite stop on one of the ports is forced off, and the port is free.
- AC-5: With the launcher killed and the dashboard still running, pressing **Close app** shows "Job
  Apply is closed", and within 10 seconds all three ports are free.
- AC-6: `python3 -m unittest test_launcher` and `cd finder && npm test` pass.

## Real-world check
- Real input: real launcher, server, dashboard and gateway processes on spare ports with a temporary
  data folder (not the owner's `data/`).
- End-to-end check: tests start the app, kill only the launcher, then close via `--stop` and via
  `/api/app/close`, and check each port with a real socket.
- Live check after merge: the owner double-clicks Close Job Apply in the 2026-12-05 situation and the
  ports are free.

## Policies applied
None (no policy skills in `.claude/skills/`). No change to AI safety checks, Auto Submit rules,
answers or `private/`.

## Flagged concerns
- **Owner override (2026-12-05):** "just clear these ports when close is called". This replaces the
  intent's constraint that Close only stops Job Apply's own processes. A program the owner started by
  hand on 5070, 4173 or 8470 (for example `PORT=5070 server/venv/bin/python server/server.py`, as
  README.md suggests for developers) is also stopped by Close. The intent's constraint and the
  README Close section are updated by this item.

## Risk
Medium: it stops processes, including any other program on those three ports. A running search or
batch ends, as with a normal Close. No data, sign-in or money is touched. Easy to undo by reverting.

## Out of scope
- Why the launcher stopped on 2026-12-05.
- Restarting a dead launcher automatically.
