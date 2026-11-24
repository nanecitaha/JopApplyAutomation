---
id: 20261123-yes-option-adds-claim
---

# Plan: The extension picks a "Yes, …" option that says something you never saved

## Approach
Today a saved "Yes" scores almost full marks on every option that starts with "Yes", and the first one wins. After this
change, when a question offers two or more options on the "Yes" side (or the "No" side, for a saved "No"), only a bare
"Yes" ("Y", "Yes.", "True") can be chosen from among them. The others each add something the person never saved
("…but I will need sponsorship", "former", a visa type), so the chooser picks none and the field goes to the AI or the
person, like any field the answer bank can't fill. A question with just one "Yes…" option ("Yes, I agree" / "No")
fills exactly as today.

Technical detail, all inside `bestOption` in `filler/lib/match.js`:
- `side(t)`: true when the normalized option `t` is on the saved answer's side. For a saved yes (`yes|y|true`) that is
  the existing test `YES_RE.test(t) && !NO_RE.test(t)`; for a saved no (`no|n|false`) it is `NO_RE.test(t)`. For any
  other answer it is false, so nothing changes for non-Yes/No answers.
- `crowded`: true when two or more of the options are on that side.
- In the scoring chain, right after the exact-match rule (score 1), add: when `crowded` and `side(t)` and `t` is not a
  bare form (`/^(yes|y|true|no|n|false)$/`), the option gets 0.85 only if one of the entry's hints is in it, else 0.
  That skips the 0.95 "starts with yes/no", 0.9 "starts with", 0.8 "contains" and word-similarity rules for it. The
  word-similarity rule has to be skipped too: "Yes, former employee" against "Yes" scores 0.4 on it today, which is
  enough to be picked.
- A bare option on the crowded side still falls through to the existing rules (exact 1, or 0.95 for "Y"), so "Yes"
  in ["Yes", "Yes, but I will require sponsorship", "No"] is still picked.
- Hints keep working (spec requirement 4: everything else unchanged). A hint is option wording the owner saved on the
  entry themselves, so it is not a claim they never saved. Hints are empty unless the owner sets them.

Nothing else changes: not `content.js`, not the Auto Submit rules (`autoBlockReason`), not the Workday engine's own
choice rules.

## Interface
No new names. The existing function keeps its signature and gains the new rule:
- `JAFMatch.bestOption(options: string[], answer: string, hints?: string[]) -> number` (index of the chosen option,
  or -1 when none is chosen). For a saved "Yes"/"No" with two or more options on that side and no bare one, it
  returns -1 (unless a hint picks one). Loaded in Node with `globalThis.window = globalThis; require('filler/lib/match.js')`,
  then `globalThis.JAFMatch`.
- The extension's fill message, as used by the intent's failing test: `window.__jaf({ type: 'fill', threshold: 0.6,
  target: 'content' }, {}, done)` after loading `filler/lib/match.js` and `filler/content.js` into a page with the
  `chrome` stub. A field the bank can't fill is reported with a status other than `filled`/`fuzzy` and left unchosen.

Acceptance tests go in:
- `smart-filler/test/acceptance-20261123-yes-option-adds-claim.test.js` (AC-1, AC-2, AC-3, AC-4; new file, so it does
  not touch the other builder's test files).
- New checks in `filler/test-harness/match-tests.js` for the intent's shapes, with its final count updated (AC-4, AC-5).

## Size budget
- Files to change: 1 code file (`filler/lib/match.js`), plus the two test files above (written by the test-writer)
  and this work folder.
- Lines added/removed in code: ~+8 / -1.
- New libraries: none.

## Steps (in order)
1. `work/20261123-yes-option-adds-claim/plan.md`: this plan. Commit and push.
2. Test-writer: `smart-filler/test/acceptance-20261123-yes-option-adds-claim.test.js` and new checks in
   `filler/test-harness/match-tests.js`. Commit as `test: failing test for 20261123-yes-option-adds-claim`, turn on
   fix mode, push.
3. `filler/lib/match.js` (`bestOption`): add `side`, `crowded` and the one new scoring rule described in *Approach*.
   Commit and push.
4. Run `node filler/test-harness/match-tests.js`, the new acceptance test, `cd smart-filler && npm test` (the
   Workday engine loads the same `match.js`), `cd finder && npm test` and `server/test_server.py` (both load
   `match.js`, though only for `normalize` and shared patterns, not `bestOption`), and `.claude/scripts/syntax-check.sh`. Check the "same question" callers (`content.js:1153`,
   `smart-filler/src/answers.js:57`, `fitsOptions` in `matchQuestion`) still pass their tests.
5. Verifier, simplifier, close out, PR.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `smart-filler/test/acceptance-20261123-yes-option-adds-claim.test.js`: the intent's content-script test (select and radio with work authorization "Yes"/sponsorship "No", and Datadog's real options with sponsorship "Yes") |
| AC-2 | same file: the intent's quick check (`bestOption` on the three sponsorship options with "Yes") gives no option |
| AC-3 | same file and `match-tests.js`: "Yes" from ["Yes","No"], "Yes, I agree" from ["Yes, I agree","No"], "Y" from ["Y","N"] |
| AC-4 | same file and `match-tests.js`: -1 for a saved "Yes" on the Datadog, GitLab, Coinbase, Airbnb, Dropbox and Brex lists; the single "No, …" option for a saved "No" |
| AC-5 | `node filler/test-harness/match-tests.js` prints `All <n> checks passed.`; `cd smart-filler && npm test` has `ℹ fail 0` |

