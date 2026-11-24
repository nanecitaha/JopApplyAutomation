---
id: 20261123-local-gateway
risk: high
areas:
  - launcher.py
  - test_launcher.py
  - test_acceptance_20261123_local_gateway.py
  - gateway/gateway.py
  - gateway/test_gateway.py
  - gateway/test_acceptance_20261123_local_gateway.py
  - gateway/README.md
  - README.md
  - config.example.json
  - filler/workday/run.js
  - smart-filler/test/acceptance-20261123-local-gateway.test.js
---

# Spec: Job Apply on the Mac also starts the sign-in gateway, so Smart Filler in a tab reaches job-site accounts

> **Owner review required (sign-in).** This changes which addresses the gateway accepts (`http://localhost`), adds
> a check on the address a request is for, and has the launcher set the admin's gateway password. See *Flagged
> concerns*. Risk is high, so the owner also approves `plan.md` before any code is written.
>
> **Build order:** build after 20261123-workday-account-creator is merged. Both change `filler/workday/run.js`.

## Summary
Today, double-clicking **Job Apply** on the Mac starts the server and the dashboard but not the sign-in gateway. So
Smart Filler in a Chrome tab can't reach the job-site accounts saved on the Mac, and always asks you to sign in by hand.
After this change Job Apply also starts the gateway, at `http://localhost:8470`, reachable from the Mac only. You
download a Smart Filler copy linked to it once, and from then on Smart Filler in a tab uses and saves job-site
accounts. The copy you have now keeps working, and tells you how to get the linked one.

## Requirements
1. **Started with the rest.** The launcher starts the gateway as a third service, next to the server and the dashboard.
   It is watched, restarted and closed the same way (crash restarts, the "keeps crashing" limit, Ctrl+C, **Close app**,
   `--stop`, and the clean-up of leftovers from a launcher that was killed). It has its own log,
   `data/logs/gateway.log`, and shows up in the dashboard's app status as **Gateway**.
2. **Same data as the dashboard.** The gateway uses the same database, config, server port and dashboard port that the
   launcher gives the dashboard (`--db`, `JOB_APPLY_CONFIG`, the ports from the config or the command line).
3. **Its own port.** By default the gateway listens on port 8470. A copy can set `"ports": {"gateway": N}` in its config, or
   start with `--gateway-port N`. It listens on 127.0.0.1 only, as it does today.
4. **Off switch.** `--no-gateway`, or `"gateway": false` in the config, starts Job Apply without it (for a machine
   where IIS or another program already runs the gateway).
5. **Port taken.** If the gateway's port is used by a program that isn't this Job Apply's gateway, Job Apply still
   starts the server and the dashboard. It says which program has the port and that Smart Filler's job-site accounts
   won't work until that program is closed. Nothing else is stopped.
6. **The secret.** On the first start the gateway makes `private/gateway-secret` (mode 600) if it isn't there, and
   reuses it afterwards (current `load_gateway_secret`). The secret is never printed or logged. The dashboard already
   re-reads that file at least every 30 seconds (`finder/src/ui.js:740`), so it needs no change.
7. **A local address.** The launcher starts the gateway with `--public-origin http://localhost:<port>`. The gateway
   accepts `http://` only when the host is exactly `localhost`. Every other address must still be `https://`, as today.
   It also gets `--redirect-host 127.0.0.1`, so `http://127.0.0.1:<port>/...` is sent on to the same path on
   `http://localhost:<port>`. Sign-in cookies belong to one host name, and the gateway's address check compares
   against `localhost`.
8. **Only for this machine's own name.** When the address is `http://localhost:<port>`, the gateway answers only
   requests that say they are for `localhost:<port>` (the Host header), or for `127.0.0.1:<port>`, which it redirects. Any
   other Host gets HTTP 421 and an empty page. This stops a web page that has tricked the browser into treating some
   other name as this Mac (a "DNS rebinding" trick) from reading the gateway's pages.
