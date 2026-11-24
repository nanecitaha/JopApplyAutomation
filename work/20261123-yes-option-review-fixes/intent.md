---
id: 20261123-yes-option-review-fixes
title: After the yes-option fix, the AI field agent's pick is marked to verify, the Workday change is kept, and "N/A" stops counting as "No"
type: bugfix
status: draft
originator: owner
created: 2026-11-23
---

# Intent: Fix the three problems the review of PR #19 found

## Problem
PR #19 (`20261123-yes-option-adds-claim`) was merged at 2026-11-24 02:01 UTC, 13 minutes before its review was posted
(PR #19, the comment that starts `<!-- ai-review -->`, 02:14 UTC). The review's verdict was "Not ready: 3 Important
findings". All three are now on `main`.

**1. With "Use AI" on, which is the default, the extension's AI field agent can still pick the sponsorship option, and
the row is marked filled.**
`useAi: true` is the default (`filler/panel/panel.js:3`), so the panel sends `agent: true` with `fill`. When the saved
answer is a bare "Yes" and `bestOption` now finds no plain "Yes" option, `fillOrAgent` (`filler/content.js:920`) gives the
field to the field agent with only the question and "Yes". The agent is never told the saved sponsorship answer, so
which "Yes, …" it clicks is a guess. `agentDone` (`content.js:767`) counts any chosen option as done, and the row's status
is `filled` (`content.js:1164`), not "to verify".

Reproduced by the reviewer on a local page in headless Chrome, with the real `match.js` and `content.js` and a stand-in
agent reply that clicks the first "Yes, …" option (no AI, no server). Question "Are you legally authorized to work in
the US?", options "Yes, but I will require sponsorship now or in the future" / "Yes, and I will not require
sponsorship" / "No", saved work authorization "Yes", sponsorship "No". Output:

```
{"status":"filled","chosen":"Yes, but I will require sponsorship now or in the future","agentGot":{"question":"Are you legally authorized to work in the US?","answer":"Yes"}}
```

PR #19's locked tests send `fill` without `agent`, so they never covered the default setup.

**What should happen** (the owner's decision, 2026-11-23): the field agent may still choose, but its pick is marked
"to verify", not "filled". In Manual runs you see the row highlighted to check before you submit, and the answer log
records it as "to verify". The owner was told that Auto batches don't hold "to verify" rows, so in Auto the agent's
pick is still submitted. That is accepted for now.

**2. The Workday filler changed, though PR #19's intent left it out of scope.**
For a list with several "Yes, …" options, the Workday engine's `bankAnswer` (`smart-filler/src/answers.js:57`, and its
copy `filler/workday/engine/answers.js`) now returns nothing for a loose match of the question. Before PR #19 it returned
the saved "Yes", and the row said "no choice says your saved answer" and was flagged for you at Review. Now an optional
question's row says "Optional, not in the bank." and isn't flagged, and a required one goes to the AI answer step.
PR #19's *Divergences* doesn't mention this, and no smart-filler test covers it.

Check from `smart-filler/` on `main` (a78471a):

```bash
node --input-type=module -e "const {bankAnswer,M}=await import('./src/answers.js'); const b=M.seedBank().entries; b.work_auth.answer='Yes'; const o=['Yes, no restriction.','Yes, but I will need sponsorship in the future.','No']; console.log(JSON.stringify(bankAnswer({question:'Are you lawfully permitted to work in the United States?',kind:'listbox',options:o,required:false},b)))"
```

Output: `null`. Before PR #19 it printed the saved "Yes" with `"kind":"fuzzy"`.

**What should happen** (the owner's decision, 2026-11-23): keep the new behaviour. Pin it with a smart-filler test, so
it can't change again without anyone noticing, and record that it is now intended.

**3. "N/A" counts as a "No" option, so a saved "No" now picks nothing.**
The new rule in `bestOption` (`filler/lib/match.js:241`) puts "N/A" on the "No" side, because `NO_RE` accepts a lone `n`
and `normalize` keeps "n/a". With one "No, …" option and an "N/A" option, the list looks like it has two "No, …" options,
so nothing is chosen. This breaks PR #19's own spec ("the result is the same as today" for these lists).

Check from the repo root on `main` (a78471a):

```bash
node -e "globalThis.window=globalThis; require('./filler/lib/match.js'); for (const o of [['Yes, I will require sponsorship','No, I will not require sponsorship','N/A - I am a US citizen'],['Yes, I agree','No, I decline','N/A']]) console.log(JSON.stringify(o[JAFMatch.bestOption(o,'No',[])]))"
```

Output: `undefined` twice. Before PR #19 it printed "No, I will not require sponsorship" and "No, I decline".

**What should happen:** "N/A" (and "n/a", "N.A.") is never counted as a "Yes" or a "No" option, so a saved "No" picks
"No, I will not require sponsorship" and "No, I decline" again.

## Proposed outcome
- When the extension's field agent fills a dropdown, radio, button or checkbox question because a saved bare "Yes" or
  "No" matched no option plainly, that row is marked "to verify", not "filled". Everything else the agent fills keeps
  its current status.
- The Workday filler's new result for lists with several "Yes, …" options is pinned by a smart-filler test and
  recorded as intended.
- A saved "No" again picks the "No, …" option when the list also has an "N/A" option.
- The part of PR #19 that works stays: with "Use AI" off, a saved "Yes" still never picks a "Yes, …" option that adds
  a claim.

## Affected users and systems
Anyone whose batches include Greenhouse, Lever or Ashby jobs, in Manual and Auto. Code: `filler/content.js`
(`fillOrAgent` and the `fill` status), `filler/lib/match.js` (`bestOption`), and tests in `filler/test-harness/` and
`smart-filler/test/`. The Workday filler's code shouldn't need to change, only gain a test.

## Constraints
- Don't change the Auto Submit rules (`autoBlockReason` in `filler/panel/panel.js`) or the AI safety checks
  (`server/ai.py`). The owner chose "mark to verify" knowing Auto still submits these rows.
- PR #19's locked tests (`smart-filler/test/acceptance-20261123-yes-option-adds-claim.test.js`) stay unchanged and
  passing.
- Keep `node filler/test-harness/match-tests.js`, `cd smart-filler && npm test` and `server/test_server.py` passing. The
  Workday engine and the server both load `match.js`.
- If any `smart-filler/src/` file changes, its copy in `filler/workday/engine/` must be synced with
  `filler/workday/sync-engine.mjs`.
- `20261123-accented-options` also edits `filler/lib/match.js`. The owner wants this item built and merged first.

## Out of scope
- Telling the field agent the related saved answers (such as sponsorship) so its pick isn't a guess. That can be a
  later feature.
- Making Auto batches hold "to verify" rows. That is an Auto Submit rule change.
- Changing the Workday filler's wording ("Optional, not in the bank.") or its choice rules.
- The review's nits on PR #19 (a shared constant for the yes/no words, extra pinning checks, the mismatch between
  `verification.md` and `plan.md` in the done item).

## Open questions
- None.
