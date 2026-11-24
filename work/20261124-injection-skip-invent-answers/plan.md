---
id: 20261124-injection-skip-invent-answers   # same as the intent
---

# Plan: Skip prompt-injection questions, invent safe answers, and set the start date by rule

## Approach
Risk is high, so this plan waits for the owner's approval before any test or code is written.
1. A question with AI-aimed text is skipped (blank, logged, application continues) instead of stopping.
2. A question with no bank answer is answered by the AI only if it is not on the restricted list. Restricted ones stay NeedsHuman.
3. The start date becomes the 4th Monday strictly after the application date. Today the code gives the 3rd (`start_monday`, server/ai.py:578, `today + (21 - weekday)`).
4. CLAUDE.md "never invent" line is rewritten.

## Correction to the intent and spec (merged in PR #28)
The worked example is wrong. 24 Nov 2026 is a Tuesday, not a Monday, and 22 Dec is not the 4th Monday after it.
Correct values, checked against the calendar:
- Mon 23 Nov 2026 → **21 Dec 2026**
- Tue 24 Nov 2026 → 21 Dec 2026
- Wed 25 Nov 2026 → 21 Dec 2026
- Mon 30 Nov 2026 → 28 Dec 2026 (the application date itself never counts)

AC-5 in spec.md uses the wrong example. It needs a spec amendment PR (owner approves) before tests are written.

## Interface
- `start_monday(today) -> date` becomes `fourth_monday_after(today) -> date`. Same call sites: server/ai.py default answer (around line 608) and the AI prompt line ~364.
- `default_answer` and the rule-6 branch in `answer_questions` (around line 750) change behaviour; no new public names.
- `RESTRICTED_TOPICS` (new, server/ai.py): the list in spec requirement 3.

## Size budget
- Files: ~11 (see spec `areas`). Realistic change: server/ai.py plus 6 filler/Smart Filler files for the skip rule, CLAUDE.md, tests.
- Lines: ~150 added, ~60 removed.
- New libraries: none.

## Steps (in order, after approval)
1. Spec amendment for the wrong AC-5 example (docs PR, owner merges).
2. Tests first (test-writer): AC-1 to AC-8.
3. server/ai.py: skip instead of stop (rule 6 and ai_check branches); restricted list; invent rule; 4th Monday.
4. filler/lib/match.js, filler/content.js, smart-filler/src/engine.js, smart-filler/src/recovery.js, filler/workday/engine/*: the same skip rule, kept identical by test (AC-6).
5. CLAUDE.md line (AC-7).
6. Run tests for every part changed, plus syntax-check; verifier; open PR.

## Tests that prove it
| Criterion | Test |
|---|---|
| AC-1, AC-2 | server test + extension and Smart Filler test with the BANANA trap question |
| AC-3, AC-4 | server test: bank-miss on "How did you hear?" fills; bank-miss on veteran/mother's maiden name becomes NeedsHuman |
| AC-5 | server test: Mon 23 Nov → 21 Dec; Wed 25 Nov → 21 Dec (after the amendment) |
| AC-6 | test comparing the three word lists |
| AC-7 | test reading CLAUDE.md |
| AC-8 | test: invented answer is never written to answer_bank without approval |

## Risks
- Riskiest step: step 3. It changes what is submitted. A wrong restricted list lets a legal question get an invented answer.
- What could break: applications that used to stop now continue with a blank field.

## Options considered and rejected
- Keep the stop and only add the invent rule: rejected, the owner asked for skip.
- Let the AI decide the start date: rejected, the rule is now in code.

## Rollback
Revert the PR on GitHub. Submissions made while it was live cannot be recalled.

## Divergences
None yet.

## Progress
- 2026-11-24 Plan written. Stopped for owner approval (risk high). Found wrong worked example in intent/spec (see Correction above).