9. **Everything else about sign-in stays as it is.** Password rules, lock-outs, sessions and their time limits, the
   Origin check on changes, the page's own form value (CSRF), the cookie flags (`Secure`, `HttpOnly`, `SameSite`, the
   `__Host-` names), keys stored only as fingerprints, and the request log. None of these change.
10. **The admin's password.** If the admin has no gateway password when Job Apply starts the gateway, the launcher
    window asks for one, with the same rules and the same double entry as `python gateway/gateway.py set-password`.
    Typing is hidden. Pressing Enter on an empty line skips it for this start. With no window to ask in (`--no-browser`,
    or no terminal), it prints the command to run instead. The password is never printed or logged. It is stored
    as the gateway stores passwords today (scrypt hash).
11. **Telling the owner where it is.** Once the gateway is answering, the launcher window prints one line:
    `Smart Filler download (for job-site accounts): http://localhost:<port>/gateway/extension`. The extension help shown
    on a Mac's first start (`show_extension_help`) also names that page.
12. **The old copy.** A Smart Filler copy that isn't linked to a website (it has no `connection.json`) keeps working as
    today. When it needs a job-site account and gets none, it still says the current "Sign in or create your account on
    this site in this tab…" message, and adds: `Smart Filler can sign in for you once it's the copy from your Job Apply's
    download page: http://localhost:8470/gateway/extension. Load that one in Chrome and remove this one.` A linked copy
    never shows this addition. Nothing removes the old copy by itself.

## Design
**Plain language.** The launcher gets a third entry in its list of services: the gateway, started with the Mac's own
local address. The gateway learns one new thing: on the Mac, `http://localhost` is an acceptable address, and requests
must say they are for `localhost`. Then the owner opens the download page, signs in, and downloads a copy. That copy's
`connection.json` holds `http://localhost:8470` and the owner's key. This uses the same download code as the VPS, with
no changes.

**Technical.**
- `launcher.py`:
  - `copy_ports` also returns the gateway port: from the argument, else `ports.gateway` in the config, else 8470.
  - New arguments `--gateway-port N` and `--no-gateway`. Also read `"gateway": false` from the config.
  - The service is `Service('Gateway', [VENV_PYTHON, gateway/gateway.py, '--db', <data>/jobs.db, 'serve', '--public-origin',
    'http://localhost:<port>', '--redirect-host', '127.0.0.1', '--listen', '127.0.0.1:<port>', '--dashboard-port', <port>],
    log=logs/gateway.log, port=<port>, env={'JOB_APPLY_CONFIG': <config>, 'PYTHONUNBUFFERED': '1'})`.
    The server port reaches it through the config, as today (`app_config`). The plan decides whether the gateway also
    needs a `--server-port` option, for a copy whose ports came from the command line.
  - `prepare()` checks the gateway port like the other two, except that a port taken by someone else leaves the gateway
    out (Requirement 5) instead of stopping the launch.
  - `is_our_process()` also recognises `gateway/gateway.py`, so leftovers are cleaned up.
  - The admin password step runs after `set_up_admin`, using `gateway.password_problem` and `gateway.hash_password`.
    Both are standard library, so the launcher can import them before anything is installed.
- `gateway/gateway.py`:
  - In `main()`, the https-only check allows `http://localhost[:port]` and nothing else (not `127.0.0.1`, not `[::1]`,
    not another name).
  - In the handler, when `public_origin` is `http://localhost:…`, a request whose `Host` isn't `localhost:<port>`
    gets 421, unless it is a redirect host (`127.0.0.1:<port>`, which already gets a 301). With an `https://` address
    nothing changes, so the VPS behaves exactly as now.
  - Cookies keep `Secure` and the `__Host-` names. Chrome treats `http://localhost` as a secure page. This must be
    proven in real Chromium (AC-9), not assumed.
- `filler/workday/run.js`: when there's no account for the site and the copy isn't linked, add the sentence from
  Requirement 12 to the `BY_HAND` message. The run already knows whether it's linked from where its server address
  came from; the plan names how.
