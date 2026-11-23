---
id: 20261122-stale-tests-on-main
risk: low
areas:
  - server/test_server.py
  - server/test_multi_user_migrate.py
  - server/multi_user_migrate.py
  - smart-filler/test/engine.test.js
  - README.md
  - finder/src/ui.html
---

# Spec: Five tests on main expect rules that were deliberately changed

## Summary
Five tests fail on `main` because they check rules that were later changed on purpose. They will check today's rules
instead, and the README and dashboard help text will describe those rules, so `main` is green again.

## Requirements
1. Tests 1–3 check the `PERSONAL_FACTS` rule: these topics get `needs_standard` and are never sent to the AI, even
   when Standard answers mention them. Pay questions still use Standard answers or the bank.
2. Test 4: a migrated database has every table a new one has (see the intent's open question for how).
3. Test 5 expects the LinkedIn address in its normalized form (`https://www.linkedin.com/in/...`).
4. README *AI safety* and the dashboard's Standard answers help list the topics only a saved bank answer fills.

## Design
No change to how the app answers questions. Only tests, help text, and possibly `multi_user_migrate.py` (test 4)
change. `server/multi_user_migrate.py` needs the owner's click (`PROTECTED_ASK` in `.claude/hooks/kit.conf`).

## Acceptance criteria
- AC-1: `for f in server/test_*.py; do .claude/scripts/run-one-test.sh "$f"; done` reports OK for every file.
- AC-2: `.claude/scripts/run-one-test.sh "smart-filler/test/engine.test.js::a guest Workday application is filled page by page and stops at Review without submitting"` passes.
- AC-3: `test_server.Answers` still has a test showing that a non-compete question with Standard answers set is not
  sent to the AI (`client.messages.create` is not called with it).
- AC-4: README *AI safety* and the dashboard's Standard answers help no longer say the AI applies Standard answers to
  work authorization, sponsorship or non-compete questions, and they say a saved bank answer is needed for those.

## Real-world check
- Real input to test with: not needed. No behaviour changes.
- End-to-end check: open the dashboard and read the Standard answers help.

## Policies applied
The owner's rule on AI safety checks (CLAUDE.md): no change to them without asking.

## Flagged concerns
- **AI safety rules.** This item doesn't change the rules, but it makes the tests agree with the newer ones. The owner
  must confirm that the `PERSONAL_FACTS` rule (baeeaae) and the LinkedIn normalization (dd8e8e1) are what they want.
  If not, this becomes a fix to those rules instead.

## Risk
Low: tests and help text, plus at most one line in the migration.

## Out of scope
- Changing `server/ai.py` or `smart-filler/src/recovery.js`.
