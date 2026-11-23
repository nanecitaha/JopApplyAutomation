---
id: 20261122-fresh-install-no-admin
---

# Plan: A new install can't open its own dashboard

## Approach
On a start where the database has no admin, the launcher asks, in its own window, for the admin's name and email, and
adds that person as the admin before it starts the server and dashboard. The dashboard and server already give this
copy's access key to an admin who has none (`finder/src/ui.js` `uiCommand`, `server/server.py` `claim_admin_key`), so
the sign-in link and the extension's key then work with no change to them. A start with no window to ask in (a VPS
service, `--no-browser` scripts, the reproduction) gives the two with `--admin-name` and `--admin-email`, the same
names `server/multi_user_migrate.py` uses. A database that has any admin is never touched.

This settles the intent's open question: asked on the first start in the launcher window (or given as flags), not read
from `private/config.json` (the spec's areas don't include the config files, and a config value could be left as a
placeholder name that then shows across the app).

Technical detail:
- `server/store.py` (standard library only, so the launcher can import it) gets `first_admin(conn, name, email)`. One
  statement: `INSERT INTO users (id, name, email, role, status, password_hash, created_at, decided_at, folder)
  SELECT ?, ?, ?, 'admin', 'approved', '!', ?, ?, '.' WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin')`, then
  commit. The same row `multi_user_migrate.py` writes (password `'!'`, set later with `gateway set-password`). Returns the
  new id, or None when an admin already exists. The `WHERE NOT EXISTS` makes it one atomic check-and-insert, so two
  starts at once can't make two admins.
- `launcher.py` gets `needs_admin(db_path)` and `make_admin(db_path, name, email)`, called at the end of `prepare()`
  (after setup, before any service starts, while the app lock is held). `needs_admin` opens the database with
  `store.connect` (which makes a new one with the full schema) and is True when no `users` row has role `admin`. A
  one-person database (`store.LegacyDatabase`) is left alone: the app already refuses it and the migration tool makes
  its admin. If the flags are missing and stdin is a terminal, it asks with `input()`; with no terminal it says to pass
  the flags, and the start stops (returns 1). Empty name, or an email without `@`, is asked again (terminal) or refused
  (flags). An email already used by a pending person is refused with a plain message (the `UNIQUE` email).
- Database path: `<data-dir>/jobs.db`, the one the launcher already gives the dashboard. The server reads the config's
  `db_path`; on a normal install and in the reproduction they are the same file.

## Interface
- `server/store.py`: `first_admin(conn, name, email) -> str | None` (new admin id, or None if any admin exists).
- `launcher.py`: `needs_admin(db_path) -> bool`; `make_admin(db_path, name, email) -> str | None`.
- `launcher.py` command line: `--admin-name NAME` and `--admin-email EMAIL` (used only when the database has no admin;
  ignored otherwise). Without them, on a start with no admin, it asks `Your name:` and `Your email:` in its window.
- Reproduction for AC-1: the intent's script, with `--admin-name "Test Person" --admin-email test@example.com` added to
  the launcher command.

## Size budget
- Files to change: 2 (`launcher.py`, `server/store.py`), plus the tests. `finder/src/ui.js` and `db/users.sql`: no
  change expected.
- Lines added/removed: ~60 in code, ~150 in tests.
- New libraries: none.

## Steps (in order)
1. `server/store.py`: add `first_admin`.
2. `launcher.py`: add the two flags, `needs_admin`, `make_admin`, the ask-or-refuse step at the end of `prepare()`.
3. Run the intent's reproduction with the flags; then a second start on the same folder, and compare `users`.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `test_acceptance_20261122_fresh_install_no_admin.py`: starts `launcher.py` on an empty temp data folder with the flags, on spare ports, and checks the `/open` link answers 200, `/spend` with the key answers 200, and one approved admin with the given name and email |
| AC-2 | same file: a database with an approved admin, started with and without other flags, has the same `users` rows before and after; also `store.first_admin` on it returns None |

## Risks
- Riskiest step: the launcher writing to the database before the server and dashboard start. `store.connect` already
  makes the full schema the same way the server does, so the later starts see an ordinary database.
- What could break: a start with no terminal (Windows wrapper, scripts) on a database with no admin now stops with a
  message instead of starting a dashboard nobody can open. Existing installs all have an admin, so they are unaffected.
- Flagged (sign-in): only someone who can run the launcher on this machine can make the admin, once. The gateway's
  Request access, its sign-in and the one-time link are unchanged.

## Options considered and rejected
- A setup page on the dashboard after the signed link: more code in sign-in, and the server's key check would still fail
  until the page is used.
- Reading the name from `private/config.json`: outside the spec's areas, and a placeholder could become the admin's name.
- A unique index allowing one admin in `db/users.sql`: would make every start fail on any database that ever had two.

## Rollback
Revert the PR on GitHub. An admin it made stays in the database and works as a migrated one does.

## Divergences
- Code followed the steps. `finder/src/ui.js` and `db/users.sql` needed no change, as expected.
- Size: code is 68 lines added and 1 removed in 2 files, against a budget of ~60. The tests are 377 lines, against ~150.
  They start the real launcher end to end, type answers in a terminal window and open the dashboard in a browser, as
  the spec's Real-world check asks. The whole branch, with plan, verification and evidence: 7 files, +569 / -1
  (`git diff --shortstat origin/main...HEAD`).
- Added beyond the steps: the launcher's usage line names the two new options.

## Progress
- 2026-11-22 Plan committed
- 2026-11-22 Failing tests committed (59682f7): 6 tests in test_acceptance_20261122_fresh_install_no_admin.py, all failing before the fix
- 2026-11-22 Step 1 done: store.first_admin (adad467)
- 2026-11-22 Step 2 done: launcher asks for or takes the admin (1ad2c45); acceptance 6/6 and test_launcher 21/21 pass
- 2026-11-22 Step 3 done: reproduction with --admin-name/--admin-email prints 200, 200, 1 admin (evidence/reproduction-after.txt)
- 2026-11-22 Verify round 1: PASS (verification.md; evidence-check.sh: all evidence holds up)
- 2026-11-22 Simplifier: no changes. Re-run: test_launcher 21 OK, gateway 56 OK, acceptance 6 OK, syntax-check ok, evidence-check ok
- 2026-11-22 Closed out: divergences and size filled in, intent status done
- 2026-11-22 PR opened: https://github.com/nanecitaha/JopApplyAutomation/pull/5
