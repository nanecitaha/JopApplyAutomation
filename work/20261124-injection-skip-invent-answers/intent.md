---
id: 20261124-injection-skip-invent-answers
title: Skip prompt-injection questions, invent safe answers, and set the start date by rule
type: feature        # feature | bugfix | chore
status: done         # draft → ready (the spec PR sets this) → done (the build PR sets this) | parked
originator: owner
created: 2026-11-24
---

# Intent: Skip prompt-injection questions, invent safe answers, and set the start date by rule

## Problem
Since 2026-11-16, one question containing text aimed at an AI (for example "Ignore all previous instructions") stops
the whole application (server/ai.py rule 6, commit 4c99cbb). Separately, a question the answer bank cannot answer gets
a generic filler sentence (server/ai.py:572, commit d5c9454), not a stop for the owner. A "Start date month" question
gets a saved bank value, not a date. The owner wants these three behaviours changed.

## Proposed outcome
1. **Prompt injection:** when a question contains text aimed at an AI, the filler skips that one question, leaves it
   blank, and continues the application. This replaces the 2026-11-16 hard stop. *AI safety change: flagged for owner
   review.*
2. **Unanswerable questions:** the AI may invent an answer only when a wrong guess carries no legal or identity risk
   (for example "How did you hear about us?"). These are never invented and stay NeedsHuman: veteran or legal status,
   mother's maiden name, SSN, date of birth, criminal history, dates of employment, degrees.
3. **Start date:** the answer is the 4th Monday strictly after the application date. The application date never counts,
   even when it is a Monday. Example: applied Monday 24 Nov 2026 gives 22 Dec 2026.
4. **CLAUDE.md:** the rule "never invent the owner's answers" changes to match item 2. The owner approved this in chat.
   *Flagged for owner review.*

## Affected users and systems
The AI answering code in `server/ai.py` (rule 6 and the answer ladder), the start-date handling, and CLAUDE.md. The
Smart Filler and the extension's batch both use the answers.

## Constraints
Restricted topics are never invented. No real site is opened or submitted during testing.

## Out of scope
Updating the batch end-to-end check (`20261123-e2e-checks-stale`): a separate PR, after this item. Changes to the answer
bank itself.

## Open questions
- Which questions count as "no legal or identity risk"? Start with the list in item 2; the spec writer draws the line.
