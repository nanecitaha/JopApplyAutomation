---
id: 20261122-stale-tests-on-main
title: Five tests on main expect rules that were deliberately changed, and the help text still describes the old ones
type: chore
status: ready
originator: bug-hunt
created: 2026-11-22
---

# Intent: Five tests on main expect rules that were deliberately changed

> **A chore, not a bug fix.** The code works as intended; the tests and help text are what's out of date. So the work is to update exactly the tests named in the spec to the intended rules. The bug-fix lock would block editing tests, which is why this is a chore.

## Problem
`main` is red: five tests fail. CLAUDE.md lists them as known failures but not why. The hunt found the reason. Each
one checks a rule that a later commit changed on purpose, and the test was not updated. So these are out-of-date
tests, not broken features. But while they fail, every builder's "all tests must pass" step and the evidence check
fail too. Two places that tell the owner how the app behaves also still describe the old rule.

| # | Test | What it expects | What `main` does now, and since when |
|---|---|---|---|
| 1 | `server/test_server.py::Answers.test_standard_answers_cover_legal_and_are_sent` | A non-compete question goes to the AI when Standard answers cover it | Never goes to the AI; only a saved bank answer fills it (`server/ai.py` `PERSONAL_FACTS`, commit baeeaae, Nov 22) |
| 2 | `server/test_server.py::Answers.test_protected_questions_stay_unknown_and_get_no_second_try` | status `unknown` for a non-compete question | status `needs_standard` (same commit) |
| 3 | `server/test_server.py::Answers.test_a_bank_answer_covers_work_and_pay_but_never_legal` | a visa/sponsorship question goes to the AI | never goes to the AI (same commit) |
| 4 | `server/test_multi_user_migrate.py::Migration.test_a_migrated_database_has_the_same_shape_as_a_new_one` | the migration alone makes every table | `field_recipes` (added Nov 16, commit 89229e6) is missing until the app first opens the database |
| 5 | `smart-filler/test/engine.test.js::a guest Workday application is filled page by page and stops at Review without submitting` | the saved LinkedIn address typed exactly | typed as `https://www.linkedin.com/...` (commit dd8e8e1, Nov 18: "LinkedIn URL normalized") |

Test 4 has no effect in use: the app runs `db/schema.sql` every time it opens the database, which adds the missing
table. The hunt checked this by opening the migrated database with `store.connect`.

**Help text that still describes the old rule** (found because of tests 1–3):
- README, *AI safety*: "Legal, pay and work-status questions go to the AI only when you've written your position down,
  and it may only apply that." Since baeeaae, work authorization, sponsorship, non-compete, notice period and the other
  `PERSONAL_FACTS` topics never go to the AI, written down or not.
- Dashboard, Standard answers (`finder/src/ui.html:139`): "the AI applies these to similar questions". Its example text
  suggests writing "Work authorization: ..." and "Non-compete: ...", which the AI no longer applies. Someone who
  follows it will find those questions still stop their applications.

**Steps to reproduce**
```bash
for f in server/test_server.py server/test_multi_user_migrate.py; do .claude/scripts/run-one-test.sh "$f"; done
.claude/scripts/run-one-test.sh "smart-filler/test/engine.test.js::a guest Workday application is filled page by page and stops at Review without submitting"
```

**Output on `main` (5d38830)**, trimmed to the failures:
```
FAIL: test_a_bank_answer_covers_work_and_pay_but_never_legal (test_server.Answers...)
    self.assertEqual(r['1']['answer'], 'No')
AssertionError: '' != 'No'
FAIL: test_protected_questions_stay_unknown_and_get_no_second_try (test_server.Answers...)
    self.assertEqual(r['1']['status'], 'unknown')
AssertionError: 'needs_standard' != 'unknown'
FAIL: test_standard_answers_cover_legal_and_are_sent (test_server.Answers...)
    self.assertEqual(r['1']['answer'], 'No')
AssertionError: '' != 'No'
Ran 146 tests in 16.497s
FAILED (failures=3)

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

**What should happen:** every test on `main` passes, and the README and dashboard describe the rules the app follows.

## Proposed outcome
The five tests check today's rules and pass. The README's AI safety section and the dashboard's Standard answers help
say which topics only a saved bank answer fills.

## Affected users and systems
Everyone building on `main` (red tests block the evidence check). The owner and anyone setting up Standard answers.
Files: `server/test_server.py`, `server/test_multi_user_migrate.py` or `server/multi_user_migrate.py`,
`smart-filler/test/engine.test.js`, `README.md`, `finder/src/ui.html`.

## Constraints
- The owner must confirm the newer rules are the intended ones before any test is changed. This touches the AI safety
  rules, so nothing changes in `server/ai.py` without the owner's say.
- Never loosen a test to get green: each updated test still checks the rule, in its current form.

## Out of scope
- Changing the `PERSONAL_FACTS` rule or the LinkedIn normalization themselves.

## Open questions
- Test 4: make the migration also create tables added since (run `db/schema.sql` in `multi_user_migrate.py`), or
  change the test to compare after the app's first open. The first keeps the test's promise as written.