## Risks
- Riskiest step: step 3, because `bestOption` is also used to decide "is this the same question" for loose matches
  (`fitsOptions` in `matchQuestion`, `content.js:1153`, `smart-filler/src/answers.js:57`). On a crowded Yes list a
  loose match whose answer is "Yes" is now dropped. That is the intended outcome (the field goes to the AI or the
  person), and in the Workday engine `resolveChoice` is the other half of that check, so its behaviour there is
  unchanged for lists `resolveChoice` already rejects. The smart-filler suite checks this.
- What could break: a form with two "Yes…" options where one is clearly right, such as "Yes" / "Yes, with
  sponsorship" / "No", still works because the bare "Yes" is picked. A form with "Yes, I agree" / "Yes, I disagree"
  (no "No" option) would now be left for the AI or the person; that is acceptable and safer.
- With the extension's field agent (AI) on, a choice the chooser leaves is handed to the agent with the saved answer.
  What the agent picks is out of scope here, as the spec says the field goes to the AI.
- The parallel item `20261123-accented-options` also edits `filler/lib/match.js` (in `normalize`, not `bestOption`).
  Whichever merges second may need a trivial rebase.

## Options considered and rejected
- Change `autoBlockReason` to hold such jobs: rejected, the intent forbids changing Auto Submit rules for this.
- Port the Workday engine's `resolveChoice` (reads each option's claims) into the extension: rejected, out of scope
  in the intent and much larger.
- Lower the 0.95 score instead of removing it for crowded lists: rejected, the first "Yes…" option would still win.
- Also drop hints on crowded lists: rejected, spec requirement 4 keeps everything else unchanged, and a hint is the
  owner's own saved option wording.

## Rollback
Revert the PR on GitHub. The change is a few lines in one function, with no stored data or settings involved.

## Divergences
- Code: none. The fix is the rule described in *Approach*, at +5 / -0 lines in `filler/lib/match.js` (budget ~+8 / -1).
- Tests: the test-writer added a third test file the plan didn't list,
  `smart-filler/test/fixtures/greenhouse-yes-options.json`. It holds the real option lists (read on 2026-11-23 from the
  public Greenhouse job-board API, read only) that the spec's *Real-world check* asks for, since the intent only
  described most of them. It also covers Databricks and two more Airbnb/Brex questions, and a saved "No" against two
  "No, …" options.
- Spec's flagged concern ("same question" callers): no existing test changed result. The one visible effect is the
  intended one. A loose match whose saved "Yes" fits none of a crowded list is now dropped at `content.js:1153`, so
  Datadog's question shows as `unknown` (for the AI or the person) instead of a wrong `fuzzy` pick.
- Size: `git diff --shortstat origin/main...HEAD` is `6 files changed, 499 insertions(+), 1 deletion(-)`. Of that, 5
  lines are code, 371 are tests and the real-data fixture, and the rest is this work folder.

## Progress
The builder adds one line after each step, so a fresh session can pick up exactly here.
The watchdog also reads it.
- 2026-11-23 16:20 Plan committed
- 2026-11-23 16:35 Failing tests committed (cf80728): 23 acceptance tests (18 failing before the fix), 26 new match checks, real Greenhouse option lists in `smart-filler/test/fixtures/greenhouse-yes-options.json`. Fix mode on.
- 2026-11-23 16:45 Fix in `bestOption` (`filler/lib/match.js`, +5 lines): acceptance file 23/23 pass, `All 105 checks passed.`
- 2026-11-23 17:30 Full suites on the fix: smart-filler `ℹ tests 288 ℹ pass 288 ℹ fail 0`, finder `ℹ pass 152 ℹ fail 0`, `server/test_server.py` `Ran 146 tests … OK`, syntax check clean.
- 2026-11-23 18:05 Verify round 1: PASS. Fix mode off.
- 2026-11-23 18:15 Simplifier: nothing to change. Re-ran: `All 105 checks passed.`, acceptance file 23/23, evidence check holds up. Close-out done, intent status: done.
