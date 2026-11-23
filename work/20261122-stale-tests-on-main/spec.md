---
id: 20261122-stale-tests-on-main
risk: low
areas:
  - server/test_multi_user_migrate.py
  - server/multi_user_migrate.py
  - smart-filler/test/engine.test.js
---

# Spec: Two tests on main expect behaviour that was deliberately changed

## Summary
Two tests fail on `main` because they check behaviour that was later changed on purpose. They will check today's
behaviour instead, so these two stop failing. (Three more such tests, about the AI rules, are handled by
`20261122-workday-fewer-stops`.)

## Requirements
1. A migrated database has every table a new one has (see the intent's open question for how).
2. The Workday engine test expects the LinkedIn address in its normalized form (`https://www.linkedin.com/in/...`).

## Design
No change to how the app behaves. At most one line in `server/multi_user_migrate.py` (run `db/schema.sql` after
`users.sql`), which needs the owner's click (`PROTECTED_ASK` in `.claude/hooks/kit.conf`). Otherwise only the two tests
change.

## Acceptance criteria
- AC-1: `.claude/scripts/run-one-test.sh server/test_multi_user_migrate.py` reports `OK`.
- AC-2: `.claude/scripts/run-one-test.sh "smart-filler/test/engine.test.js::a guest Workday application is filled page by page and stops at Review without submitting"` passes.
- AC-3: The migration test still compares every table, column, index and key of a migrated database with a new one.
  Nothing is left out to make it pass.

## Real-world check
- Real input to test with: not needed. No behaviour changes.
- End-to-end check: not needed.

## Policies applied
None.

## Flagged concerns
- The LinkedIn normalization (commit dd8e8e1) is taken as intended. If the owner wants addresses typed exactly as
  saved, this becomes a fix to `smart-filler/src/recovery.js` instead.

## Risk
Low: tests, plus at most one line in the migration.

## Out of scope
- The three `test_server.Answers` tests and the AI help text (`20261122-workday-fewer-stops`).
- Changing `smart-filler/src/recovery.js`.
