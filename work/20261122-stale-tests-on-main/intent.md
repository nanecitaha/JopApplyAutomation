---
id: 20261122-stale-tests-on-main
title: Two tests on main expect behaviour that was deliberately changed
type: chore
status: ready
originator: bug-hunt
created: 2026-11-22
---

# Intent: Two tests on main expect behaviour that was deliberately changed

> **A chore, not a bug fix.** The code works as intended; the tests are what's out of date. So the work is to update
> exactly the tests named in the spec to the intended behaviour. The bug-fix lock would block editing tests, which is
> why this is a chore.

> **Narrowed on 2026-11-22.** The hunt first found five such tests. The owner moved three of them, and the help-text
> change, to `20261122-workday-fewer-stops` (PR #4), which changes the same AI rule. Those three are the
> `server/test_server.py` `Answers` tests about legal, standard and bank answers. This item keeps the other two.

## Problem
`main` is red. CLAUDE.md lists the failures as known but not why. The hunt found the reason: each test checks
behaviour that a later commit changed on purpose, and the test was not updated. So these are out-of-date tests, not
broken features. But while they fail, every builder's "all tests must pass" step and the evidence check fail too.

| # | Test | What it expects | What `main` does now, and since when |
|---|---|---|---|
| 1 | `server/test_multi_user_migrate.py::Migration.test_a_migrated_database_has_the_same_shape_as_a_new_one` | the migration alone makes every table | `field_recipes` (added 2026-11-16, commit 89229e6) is missing until the app first opens the database |
| 2 | `smart-filler/test/engine.test.js::a guest Workday application is filled page by page and stops at Review without submitting` | the saved LinkedIn address typed exactly | typed as `https://www.linkedin.com/...` (commit dd8e8e1, 2026-11-18: "LinkedIn URL normalized") |

Test 1 has no effect in use: the app runs `db/schema.sql` every time it opens the database, which adds the missing
table. The hunt checked this by opening the migrated database with `store.connect`.

**Steps to reproduce**
```bash
.claude/scripts/run-one-test.sh server/test_multi_user_migrate.py
.claude/scripts/run-one-test.sh "smart-filler/test/engine.test.js::a guest Workday application is filled page by page and stops at Review without submitting"
```

**Output on `main` (5d38830)**, trimmed to the failures:
```
FAIL: test_a_migrated_database_has_the_same_shape_as_a_new_one (server.test_multi_user_migrate.Migration...)
AssertionError: {'acc[4231 chars], 'filler_fields': [...] != {'acc[4231 chars], 'field_recipes': [...]
Ran 7 tests in 0.154s
FAILED (failures=1)

    + actual - expected
    + 'https://www.linkedin.com/in/testy'
    - 'https://linkedin.com/in/testy'
  (smart-filler/test/engine.test.js:86)
# pass 0
# fail 1
```

**What should happen:** both tests pass, each still checking the behaviour it was written for.

## Proposed outcome
The migration test and the Workday engine test check today's behaviour and pass.

## Affected users and systems
Everyone building on `main`: red tests block the evidence check. Files: `server/test_multi_user_migrate.py` or
`server/multi_user_migrate.py`, and `smart-filler/test/engine.test.js`.

## Constraints
- Never loosen a test to get green: each updated test still checks the behaviour, in its current form.

## Out of scope
- The three `test_server.Answers` tests and the AI help text. They now belong to `20261122-workday-fewer-stops`.
- Changing the LinkedIn normalization itself.

## Open questions
- Test 1: make the migration also create tables added since (run `db/schema.sql` in `multi_user_migrate.py`), or
  change the test to compare after the app's first open. The first keeps the test's promise as written.
