---
id: 20261122-gateway-empty-secret
---

# Plan: An empty gateway-secret file stops the gateway from starting

## Approach
When the gateway finds its secret file but the file is empty or holds only spaces, it currently tries to make the
file again, finds it already there, and starts over forever until Python stops it. After the change it waits a
moment (in case another gateway starting at the same time is writing the file right then), and if the file is still
blank it makes it readable by this account only and writes a new secret into it. A file that already holds a secret is
only read, never written.

Technical detail, all in `load_gateway_secret(path)` in `gateway/gateway.py`:
- Read the file. If it holds a non-blank secret, return it (unchanged).
- Otherwise make a new secret and try the exclusive create (`O_CREAT | O_EXCL`, mode 600), exactly as today. If that
  works, write the secret and return it (the "no file" case is unchanged).
- If the exclusive create fails because the file exists: re-read it up to 20 times, 0.05 s apart (about 1 second in
  all). If a secret appears, return it. That is another gateway that created the file a moment ago and was writing it,
  so two gateways starting at once still end up with the same secret.
- If it is still blank after that: `os.chmod(path, 0o600)` first (so the secret never sits in a file others can read),
  then open it with `O_WRONLY | O_TRUNC`, write the new secret and a newline, and return it.
- No recursion is left.

## Interface
No new names. The existing function keeps its name, arguments and return value:
- `gateway.load_gateway_secret(path) -> str`: the secret in the file at `path`. A missing file is created (mode 600)
  with a new secret. An empty or blank file gets a new secret written into it (mode 600). A file that already holds a
  secret is returned as is and never changed.
- For a blank file the call takes about 1 second (the wait for a gateway that may be writing at that moment).

## Size budget
- Files to change: 1 code file (`gateway/gateway.py`), plus the locked tests the test-writer adds.
- Lines added/removed: ~15 in `gateway/gateway.py`; tests ~60.
- New libraries: none (`os`, `secrets`, `time` are already imported).

## Steps (in order)
1. Tests (test-writer, before code): the failing tests for this item, next to the gateway's tests
   (`gateway/test_acceptance_20261122_gateway_empty_secret.py`, the name CLAUDE.md asks for with the dashes made
   underscores so Python can import it, or new tests in `gateway/test_gateway.py`, the test-writer's choice).
2. `gateway/gateway.py`, `load_gateway_secret`: replace the recursive retry with the wait-then-fill described above.
3. Run `python3 -m unittest gateway.test_gateway`, the new acceptance file, the reproduction from `intent.md`, and
   `.claude/scripts/syntax-check.sh`.
4. End-to-end check for the verifier: in a temp folder, a `config.json` plus an empty `gateway-secret`, start
   `JOB_APPLY_CONFIG=<temp>/config.json python3 gateway/gateway.py --db <temp db> serve --public-origin https://jobs.test --listen 127.0.0.1:<free port>`,
   see it start and the file fill with a secret (mode 600); the dashboard reads that same file
   (`finder/src/shared/accessKey.js` `loadGatewaySecret`, re-read every 30 s by `finder/src/ui.js`), so it accepts the
   gateway's requests.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | test: an empty file and a blank (spaces/newline only) file each get a secret back, and the file then holds it; plus the reproduction script from `intent.md` printing `secret: True` |
| AC-2 | test: a file holding a secret returns it, and the file's bytes and modification time are unchanged |
| AC-3 | test: after AC-1 (starting from a mode-644 empty file) the file's mode is 600 (POSIX only; skipped on Windows, where modes don't apply) |
| AC-4 | `python3 -m unittest gateway.test_gateway`: `Ran … tests … OK` |
| Constraint: two at once | test: one call creates the file and writes it a moment later while a second call is already running; both return the same secret (the "no file" race still converges) |

## Risks
- Riskiest step: the wait. Too short, and a gateway that loses the exclusive create could overwrite the other's secret
  while it is still being written; 1 second is far longer than the microseconds between create and write.
- What could break: a blank file now costs about 1 second at start-up, once (after that the file holds a secret).
- Known limit, not made worse: if the file is already blank *and* two gateways start within the same second, each may
  write its own secret and one of them would be rejected by the dashboard until restarted. Before this change that same
  case crashed both. Fixing it fully needs a file lock, which differs between Windows (`msvcrt`) and macOS (`fcntl`);
  that is more code than this rare case is worth. The launcher starts one gateway.
- Windows: `os.chmod(path, 0o600)` only clears the read-only flag there, the same as today's create.

## Options considered and rejected
- Write into the blank file straight away, as the spec's design sentence says, without waiting (rejected: when two
  gateways start on a missing file, the loser of the exclusive create sees the winner's file before the secret is in
  it and would overwrite it, breaking the "same secret" constraint that works today).
- Delete the blank file and redo the exclusive create (rejected: a second gateway could delete the first one's file
  after it was filled, so they end up with different secrets).
- Write a temp file and publish it with `os.link` / `os.replace` (rejected: more code; the blank-file race still needs
  a lock to be fully safe, so it doesn't buy enough).
- A file lock (`fcntl` / `msvcrt`) (rejected: two platform paths for a case the launcher doesn't create).

## Rollback
Revert the PR on GitHub. Only `load_gateway_secret` changes; a secret file it wrote stays valid for the old code.

## Divergences
- Size: the code stayed in budget (`gateway/gateway.py`: 19 added, 7 removed, against ~15). The tests came out much
  bigger than the ~60 lines planned: `gateway/test_acceptance_20261122_gateway_empty_secret.py` is 325 lines, because the
  spec's real-world check starts the real gateway and the real dashboard and signs in through them, which needs a small
  harness. Whole branch, from `git diff --shortstat origin/main...HEAD`: 4 files changed, 445 insertions(+), 7 deletions(-),
  of which the plan and verification records are the rest.
- The tests went into the new acceptance file (one of the two places step 1 allowed), not into `gateway/test_gateway.py`.
- Reading the file moved into a small helper, `read_gateway_secret(path)`, so the retry loop and the first read share it.
  It is not used anywhere else.

## Progress
- 2026-11-22 Plan committed
- 2026-11-23 Failing tests locked (bd0116d): 8 tests, 7 failing on main with the RecursionError
- 2026-11-23 Fix in load_gateway_secret: acceptance `Ran 8 tests … OK`, gateway.test_gateway `Ran 56 tests … OK`, reproduction prints `secret: True`, mode 600
- 2026-11-23 Verify round 1: PASS
- 2026-11-23 Simplifier: no changes needed. Re-ran: acceptance `Ran 8 tests … OK`, gateway.test_gateway `Ran 56 tests … OK`, evidence-check `all evidence holds up` (one unexplained failure in the gateway.test_gateway re-run in 1 of 11 runs, not reproduced; disclosed in the PR)
- 2026-11-23 PR opened: https://github.com/nanecitaha/JopApplyAutomation/pull/6
