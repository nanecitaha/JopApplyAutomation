---
id: 20261123-accented-options
---

# Plan: Accented letters are dropped when answers are matched

## Approach
The matcher will treat "á" as "a", "ç" as "c", "ğ" as "g" and so on, on both sides, so "Málaga" equals "Malaga".
Letters from other scripts (Greek, Cyrillic, Chinese) are kept instead of becoming spaces.
Answers saved before the change still match: the question is also compared, the old way, with saved wordings.

Technical: `normalize` in `filler/lib/match.js` first does `.normalize('NFKD').replace(/\p{M}/gu, '')` and maps
ı→i, ø→o, ß→ss, æ→ae, œ→oe, ł→l, đ→d (after lowercasing). The "not a letter" class becomes
`/[^\p{L}\p{N}#+.\s'/-]/gu`. A private `legacyNormalize` keeps the old behaviour (no folding, a–z class).
In `matchQuestion`, the exact-alias step and every `notAliases` check also accept the question's legacy form, so an
alias saved as "universidad de m laga" still matches "Universidad de Málaga" exactly, and a "not this one" mark saved
the old way still applies.

## Interface
- `JAFMatch.normalize(s) -> string` (same name; now folds accents and keeps Unicode letters)
- `JAFMatch.matchQuestion(question, entries, threshold, ctx)` (same signature; also matches aliases saved by the old normalize)
- `JAFMatch.bestOption(options, answer, hints)` (unchanged signature)

## Size budget
- Files to change: 1 code file (`filler/lib/match.js`), plus tests and this work item
- Lines added/removed: ~25 in code
- New libraries: none

## Steps (in order)
1. `filler/lib/match.js`: add accent folding and the Unicode letter class to `normalize`; add `legacyNormalize`.
2. `filler/lib/match.js`: in `matchQuestion`, check exact aliases and `notAliases` against both forms of the question.
3. Run match checks, smart-filler suite, syntax check, and the live Workday command (the Workday engine uses `normalize`).

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `smart-filler/test/acceptance-20261123-accented-options.test.js` (content-script School cases, headless Chrome) |
| AC-2 | same file: the quick-check `bestOption` cases |
| AC-3 | same file: `normalize` on "Boğaziçi Üniversitesi" and "Sí" |
| AC-4 | same file: bank entry with old alias "universidad de m laga" matches "Universidad de Málaga" |
| AC-5 | `node filler/test-harness/match-tests.js`, `cd smart-filler && npm test` |

## Risks
- Riskiest step: changing the character class. Every match goes through `normalize`.
- What could break: a saved alias that had accented letters no longer equals the new normalized question exactly; the
  legacy check covers that. Fuzzy (word overlap) matches against old aliases with split words ("m laga") score a bit
  lower than before; exact matches are what the bank relies on.
- Characters like "×", "©" or emoji stay non-letters, so they still become spaces.

## Options considered and rejected
- Re-normalizing stored aliases when the bank loads: impossible, "m laga" cannot be turned back into "málaga".
- Rewriting the saved bank: changes the owner's data; rejected.

## Rollback
Revert the PR on GitHub. No data is changed.

## Divergences
- The spec's design suggested comparing aliases "as stored and normalized again". That cannot recover old aliases ("m laga" can't become "malaga"), so the question is also normalized the old way (`legacyNormalize`) and compared with stored aliases and "not this one" marks. The spec allows the builder to pick.
- Size: budget ~25 code lines; actual 20 added, 7 removed in `filler/lib/match.js`. Whole branch: 4 files, 208 insertions, 7 deletions (mostly the acceptance test and this work item).
- Not changed: `server/ai.py` `normalize_question` is a Python copy of the old normalize, used when AI answers are saved to the bank. It still saves aliases in the old form; those keep matching through the legacy check. Making it fold accents too touches AI code, so it is left as a follow-up.
- The live Workday run could not reach Review (postings already applied to earlier today by another session; Highmark profile in use). See Progress.

## Review fixes, round 1 (PR #44 ai-review)
1. `filler/lib/match.js` `normalize`: fold with NFD, not NFKD, so ™ and № stay symbols (they become spaces, as on main) and no capital letters appear after lowercasing.
2. `filler/lib/match.js` `matchQuestion`: the close-wording (fuzzy) loop scores each alias against the question's new form and its old form (`legacyNormalize`) and keeps the higher score; `conflicts` and `samePerson` use the form that scored.
3. New exported helper `JAFMatch.sameWording(alias, question) -> boolean`: true when a stored alias equals the question's new or old form. Used where the bank is looked up or edited by wording:
   - `filler/background.js` `saveItems` (find entry by wording; clear its "not this one" marks), `addAlias` (clear marks in both forms), `addNotAlias` (remove aliases in both forms).
   - `finder/src/ui.js` `saveToBank` and the reject path of `reviewAnswer` (find the entry, including an auto entry the server saved in the old form).
- Not changed: `server/ai.py normalize_question` (AI-side code; owner's call). Its docstring's "word for word" claim stays untrue for accented text; listed as a follow-up.
- Size: ~25 more code lines.

## Progress
- 2026-11-27 Plan committed
- 2026-11-27 Failing tests locked (585a1a1)
- 2026-11-27 Fix in filler/lib/match.js: accents folded, old aliases still match; 6/6 acceptance tests pass
- 2026-11-27 Suites: smart-filler 196/196, finder 155/155, server test_server 155 OK, match checks 105; live Workday run started
- 2026-11-27 Live Workday run (17-27-16 run record): could not reach Review for reasons outside this change. Alkami and Green Dot were already applied to earlier today, by the 17-04 run of another session (the page shows "You applied for this job on November 27, 2026"), so the filler stopped on page 2 with no Next button. Highmark could not open because its browser profile was still in use by another session's open window. The owner's saved School answer has no accents, so this change does not alter what those postings fill.
- 2026-11-27 Verify round 1: PASS (live Workday run not reached Review, see line above)
- 2026-11-27 Simplifier: nothing to change. Divergences and size filled in; intent status done
