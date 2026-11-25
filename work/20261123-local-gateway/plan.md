---
id: 20261123-local-gateway
---

# Plan: Job Apply on the Mac also starts the sign-in gateway

## Approach
The launcher gets a third service, the gateway, started the same way as the server and dashboard, listening on 127.0.0.1:8470
with address `http://localhost:8470`. The gateway learns two things: `http://localhost` is an allowed address (nothing else
over http), and in that mode it answers only requests whose Host is `localhost:<port>` (421 otherwise; 127.0.0.1 keeps its
existing 301). The launcher asks for the admin's gateway password if there is none, and prints the download link.
The unlinked Smart Filler copy's "sign in by hand" message gets one extra sentence. No sign-in rule is loosened except the
exact-`localhost` http exception the owner approved.

## Interface
- `launcher.copy_ports(config_path, server_port=None, dashboard_port=None, gateway_port=None) -> (server, dashboard, gateway)` (gateway default 8470, from `ports.gateway`)
- `launcher.gateway_enabled(config_path, no_gateway=False) -> bool` (false for `--no-gateway` or `"gateway": false`)
- `launcher.ask_admin_password(db_path, email, dialog, ask=input/getpass) -> None` (uses `gateway.password_problem`, `gateway.hash_password`; prints `python gateway/gateway.py set-password <email>` when it can't ask)
- CLI: `--gateway-port N`, `--no-gateway`
- `gateway.gateway.local_origin_ok(public_origin) -> bool`: true for https://..., or http://localhost[:port] exactly
- Gateway handler: with an `http://localhost:P` origin, Host not `localhost:P` and not a redirect host -> 421, empty body
- `launcher.is_our_process` also matches `gateway/gateway.py`
- No new `--server-port` option on the gateway unless the test for command-line ports shows it's needed (server port reaches it via the config, as `app_config` does today); decided in step 2.

## Size budget
- Files: ~10 (launcher.py, gateway/gateway.py, filler/workday/run.js, gateway/README.md, README.md, config.example.json, + the test files from the test-writer)
- Lines: ~150 added in code, ~60 docs, tests separate
- New libraries: none (`getpass` is standard library)

## Steps (in order)
1. `gateway/gateway.py`: allow `http://localhost[:port]` in `main()`; add the Host check in `route()` when the origin is http://localhost.
2. `launcher.py`: ports/flags/config switch; `Service('Gateway', ...)`; port-taken-by-other -> skip gateway with a message naming the program, rest still starts; `is_our_process`; status/log; print the download line once the gateway answers.
3. `launcher.py`: admin password step after `set_up_admin`, never logged.
4. `show_extension_help` and dashboard help text name the download page.
5. `filler/workday/run.js`: add the Requirement 12 sentence to `BY_HAND` only when the copy has no `connection.json` (the run already knows from where its server address came; I'll read that in the code and name it in Progress).
6. Docs: `gateway/README.md` ("On the owner's Mac"), `README.md`, `config.example.json`.

## Tests that prove it
| AC | Test |
|---|---|
| AC-1..6, 12, 13 | `test_acceptance_20261123_local_gateway.py` (launcher, temp folders, fake ports) |
| AC-7, 8 | `gateway/test_acceptance_20261123_local_gateway.py` |
| AC-9, 10, 11 | `smart-filler/test/acceptance-20261123-local-gateway.test.js` (real Chromium, mock Workday, temp db) |
| AC-14 | existing suites + `.claude/scripts/syntax-check.sh` |

## Risks
- Riskiest step: AC-9. Chrome might drop the `__Host-`/`Secure` cookies on http://localhost. If so I stop and ask you; I will not weaken the cookies.
- The Host check could lock the owner out if something reaches the gateway by another name; the 127.0.0.1 redirect covers the usual case.
- The launcher's password prompt must never echo or log the password.
- Port 8470 taken by IIS or another program must not break the launch.
- **Build order:** the spec says to build after 20261123-workday-account-creator merges (both touch `filler/workday/run.js`). Only its spec is on main; its work branch is not merged. My run.js edit is one line (`BY_HAND`), so conflicts should be small, but you may prefer to wait.

## Options considered and rejected
- Making the Python server answer `/accounts/*` (out of scope, you chose the gateway).
- HTTPS on the Mac (out of scope).
- Allowing `127.0.0.1` as the address (cookies/Origin check are per host name; rejected by spec).

## Rollback
`--no-gateway` (or `"gateway": false`) turns it off; reverting the PR removes it. The VPS uses an https address and is unaffected.

## Divergences
- `copy_ports` still returns two ports (existing tests expect that); the gateway port comes from a new `gateway_port()`.
- `wait_for_ports` gained a `watch` callback so services that die during the startup wait are restarted (found by AC-2).
- Built before 20261123-workday-account-creator merged; the run.js change is one line.
- Size: 10 files, ~886 lines added incl. ~700 lines of tests (budget ~210 non-test).

## Progress
- 2026-11-23 Plan committed
- 2026-11-23 Tests committed (0845915); gateway, launcher, run.js, docs done; acceptance tests pass. Linked copy detected in run.js by base ending in /ext. copy_ports kept 2-tuple (existing tests); new gateway_port().
- 2026-11-23 Verify round 1: FAIL (AC-2: launcher only watched services after waiting for all ports). Fixed: wait_for_ports now watches/restarts while waiting.
- 2026-11-23 Verify round 2: PASS
- 2026-11-23 Simplifier pass done; closed out.
