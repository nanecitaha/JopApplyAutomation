---
id: 20261123-yes-option-review-fixes
risk: medium
areas:
  - filler/content.js
  - filler/lib/match.js
  - filler/test-harness/match-tests.js
  - smart-filler/test/
---

# Spec: Fix the three problems the review of PR #19 found

## Summary
Three fixes after PR #19. When the extension's AI field agent picks an option for a saved plain "Yes" or "No", the row
is marked "to verify" instead of "filled". "N/A" stops counting as a "No" option, so a saved "No" picks the "No, …"
option again. The Workday filler's new behaviour for lists with several "Yes, …" options is kept and pinned by a test.

## Requirements
1. In the extension's `fill`, when a dropdown, radio, button or checkbox field was filled by the field agent and the
   saved answer is a bare yes/no form ("Yes", "Y", "True", "No", "N", "False", any case), its status is `fuzzy`
   ("to verify"), never `filled`. Its answer-log entry says "to verify" the same way.
2. Every other status is unchanged: fields the agent fills for any other saved answer, fields filled without the agent,
   and all behaviour with "Use AI" off.
3. In `bestOption`, an option that reads "N/A", "n/a", "N.A." or "NA", alone or followed by more words
   ("N/A - I am a US citizen"), is on neither the "Yes" side nor the "No" side.
4. The Workday engine's `bankAnswer` keeps returning nothing for a loose question match on a list with several "Yes, …"
   options and no plain "Yes", as on `main` (a78471a). A smart-filler test pins this.
5. PR #19's locked tests and all existing tests keep passing unchanged.

## Design
- `filler/content.js`: `fillOrAgent` already returns `agent: true` when the agent did the fill. In `fill`, where the
  status is chosen (around line 1164), use `fuzzy` when `r.agent` is true, the field is a choice kind, and the answer
  matches `^(yes|y|true|no|n|false)$` after trimming. No change to `agentFill`, `agentDone` or the panel.
- `filler/lib/match.js`: in `bestOption`'s `side` test, exclude options matching `^n[./]?a\b` (after `normalize`).
- Tests: an acceptance test in `smart-filler/test/acceptance-20261123-yes-option-review-fixes.test.js` that loads the
  real `match.js` and `content.js` on a local page with `fill` sent with `agent: true` and a stand-in agent reply (no
  AI, no server), checks for the N/A lists, and a `bankAnswer` check for the Workday case. Add N/A checks to
  `filler/test-harness/match-tests.js`.

## Acceptance criteria
- AC-1: With "Use AI" on and a stand-in agent that clicks "Yes, but I will require sponsorship now or in the future"
  for "Are you legally authorized to work in the US?" (saved work authorization "Yes"), the row's status is `fuzzy`
  (to verify), not `filled`. This holds for a dropdown and a radio group.
- AC-2: With the same setup and a saved answer that isn't yes/no (for example a city name the agent puts into a
  dropdown), the status is what it is on `main` today.
- AC-3: The N/A check in `intent.md` prints "No, I will not require sponsorship" and "No, I decline".
- AC-4: A saved "Yes" still picks nothing from ["Yes, no restriction.", "Yes, but I will need sponsorship in the future.",
  "No, I need sponsorship now."], and "Yes" from ["Yes", "No", "N/A"].
- AC-5: The Workday check in `intent.md` still prints `null`, and a smart-filler test asserts it.
- AC-6: `node filler/test-harness/match-tests.js` passes, `cd smart-filler && npm test` has `fail 0`,
  `server/test_server.py` run on its own is OK, and PR #19's locked test file is unchanged.

## Real-world check
- Real input to test with: the real Greenhouse option lists already saved for PR #19 (Datadog, GitLab, Coinbase and
  others in `smart-filler/test/fixtures/`).
- End-to-end check: the content-script test in headless Chrome on a local page, with `agent: true`.
- Live check after merge (optional): not needed. A live field-agent run makes paid AI calls.

## Policies applied
None (no policy skills in `.claude/skills/`). CLAUDE.md rules: no change to Auto Submit rules or AI safety checks.

## Flagged concerns
- Auto batches don't hold "to verify" rows (`autoBlockReason` in `filler/panel/panel.js`), so in Auto the agent's pick
  is still submitted. The owner accepted this on 2026-11-23. Changing it would be an Auto Submit rule change and is
  out of scope.
- The Workday row for these questions says "Optional, not in the bank." although the bank has an answer. The owner
  chose to keep this on 2026-11-23.

## Risk
Medium: it decides what is marked for review on real job applications, including legal questions. The change is a few
lines in two files and easy to undo. No data, sign-in or money is touched.

## Out of scope
- Giving the field agent related saved answers (such as sponsorship).
- Holding "to verify" rows in Auto batches.
- Changing the Workday filler's code or wording.
- The review's nits on PR #19.