- Docs: `gateway/README.md` gets "On the owner's Mac", saying the launcher runs the gateway at
  `http://localhost:8470`, it's for Chrome, and the steps to link a copy. `README.md` gets the same in short.
  `config.example.json` gets `"ports": {"gateway": 8470}` and a note about `"gateway": false`.

## Acceptance criteria
All tests use temp folders, a test database and test people only. They never use `private/`, `data/`, or a real site,
and nothing is submitted.

- AC-1: When Job Apply starts with a temp data folder, something answers on the gateway port (8470 by default), next
  to the server and the dashboard. The app status file lists a service named `Gateway` with its pid and
  `data/logs/gateway.log`.
- AC-2: When the gateway process is killed while Job Apply runs, the launcher starts it again with a new pid, the
  same way it restarts the server (same limits).
- AC-3: When Job Apply is closed (Ctrl+C, **Close app**, or `--stop`), nothing answers on the gateway port any more. When
  a launcher was killed outright, the next start stops its leftover gateway and starts a fresh one.
  A program that isn't this project's gateway is left running.
- AC-4: With `"ports": {"gateway": 8471}` in the config, or `--gateway-port 8471`, the gateway answers on 8471 and not
  on 8470. With `--no-gateway`, or `"gateway": false`, no gateway is started and the server and dashboard start as
  usual.
- AC-5: When another program is listening on the gateway port, Job Apply still starts the server and the dashboard.
  The window names the program on that port and says Smart Filler's job-site accounts won't work until it's closed.
  That program is still running afterwards.
- AC-6: After the first start, `private/gateway-secret` (in the temp config folder) exists with mode 600. A second
  start leaves its contents unchanged. Its value appears in no log file and nowhere in the launcher window's output.
- AC-7: `gateway.py serve --public-origin http://localhost:8470` starts. Each of `http://127.0.0.1:8470`,
  `http://[::1]:8470`, `http://jobs.example.com` and `http://localhost.example.com` is refused with
  `--public-origin must be an https:// address.`, unchanged. `https://jobs.example.com` still starts, as today.
- AC-8: With the local address, `GET /gateway/login` with `Host: localhost:8470` returns 200. With
  `Host: 127.0.0.1:8470` it returns 301 to `http://localhost:8470/gateway/login`. With `Host: evil.example:8470` or
  `Host: localhost:9999` it returns 421 with an empty body. With an `https://` address, all of these behave as they
  do today: the existing `gateway.test_gateway` tests pass unchanged.
- AC-9: In real Chromium (Playwright), with a test person who has a password: open
  `http://localhost:<port>/gateway/login` and sign in. `/gateway/extension` then shows **Download Smart Filler**,
  and the downloaded zip's `smart-filler/connection.json` has `"site": "http://localhost:<port>"`,
  `"server": "http://localhost:<port>/ext"` and a key. A wrong password still gets the usual refusal. After 5 wrong
  tries the account is locked, as today.
- AC-10: In real Chromium, with the downloaded copy loaded as an unpacked extension and signed in once, on the
  localhost Workday mock (`smart-filler/mock/`): when the test database holds a saved account for the mock's site,
  Smart Filler uses it and doesn't show "Sign in or create your account on this site in this tab". When an account is
  saved during the run, it is in the test database afterwards. Nothing is submitted; the run stops at Review or earlier.
- AC-11: With an unlinked copy (no `connection.json`) on the same mock and no account, the panel shows the current
  "Sign in or create your account on this site in this tab…" message followed by the Requirement 12 sentence, with
  `http://localhost:8470/gateway/extension`. A linked copy never shows that sentence.
- AC-12: When the test admin has no password and the launcher runs with a terminal, it asks for one (typing hidden,
  same rules, asked twice). A password that breaks the rules gets the same message `set-password` gives. A valid one
  lets that admin sign in at `/gateway/login`. An empty line skips it, and Job Apply starts anyway. With
  `--no-browser` or no terminal, it doesn't ask and prints `python gateway/gateway.py set-password <admin email>`.
  The typed password appears in no log and nowhere in the window's output.
