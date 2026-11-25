# work/

One folder per work item: `work/<id>/`, where `<id>` is the date plus a short slug, for example `20261122-export-pdf`.

| File | Written by | Accepted when |
|---|---|---|
| `intent.md` | `/intent-capture`, from the owner's own words | the owner says "accept" in chat |
| `spec.md` | `/spec-writer` | the owner merges the `docs/<id>` PR |
| `plan.md` | the builder (`/build-item`), including its *Progress* log | high risk: the owner approves it. Otherwise it is reviewed with the PR |
| `verification.md` | the `verifier` subagent | CI's *Evidence check* re-runs every test it cites (CI is off for now, owner 2026-11-24: run `.claude/scripts/evidence-check.sh` locally) |
| `evidence/` | the builder and verifier (screenshots and similar) | part of the code PR |

The acceptance tests live in `tests/acceptance/` (`ACCEPTANCE_DIR` in `.claude/hooks/kit.conf`).
They are written before the code, and the commit `test: acceptance tests for <id>` locks them.

The `status` field in `intent.md` on `main` is the item's state:
- `draft`: only on the docs branch
- `ready`: the spec PR was merged, so a builder may start
- `done`: the builder's PR was merged
- `parked`: on hold

The rest of the state comes from GitHub:
- "Building" means a `work/<id>` branch exists.
- "In review" means a `work/<id>` PR is open.

`/orchestrate` reads all of this and shows the board.

`/bug-hunt` writes its reports to `work/_reports/`. That includes `bug-hunt-dismissed.md`,
the owner's dismissed bugs with their reasons, which later hunts read so they don't report
the same bug twice. Folders whose names start with `_` aren't work items.

Templates are in `work/_template/`. Never edit an accepted `intent.md` or `spec.md` silently. If the goal changes, capture a new intent, or amend the files in a new docs PR.
