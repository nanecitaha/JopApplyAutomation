---
id: 20261205-close-frees-ports
title: Close Job Apply frees the ports even when the launcher is gone
type: bugfix
status: draft
originator: owner
created: 2026-12-05
---

# Intent: Close Job Apply frees the ports even when the launcher is gone

## Problem
Owner, 2026-12-05: "we need to make sure that close command also free the ports".

On 2026-12-05 the launcher (pid 37099, started 2026-12-03 20:43) was no longer running, but the
Server (pid 37156, port 5070), Dashboard (pid 37157, port 4173) and Gateway (pid 37161, port 8470)
it started were still running, now owned by the system (parent pid 1). `data/app-status.json` still
listed all three as "running".

In that state, **Close Job Apply** (`launcher.py --stop`) asks only the launcher to close. It finds
no live launcher in `data/app.lock`, prints "Job Apply is not running." and leaves all three
services running, so their ports stay taken (`stop_running`, launcher.py:426). The leftovers are only
cleared the next time Job Apply is started (`stop_leftovers`, launcher.py:389, called at
launcher.py:457).

This breaks README.md "Running → Close": "Each one also stops anything the app started".

Steps to reproduce: start Job Apply; kill the launcher process alone (for example `kill -9 <launcher
pid>`); double-click Close Job Apply. What happens: "Job Apply is not running.", ports 5070, 4173 and
8470 still in use. What should happen: the three services are stopped and the ports are free.

## Proposed outcome
- Every way of closing stops any Server, Dashboard or Gateway that Job Apply left behind and frees
  their ports, even when the launcher is already gone. That covers Close Job Apply on macOS, the Windows
  Close command and the dashboard's **Close app** button.
- Close says how many leftover services it stopped.
- With the launcher running, closing works exactly as it does now.

## Affected users and systems
The owner, whenever they close the app. `launcher.py` (`--stop`), `Close Job Apply.command`,
`Close Job Apply.cmd`, and the dashboard's Close app button (finder dashboard and/or server).

## Constraints
- Close only stops processes Job Apply itself started (the existing `is_our_process` check). If
  another program holds one of those ports, Close leaves it running and says which port is still
  in use.
- Must not change the normal close path when the launcher is alive.

## Out of scope
- Why the launcher stopped on 2026-12-05.

## Open questions
- How should the dashboard's Close app button act when the launcher that normally handles it is
  gone? The spec writer resolves this.
