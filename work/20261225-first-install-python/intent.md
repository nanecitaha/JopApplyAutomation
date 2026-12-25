---
id: 20261225-first-install-python
title: First-time install works on someone else's Mac
type: bugfix
status: draft
originator: owner
created: 2026-12-25
---

# Intent: First-time install works on someone else's Mac

## Problem
The owner asked: "is this project ready to be shipped and used by someone else on their own mac?" A first-time install
was tried on 2026-12-25 in clean clones of main (d486d86), on spare ports. Four problems came up:

1. **Apple's own Python is too old, and the message is wrong.** `/usr/bin/python3` is 3.9.6. `anthropic==2.5.0` needs
   Python 3.10 or newer, so pip finds no matching version and setup stops with "Setup could not finish: ... Check your
   internet connection and try again."
   Reproduce: in a fresh clone, `/usr/bin/python3 launcher.py --no-browser --admin-name "Test Person"
   --admin-email test@example.com` with spare `--server-port`, `--dashboard-port` and `--gateway-port`.
2. **Installing a newer Python doesn't fix it.** Running the same clone again with Python 3.14 fails with the same
   error: `first_run_setup()` in `launcher.py` keeps the `server/venv` made by the failed try, which still uses 3.9.
   A second clean clone started with Python 3.14 installs and starts normally.
3. **The manual contradicts the owner's rule.** `README.md`, "Setting up for a new person" item 4 ("only a saved bank
   answer fills those, never the AI") and "Using it" step 2 ("the AI never answers them") are about work authorization,
   sponsorship, non-compete and notice period. The owner's tier 2 rule (2026-11-24, `CLAUDE.md` and README "AI safety")
   lets the AI answer them by reasoning from something the person wrote.
4. **A test closes the owner's running app's sign-in page.** `test_acceptance_20261122_fresh_install_no_admin.py` gives
   its copy spare server and dashboard ports but no gateway port, so the copy uses 8470. Its cleanup runs
   `launcher.py --stop`, which since `20261205-close-frees-ports` stops whatever is on that port. On 2026-12-25 this
   stopped the gateway of the owner's open Job Apply.

## Proposed outcome
- With a Python that is too old, Job Apply stops before installing anything, and says which version it found, which it
  needs and where to get it.
- After a newer Python is installed, opening Job Apply again works, with nothing to delete by hand.
- When setup fails for another reason, the message blames the internet only if that is the cause.
- The manual names the needed Python version and matches the owner's tier 2 rule everywhere.
- Running the tests never touches a Job Apply that is open on the usual ports.

## Affected users and systems
- Anyone installing Job Apply for the first time, on macOS or Windows (same startup code).
- `launcher.py`, `Job Apply.command`, `Job Apply.cmd`, `README.md`, `windows/README.md`, and the test file above.

## Constraints
- What the AI may answer, the AI safety checks and the Auto Submit rules don't change. Only the manual's wording does.
- Installs that already work keep working, with no reinstall. Nothing in `private/` or `data/` is touched.
- `launcher.py` stays standard library only, and must still start on an old Python so it can show the message.
- The test file in problem 4 is locked. By accepting this intent the owner allows one change to it: a spare gateway
  port. Its checks stay as they are.
- Until problem 4 is fixed, don't run that test file while Job Apply is open.

## Out of scope
- Installing Python for the person.
- A setup form for the API key and home city (suggested next item), update instructions, and the macOS security
  warning for downloaded apps.
- A trial run on a blank Mac, a license, and whether the repo stays public.

## Open questions
None blocking. Assumed and accepted with the draft: Windows gets the same check, and Job Apply rebuilds a broken
`server/venv` by itself without asking (it holds only downloaded packages).
