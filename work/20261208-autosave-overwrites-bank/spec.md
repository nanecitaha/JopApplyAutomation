---
id: 20261208-autosave-overwrites-bank
risk: medium
areas:
  - filler/content.js
---

# Spec: Auto-save on Submit overwrites a saved answer with the filler's own wrong pick

## Summary
The extension saves page values into the answer bank when you click Next or Submit. It must not save an option the
filler chose by itself over the answer you saved, because one wrong pick then breaks every later application.

## Requirements
1. When a choice field is filled from a bank entry and the chosen option is not the saved answer's own words, Submit/Next/Save do not replace that entry's answer with the page value.
2. That fill is reported as needing a look (like a fuzzy match), not as `filled`.
3. A value the person changes on the page is still saved, as today.

## Acceptance criteria
- AC-1: With the reproduction in intent.md (bank `state` = "CA", options include "Cà Mau"), clicking Submit sends no `saveItems` item that sets entry `state` to anything other than "CA".
- AC-2: In the same run, the fill result for State does not have status `filled`.
- AC-3: If the person then selects "California" by hand and clicks Submit, the item sent is `{ question: "State", answer: "California" }`.
- AC-4: `node filler/test-harness/match-tests.js` prints `All 79 checks passed.` (or more, all passing).

## Real-world check
- Real input: a Greenhouse form whose State list has no exact match for the saved answer.
- End-to-end check: the Playwright reproduction in intent.md, kept as `filler/test/` test.

## Policies applied
Answers by tier (CLAUDE.md): an answer the filler made up is never saved to the bank without the owner's approval.

## Flagged concerns
None.

## Risk
Medium: changes what the extension learns into the shared answer bank on every site.

## Out of scope
- The matching rule itself (20261208-ca-picks-ca-mau).
