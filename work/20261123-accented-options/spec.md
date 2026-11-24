---
id: 20261123-accented-options
risk: medium
areas:
  - filler/lib/match.js
  - filler/test-harness/match-tests.js
  - smart-filler/test/
---

# Spec: Accented letters are dropped when answers are matched

## Summary
The matcher turns accented letters into spaces, so "Universidad de Málaga" can be filled as "Universidad de Madrid".
It will treat accented letters as their plain letters, so an accent never changes which option is chosen.

## Requirements
1. Before the existing cleanup, `normalize` removes accents (Unicode NFKD, then drop combining marks) and maps the
   letters NFKD leaves alone (ı → i, ø → o, ß → ss, æ → ae, œ → oe, ł → l, đ → d).
2. Letters from other scripts are kept as letters, not turned into spaces.
3. Bank entries saved before the change still match the same questions.
4. Nothing else about matching changes.

## Design
Add the accent folding at the start of `normalize` (`filler/lib/match.js`). Widen the "not a letter" class to keep
Unicode letters and digits (`\p{L}\p{N}` with the `u` flag). For requirement 3, compare a question against both an
alias as stored and that alias normalized again, or normalize stored aliases once when the bank loads. The builder
picks one and records why under *Divergences* if it differs from this.

## Acceptance criteria
- AC-1: The failing test in `intent.md` passes: both School cases select Universidad de Malaga / Málaga.
- AC-2: The quick check in `intent.md` prints Malaga for the first two lines, "Montréal" for "Montreal" and
  "São Paulo" for "Sao Paulo".
- AC-3: `M.normalize('Boğaziçi Üniversitesi') === 'bogazici universitesi'` and `M.normalize('Sí') === 'si'`.
- AC-4: A bank entry whose alias was saved by the old `normalize` (for example "universidad de m laga") still matches
  the question it was saved for.
- AC-5: `node filler/test-harness/match-tests.js` prints `All <n> checks passed.`, and `cd smart-filler && npm test` has
  `ℹ fail 0`.

## Real-world check
- Real input to test with: the School and city examples in the intent.
- End-to-end check: the content-script test in the intent (headless Chrome, local page, nothing sent).

## Policies applied
None.

## Flagged concerns
- `normalize` is used for every bank match, in the extension and the Workday engine. A broad change; the full Smart
  Filler suite and the match checks must pass.

## Risk
Medium: one shared function, every match goes through it. No data is changed; easy to undo.

## Out of scope
- Other languages' synonyms ("Universität" vs "University").