- AC-13: Once the gateway answers, the launcher window shows
  `Smart Filler download (for job-site accounts): http://localhost:<port>/gateway/extension`.
- AC-14: These all pass: `python3 -m unittest test_launcher`, `python3 -m unittest gateway.test_gateway`,
  `python3 -m unittest gateway.test_acceptance_20261122_gateway_empty_secret`, the new acceptance tests, and
  `.claude/scripts/syntax-check.sh`.

## Real-world check
- Real input to test with: real Chromium (Playwright's) against the real `gateway.py` and the real dashboard
  (`finder/src/cli.js ui`) on localhost, with a temp database and test people. This is the only way to prove that Chrome
  keeps the `Secure` / `__Host-` sign-in cookies on `http://localhost`.
- End-to-end check: AC-9 and AC-10 load the downloaded copy as an extension and fill the localhost Workday mock
  through the local gateway. They stop at Review.
- Live check after merge (optional): the owner double-clicks **Job Apply**, opens the printed download link, signs in,
  loads the copy and removes the old one. Then on a real Workday posting, Smart Filler fills the saved account in and
  the owner stops before submitting.

## Policies applied
None. There are no policy skills in `.claude/skills/`. The repo rules from `CLAUDE.md` apply: no real sites, no
`private/` or `data/`, sign-in changes go to the owner.

## Flagged concerns
For the owner to decide:
1. **A plain `http://` address for sign-in.** Until now the gateway has only ever been reached over HTTPS. On the Mac
   it will be `http://localhost`. Traffic never leaves the Mac, and Chrome treats `localhost` as secure. But it is a
   deliberate exception in sign-in code, limited to the exact name `localhost`. Is that acceptable?
2. **Cookies on `http://localhost` (an assumption).** The sign-in cookies use Chrome's strictest form (`__Host-`,
   `Secure`). This spec assumes Chrome accepts them on `http://localhost`. AC-9 proves it in real Chromium before
   anything ships. If it fails, the builder must stop and ask you, not weaken the cookies.
3. **The new Host check (Requirement 8)** is a small extra sign-in rule, used only on the local address. It guards
   against a known trick where another website poses as this Mac. OK to add?
4. **The launcher asks for your gateway password** (Requirement 10). It is hidden and never logged. It goes into the
   same scrypt hash the gateway already uses. It's asked at each start until you set one or press Enter to skip. Is
   asking at each start fine, or only once?
5. **Two copies in one Chrome.** The old copy isn't removed automatically. Until you remove it, both copies could fill
   the same page. Its message tells you to remove it.
6. **Build order.** This waits for 20261123-workday-account-creator to merge, because both change
   `filler/workday/run.js`.

**The owner's answers (2026-11-23):** "Yes, open the PR", which accepts the suggested answer to each one: 1 yes,
2 yes (stop and ask if AC-9 fails), 3 yes, 4 ask at each start until set or skipped, 5 yes, 6 yes. Merging this PR
confirms them.

The AI safety checks, the Auto Submit rules and the resume tailor are not touched.

## Risk
High. It touches sign-in (which addresses the gateway accepts, a new Host rule, a password step in the launcher) and
what starts on the owner's Mac. It reaches the owner's real database through the gateway when the owner runs it. The
VPS runs with an `https://` address and isn't started by the launcher, so it is unaffected; AC-7 and AC-8 check this.
It's easy to undo: `--no-gateway` turns it off, and reverting the PR removes it.

## Out of scope
- HTTPS on the Mac, or reaching the Mac's gateway from a phone or another computer.
- Any change to weapplywise.com (the VPS) or its IIS setup.
- Job-site accounts themselves (20261123-workday-account-creator).
- The Python server answering `/accounts/*` directly.
- Removing or replacing the old Smart Filler copy automatically.
- Changes to the gateway's pages, Getting started, billing or messages.
