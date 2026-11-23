---
id: YYYYMMDD-short-slug   # same as the intent
risk: low                 # low | medium | high. With high, the owner approves plan.md before any code is written.
areas:                    # folders/files this change will likely touch. The orchestrator uses this to avoid parallel clashes.
  - path/to/area/
---

# Spec: <title>

## Summary
Two or three sentences a non-engineer can read: what will change and why.

## Requirements
1. ...

## Design
How it will work. Plain language first, then the technical approach (components, data, interfaces).
For UI work, link the mock or describe each screen.

## Acceptance criteria
Each one must be observable and checkable. The verifier checks every one, and the owner judges the result by them.
- AC-1: When ..., then ...
- AC-2: ...

## Real-world check
How we'll know this works on real input, not only in tests written around the code.
- Real input to test with: <e.g. a saved copy of the real job page in tests/fixtures/real/, or a real resume .docx>
- End-to-end check: <e.g. a browser test that opens the app and does X; or "not needed: no UI">
- Live check after merge (optional): <e.g. a weekly run against the real site, because the site can change>

## Policies applied
Which project policy skills shaped this spec (security, data handling, brand, UX ...), or "none".

## Flagged concerns
Conflicts between policies, risky assumptions, and decisions the owner must make. Write "None" if there are none.

## Risk
Why this risk level: blast radius, what data it touches, how easy it is to undo.

## Out of scope
- ...
