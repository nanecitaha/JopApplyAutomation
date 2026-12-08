---
id: 20261208-ca-picks-ca-mau
risk: low
areas:
  - filler/lib/match.js
---

# Spec: Saved answer "CA" picks "Cà Mau" instead of California

## Summary
The extension's option matcher turns the saved answer "CA" into the Vietnamese province "Cà Mau". It should choose
California, or nothing.

## Requirements
1. A saved two-letter US state or territory code chooses the option with that state's full name when one is offered.
2. A short answer (one or two letters) never matches an option only because an accent-stripped first word equals it.

## Acceptance criteria
- AC-1: `bestOption(['Alabama','Alaska','Arizona','California','Cà Mau','Cao Bằng','Colorado'], 'CA', [])` returns the index of "California".
- AC-2: `bestOption(['Cà Mau','Cao Bằng'], 'CA', [])` returns -1 (no option chosen).
- AC-3: `bestOption(['New Jersey','New York','Nevada'], 'NY', [])` returns the index of "New York".
- AC-4: `node filler/test-harness/match-tests.js` still prints `All 79 checks passed.` (or more checks, all passing).

## Real-world check
- Real input: the State/Province list on a Greenhouse application (for example AtriCure's), which mixes US states and Vietnamese provinces.
- End-to-end check: fill that form with the extension and a bank answer of "CA"; the field shows California.

## Policies applied
None.

## Flagged concerns
None.

## Risk
Low: one matching function in the extension, covered by the match tests.

## Out of scope
- Workday's address step (it reads the bank answer, which the owner must correct).
