---
id: 20261123-yes-option-adds-claim
risk: medium
areas:
  - filler/lib/match.js
  - filler/test-harness/match-tests.js
  - smart-filler/test/
---

# Spec: The extension picks a "Yes, …" option that says something you never saved

## Summary
On Greenhouse, Lever and Ashby forms, a saved "Yes" makes the extension choose the first option that starts with
"Yes", even "Yes, but I will require sponsorship". It will choose only an option that says just "Yes", and leave the
rest to the AI or to the person.

## Requirements
1. A saved "Yes" (or "No") picks an option only when that option is the bare answer or a known equal form of it
   ("Yes", "Y", "Yes.", "No", "N").
2. When two or more options start with the saved "Yes" (or "No") and none of them is the bare answer, none of them is
   chosen ("Yes, but I will require sponsorship" / "Yes, and I will not…", "Yes, former employee" / "Yes, former
   contractor", "Yes, EU Blue Card" / "Yes, F-1 Visa OPT").
3. When exactly one option starts with the answer and the others don't (for example "Yes, I agree" / "No"), the
   result is the same as today, so ordinary consent and Yes/No questions keep filling.
4. Everything else `bestOption` does today is unchanged.

## Design
In `bestOption`, the 0.95 "starts with yes/no" score applies only when it can't be confused: when exactly one
option is on the answer's side (one "Yes…" option against "No…" options, or the reverse). When two or more options are
on the answer's side and none is the answer itself, none gets that score, and the starts-with (0.9) and contains (0.8)
rules don't pick one of them either. Then `bestOption` returns -1, and the content script treats the field as
unanswered: it goes to the AI (when on) or to the person, as for any other field. Add checks to
`filler/test-harness/match-tests.js` for the shapes in the intent.

## Acceptance criteria
- AC-1: The failing test in `intent.md` passes: with work authorization "Yes" and sponsorship "No", neither the
  dropdown nor the radio group chooses "Yes, but I will require sponsorship now or in the future", and with Datadog's
  real options and sponsorship "Yes", "Yes, no restriction." is not chosen.
- AC-2: The quick check in `intent.md` prints `undefined` (no option chosen) instead of the sponsorship option.
- AC-3: For a saved "Yes", `bestOption` still picks: "Yes" from ["Yes", "No"]; "Yes, I agree" from ["Yes, I agree",
  "No"]; "Y" from ["Y", "N"].
- AC-4: For a saved "Yes", `bestOption` returns -1 for each two-or-more-"Yes" list in the intent (Datadog, GitLab,
  Coinbase, Airbnb, Dropbox, Brex), and for a saved "No" it still picks the single "No, …" option in each of them.
- AC-5: `node filler/test-harness/match-tests.js` prints `All <n> checks passed.` (n now includes the new checks), and
  `cd smart-filler && npm test` has `ℹ fail 0`.

## Real-world check
- Real input to test with: the option lists in the intent, copied from the public Greenhouse forms of Datadog,
  GitLab, Coinbase, Airbnb, Dropbox and Brex on 2026-11-23.
- End-to-end check: the content-script test in the intent (headless Chrome, local page, nothing sent).
- Live check after merge (optional): fill (never submit) one Datadog posting in Manual mode and see the
  work-authorization question left for you or the AI.

## Policies applied
README: Rules for Auto Submit ("It goes to NeedsHuman instead of guessing") and the Workday engine's *Choices* rule.

## Flagged concerns
- More fields will go to the AI or to the person on forms with several "Yes, …" options. That is intended: today they
  are answered wrongly. The owner may see a few more AI calls or Needs you.
- `bestOption` also decides "same question" for loose matches (`smart-filler/src/answers.js:57`,
  `filler/content.js:1153`). A loose match whose saved "Yes" now fits no option could be dropped there. The builder
  must check that the existing choice tests still pass and note any change under *Divergences*.

## Risk
Medium: one shared function used for every choice the extension makes, on legal questions. Easy to undo.

## Out of scope
- The Workday engine's choice rules, and reading each option's claims in the extension.
