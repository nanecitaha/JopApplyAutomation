---
id: 20261209-short-answers-exact-only
risk: low
areas:
  - filler/lib/match.js
  - filler/test-harness/
---

# Spec: Short answers match only exactly or through a saved list of short forms

## Summary
A short saved answer like "No" or "CA" will pick an option only when the option says exactly the same, or when a
saved list of short forms says they mean the same (CA = California, N = No). It will never again pick a place like
"Séno" or "Cà Mau" because part of its name looks like the answer. When nothing matches, the AI field agent gets a
try (when the AI is on), and after that the field is left for the owner.

## Requirements
1. For an answer of one or two letters or digits, `bestOption` picks only:
   a. an option that equals the answer (case and surrounding spaces ignored); or
   b. an option that the short-form list maps the answer to.
   No other rule (starts-with, contains, word overlap, hints, accent-stripped pieces) can pick an option for such an
   answer.
2. The short-form list is one named table in `filler/lib/match.js` holding every US state and territory code (the
   current `US_STATES` entries) plus `y` = yes and `n` = no. Adding a pair to it is a one-line change.
3. The short-answer rule added in PR #69 that compares against `legacyNormalize(option)` (accent letters turned into
   spaces) is removed.
4. When `bestOption` returns -1, nothing new is added: the existing path already hands the field to the field agent
   when the AI is on, and otherwise leaves it for the owner.
5. Answers of three or more characters are matched as they are today.

## Design
In `bestOption`, before the scoring loop, when the normalized answer is one or two characters long: return the
index of the first option whose normalized text equals the answer, or failing that equals the short-form
list's value for the answer; otherwise return -1. Rename `US_STATES` to `SHORT_FORMS` and add `y: 'yes', n: 'no'`.
Delete the `p` variable and use `t` where `p` was used.

## Acceptance criteria
- AC-1: `bestOption(['Séno','Bamako','Kayes'], 'No', [])` returns -1.
- AC-2: `bestOption(['Hà Nội','Hồ Chí Minh'], 'N', [])` returns -1.
- AC-3: `bestOption(['Yes','No'], 'No', [])` returns 1, and `bestOption(['Yes','No'], 'N', [])` returns 1, and
  `bestOption(['Yes','No'], 'Y', [])` returns 0.
- AC-4: `bestOption(['Alabama','Alaska','Arizona','California','Cà Mau','Cao Bằng','Colorado'], 'CA', [])` returns 3.
- AC-5: `bestOption(['Cà Mau','Cao Bằng'], 'CA', [])` returns -1.
- AC-6: `bestOption(['New Jersey','New York','Nevada'], 'NY', [])` returns 1.
- AC-7: `bestOption(['CA','NY'], 'ca', [])` returns 0 (exact match ignores case).
- AC-8: `bestOption(['Bachelor of Science','Master of Science'], 'Bachelor', [])` returns 0 (longer answers unchanged).
- AC-9: `node filler/test-harness/match-tests.js` prints `All N checks passed.` with N ≥ 79.
- AC-10: `filler/lib/match.js` no longer calls `legacyNormalize` inside `bestOption`.

## Real-world check
- Real input: the State/Province list on a Greenhouse application that mixes US states and Vietnamese provinces
  (the AtriCure posting from 20261208-ca-picks-ca-mau), with bank answer "CA".
- End-to-end check: the extension fills that field with California. Because the matcher is shared with Workday, the
  builder also runs `cd smart-filler && npm run test:workday-live` (never with `--submit`), which must end `ℹ fail 0`.

## Policies applied
Answers by tier (CLAUDE.md): unchanged. A pick that isn't the owner's own words stays marked for the owner to check
and is never saved to the bank.

## Flagged concerns
None. The owner chose this approach in chat on 2026-12-09 ("we can save this known short form", "Let AI try first").

## Risk
Low: one function in the extension's matcher, covered by the match tests. Easy to undo.

## Out of scope
- Matching for answers of three or more characters.
- The server's protected-question check, County from the job's city, saving the site's error text.
