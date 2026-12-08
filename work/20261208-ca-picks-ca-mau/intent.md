---
id: 20261208-ca-picks-ca-mau
title: Saved answer "CA" picks "Cà Mau" instead of California
type: bugfix
status: ready
originator: bug-hunt
created: 2026-12-08
---

# Intent: Saved answer "CA" picks "Cà Mau" instead of California

## Problem
The owner's saved State answer was "CA". On a Greenhouse form (AtriCure, application 769, 2026-12-06) the extension
chose **Cà Mau** (a Vietnamese province) in the State/Province list. That wrong value was then saved into the answer
bank (see 20261208-autosave-overwrites-bank), and every Workday run since has stopped with:
*"State: no choice says your saved answer "Cà Mau"; no offered choice means your saved answer"*.

Why: the option matcher (`bestOption` in `filler/lib/match.js`) removes accents, so "Cà Mau" becomes "ca mau", and
then the rule "an option that starts with the answer as a whole word" scores it 0.9. "California" does not start with
the word "ca", so it loses. A two-letter state code is never read as the state it stands for.

Steps to reproduce (run from the repo root):
```js
// repro-ca.js — node repro-ca.js "$PWD/filler/lib/match.js"
require(process.argv[2]);
const M = globalThis.JAFMatch;
const opts = ['Alabama', 'Alaska', 'Arizona', 'California', 'Cà Mau', 'Cao Bằng', 'Colorado'];
console.log('saved answer "CA" -> chosen option:', JSON.stringify(opts[M.bestOption(opts, 'CA', [])]));
```
Output:
```
saved answer "CA" -> chosen option: "Cà Mau"
```
What should happen: "California" (the state "CA" stands for), or no choice at all. Never an option in another country.

## Proposed outcome
A saved US state code (CA, NY, TX …) picks that state's full name when the list has it, and a short answer is never
matched to an unrelated option just because the option's first word has the same letters once accents are removed.

## Affected users and systems
Extension filler (Greenhouse, Lever, Ashby and other non-Workday forms). Workday's own matcher may share the rule:
the builder should check `smart-filler/src` for the same behaviour.

## Constraints
Fix the generic matcher, not a Greenhouse-only rule. Keep `node filler/test-harness/match-tests.js` green.

## Out of scope
Repairing the owner's answer bank entry (the owner sets "State" back to California on the dashboard).

## Open questions
None.
