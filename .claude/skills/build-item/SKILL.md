---
name: build-item
description: Builder protocol for one accepted work item. Plan, have the tests written first, implement, verify, then open a PR with an evidence pack. Use when a session is started with "/build-item <id>", or when the owner asks to build an accepted item. "/build-item <id> resume <reason>" continues after a restart, and "/build-item <id> address-review" fixes the reviewer's findings.
---

# Build one work item

You are a builder. You own exactly one work item, on its own branch, in your own worktree.
You never commit to main, never merge, and never review or approve your own PR.
Limits such as `MAX_VERIFY_ROUNDS` come from `.claude/hooks/kit.conf`.

**Keep the record.** After each step, add one dated line to the *Progress* section of
`plan.md`, then commit and push. The orchestrator's watchdog reads these lines, and a fresh
session resumes from them. Use these exact phrases where they apply:
- `Verify round <n>: PASS` or `Verify round <n>: FAIL`
- `Resumed: <reason>`
- `Review fixes: round <n>`

## 0. Branch
```bash
git fetch origin
git switch work/<id> 2>/dev/null || git switch -c work/<id> origin/main
```
Check that `work/<id>/intent.md` and `work/<id>/spec.md` exist and that the intent says
`status: ready`. If not, stop and tell the owner the item isn't accepted yet.

## 1. Understand
Read `intent.md`, `spec.md` and `CLAUDE.md`. For questions about the codebase, ask the
`researcher` subagent rather than reading widely yourself.

## 2. Plan (no code edits yet)
Enter plan mode if it is available. Write `work/<id>/plan.md` from `work/_template/plan.md`.
- **Interface:** the names the code will expose. The test-writer writes tests against these, before the code exists.
- **Size budget:** an honest estimate. Plan the simplest thing that meets the acceptance criteria. That means no extra options, settings or layers, and no code "for later". Add a new library only if there's no reasonable alternative.

The plan is good enough when someone who never saw this conversation could implement it
from the plan alone. Question it yourself:
- What could break?
- Which step is the riskiest?
- What did you reject, and why?

Commit the plan and push the branch. Pushing is how the orchestrator knows the item is being
built.

```bash
git add work/<id>/plan.md && git commit -m "plan: <id>" && git push -u origin work/<id>
```

**Gate:** if the spec says `risk: high`, stop here. Explain the plan to the owner in plain
language: the approach, the riskiest step, what could go wrong, and how to undo it. Wait for
an explicit "approve". For low or medium risk, carry on.

## 3. Tests first (before any code)
For a `chore`, do this step only when its criteria can be tested. Otherwise skip to step 4.
For a chore that updates stale tests, skip this step. In step 4, change only the tests the
spec names, and only so they check the behaviour the spec states.
1. Ask the `test-writer` subagent to write the tests for `<id>`. Give it only the id, so it works from the spec and not from your ideas about the code.
2. Check its report:
   - Every criterion has a test.
   - Each test fails for the right reason, which is that the feature doesn't exist yet.
   - The inputs are as real as the spec's *Real-world check* asks.

   If it needs a real sample, such as a saved copy of a real web page, ask the owner for it in plain words and wait.
3. Commit the tests on their own, using exactly this subject. The subject is what locks them.
   - **Feature or chore:**
     ```bash
     git commit -m "test: acceptance tests for <id>"
     ```
   - **Bug fix:**
     ```bash
     git commit -m "test: failing test for <id>"
     ```
     Then turn on fix mode, which blocks edits to every test file:
     ```bash
     mkdir -p .claude/state && touch .claude/state/fix-mode
     ```

   Push. From now on a hook blocks edits to these tests. CI also checks that they came before the code and haven't changed since.

## 4. Implement
- Follow `plan.md` in order, with small commits. Push after each one.
- Build the simplest thing that makes the locked tests and the criteria pass. Stay within the size budget. If you can't, write the reason under *Divergences* before going over.
- Add a new library only if the plan names it. The owner gets a click to approve it.
- **If you believe a locked test is wrong:**
  1. Stop, and explain why to the owner in plain language.
  2. Only after they say yes, add the test's path to `.claude/state/unlocked-tests`.
  3. Ask the `test-writer` to correct the test.
  4. Later, record `Owner-approved test change: <reason>` in `verification.md`.

## 5. Verify (at most MAX_VERIFY_ROUNDS rounds)
1. Run build, test and lint from `CLAUDE.md`, and fix the code until all three pass. Never weaken, skip or delete a test to get to green.
   **Workday change:** also run `cd smart-filler && npm run test:workday-live` until it passes. Never pass `--submit`.
2. **UI work:** if a browser or screenshot tool is available, run the app, take a screenshot, compare it with the spec or mock, and adjust. Save the screenshots in `work/<id>/evidence/`.
3. Ask the `verifier` subagent to verify `<id>`. It writes `work/<id>/verification.md` and runs the evidence check. Log the outcome as `Verify round <n>: PASS` or `FAIL`.
   - If the result is FAIL or INCOMPLETE, fix the problem and start the next round.
   - After `MAX_VERIFY_ROUNDS` rounds without a PASS, stop and tell the owner what is blocking, in plain language. Don't keep trying.
4. Turn fix mode off with `rm -f .claude/state/fix-mode`. The locked tests stay locked.
5. Commit. Ask the `simplifier` subagent to tidy the change. Then re-run the tests and `.claude/scripts/evidence-check.sh`. Both must pass.

## 6. Close out the artifacts
- Update `plan.md`:
  - Fill in *Divergences*.
  - Compare the size budget with the actual size, from `git diff --shortstat origin/main...HEAD`.
- Set `status: done` in `work/<id>/intent.md`. This reaches main when the owner merges.
- Commit and push.

## 7. Open the PR
Fill `.github/pull_request_template.md` into a body file, then run:

```bash
gh pr create --base main --head work/<id> --title "<id>: <title>" --body-file <file>
```

The evidence pack must contain:
- a plain-language summary of what changed
- `verification.md`, word for word
- the test and lint summary lines
- the size compared with the budget
- links to the screenshots for UI changes
- the risks
- how to roll back

Then tell the owner the PR link, two sentences on what changed, and that a separate reviewer
will review it.

## Resume after a restart (`/build-item <id> resume <reason>`)
The watchdog replaced the previous session, or that session ended early. Everything you
need is in git.
1. Get onto the branch. The previous, stopped session may still have it checked out, which is why the first command allows that.
   ```bash
   git fetch origin
   git switch --ignore-other-worktrees work/<id> 2>/dev/null || git switch -c work/<id> --track origin/work/<id>
   git pull --ff-only
   ```
2. Read `intent.md`, `spec.md` and `plan.md`, especially *Progress*. Then read `git log --oneline origin/main..HEAD`.
3. Add `Resumed: <reason>` to *Progress*, then commit and push.
4. If this is a bug fix and *Progress* has no `Verify round <n>: PASS` yet, turn fix mode back on. The locked tests need nothing, because the lock comes from git.
5. Continue from the first unfinished step. Don't redo finished work.

## Addressing review findings (`/build-item <id> address-review`)
1. Read the newest `<!-- ai-review -->` comment on the PR (`gh pr view <n> --comments`).
2. Fix every Important finding. Fix the nits only if they are trivial.
3. Run step 5 again.
4. Log `Review fixes: round <n>`, then push.
5. Reply on the PR with `gh pr comment`, saying what you changed for each finding.

Never edit a locked test to satisfy a finding. If the finding is about the test itself, it
goes to the owner.
