---
id: 20261122-fresh-install-no-admin
risk: medium
areas:
  - launcher.py
  - finder/src/ui.js
  - server/store.py
  - db/users.sql
---

# Spec: A new install can't open its own dashboard

## Summary
A brand-new install has no admin user, so its dashboard and server refuse their own owner. The first start will make
the admin, so a new install works the way the README says.

## Requirements
1. When the database has no approved admin, the first start makes one, with the name and email the owner gives.
2. A database that already has an approved admin is never given another.

## Design
For the spec writer to settle: where the name and email are asked for (see the intent's open question). The admin row
should match what `server/multi_user_migrate.py` writes today (role `admin`, status `approved`, folder `.`), so the
rest of the app treats both the same.

## Acceptance criteria
- AC-1: The reproduction in `intent.md`, run on a new empty data folder (after giving the admin's name and email the
  agreed way), prints `Sign-in link answer: 200`, `Server with the access key (the extension's key): 200` and
  `Admins in the new database: 1`.
- AC-2: Starting Job Apply on a database that already has an approved admin leaves the `users` table unchanged (same
  rows, same admin).

## Real-world check
- Real input to test with: an empty data folder, as on a new computer.
- End-to-end check: the reproduction script, then opening the printed link in a browser shows the dashboard.

## Policies applied
None.

## Flagged concerns
- This touches sign-in. The fix must not let anyone else become admin, for example through the gateway or a second
  start.

## Risk
Medium: it changes who gets in on a new install. Existing installs are not changed (AC-2).

## Out of scope
- The gateway's Request access and approval flow.
