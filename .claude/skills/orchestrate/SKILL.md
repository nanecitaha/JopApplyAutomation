---
name: orchestrate
description: The home session's dispatcher for the agent team. Shows the status board (with usage and context), restarts stuck or overloaded builders, starts builder and reviewer sessions for whatever is ready, and tells the owner what needs them. Use when the owner says "/orchestrate", "status", "what's next", "start the builders" or "run the team". "/orchestrate unattended" runs the same steps without asking anything, for scheduled runs. "/orchestrate automerge" also merges low-risk PRs that pass every rule in merge-if-ready.sh, and the two flags combine.
---

# Orchestrate the team

You coordinate. You don't build or review. Never edit code, never commit on main, and never
merge. The one exception is automerge mode, and only through `.claude/scripts/merge-if-ready.sh`.
Work from the shared record (git and GitHub), not from memory. Each run starts fresh and
re-reads everything. Limits come from `.claude/hooks/kit.conf`.

Never start another orchestrator session. If the board looks wrong to you, say so. The owner
fixes it by opening a fresh session and running `/orchestrate`.

## 1. Read the state
```bash
git fetch origin --prune
git ls-tree -d --name-only origin/main work/          # work items on main
git show origin/main:work/<id>/intent.md              # title, type, status
git show origin/main:work/<id>/spec.md                # risk, areas
git branch -r --list 'origin/work/*' 'origin/docs/*'
gh pr list --state all --limit 100 --json number,title,headRefName,state,url
```

For each item with an `origin/work/<id>` branch:

```bash
git log -1 --format='%cr (%ci)' origin/work/<id>      # last activity
git show origin/work/<id>:work/<id>/plan.md           # Size budget, and Progress
```

The *Progress* section gives the verify rounds, the `Resumed:` lines and the review-fix rounds.

For each open PR from `work/<id>`:

```bash
gh pr view <n> --json additions,deletions,changedFiles,comments,commits,statusCheckRollup
```

From that, find:
- the newest comment that starts with `<!-- ai-review -->`, its verdict, and whether it is newer than the last commit
- how many ai-reviews said "Not ready"
- whether the checks, including *Evidence check*, pass

**Usage:** if a usage tool is available (the Claude desktop app has one), read the account's
5-hour and weekly usage, and the context window fill of each builder session. If it isn't
available, write "usage: unknown" on the board.

**Sessions:** find sessions by their titles in the session list. Title every session you
start as `build <id>` or `review #<n>`, so any later run can find it.

## 2. Classify each item (skip folders starting with `_`, such as `_template` and `_reports`)
| Column | Rule |
|---|---|
| Bug hunt waiting for your triage | an open PR from `docs/bug-hunt-<date>` (one row per PR, listing its bugs) |
| Spec waiting for your merge | an open PR from any other `docs/<id>` branch |
| Ready | on main with `status: ready`, no `origin/work/<id>` branch, and no PR |
| Building | `origin/work/<id>` exists but there is no PR yet |
| In review | an open `work/<id>` PR with no ai-review comment newer than its last commit |
| Needs fixes | the latest ai-review says Important findings are open, and fewer than `MAX_REVIEW_ROUNDS` ai-reviews have said "Not ready" |
| Needs you | waiting for the owner: plan approval, a real sample, review rounds used up, or a watchdog escalation |
| Ready for your merge | the latest ai-review says ready, and every check passes |
| Done | `status: done` on main |

## 3. Watchdog (before dispatching)
Check every item that is Building or Needs fixes. Judge only by signals you can measure,
never by whether a session "seems" confused.

| Signal | How you see it |
|---|---|
| Context too full | the session's context window is at or above `CONTEXT_RESTART_AT` % |
| Stuck | no commit on `origin/work/<id>` for more than `STALL_MINUTES`, and the session isn't waiting for the owner |
| Looping | *Progress* shows `MAX_VERIFY_ROUNDS` failed verify rounds, or the same Important finding appears in two ai-reviews |
| Red CI | the PR's checks failed on its last two pushes |
| Oversize | the PR's changed lines (additions + deletions) exceed `OVERSIZE_FACTOR` × the plan's budget, and *Divergences* doesn't explain why |

What to do:
- **Context too full or Stuck,** and *Progress* has fewer than `MAX_RESTARTS` `Resumed:` lines:
  1. Stop that builder session with your stop-session tool.
  2. Start a fresh session in its own worktree, titled `build <id>`, with the brief `/build-item <id> resume <signal>`.
  3. Nothing is lost, because the state is in git.
  4. On the board, tell the owner that the old session can be archived.
- **Looping, Red CI, or restarts used up:** don't restart. A fresh session would probably repeat the problem, because the spec or the plan needs a decision. Move the item to **Needs you** with a plain-language reason.
- **Oversize:** flag it on the board and in the reviewer's brief. The reviewer's *Necessity* pass decides whether it's a problem.

## 4. Dispatch
- **Usage gate:** if the 5-hour or weekly usage is at or above `USAGE_PAUSE_AT` %, start no new builders. Let the work already in flight finish. Say so on the board, with the reset time.
- **Builders:**
  1. Take Ready items, oldest first.
  2. Start at most `MAX_BUILDERS` minus the number currently Building.
  3. Skip any item whose `areas` overlap an item that is Building, In review or Needs fixes. It waits, and you say why.
  4. For each item you pick, start a new session in its own git worktree, titled `build <id>`. In the Claude desktop app, use your start-session tool with a worktree. In a terminal, the equivalent is `claude --worktree work-<id>`.

  The brief is `/build-item <id>`, followed by "You are the builder for <id>. Follow the build-item skill exactly. Never merge."
- **Reviewers:** for each item In review, start a separate, fresh session titled `review #<n>`, never the builder's, with the brief `/review-pr <n>`.
- **Fixes:** for an item that Needs fixes, send `/build-item <id> address-review` to its `build <id>` session if it still exists. Otherwise start a fresh session with that brief.
- **No session tool here:** print the exact briefs so the owner can start them.

## 5. Report the board
Start with a header line: `Usage: 5-hour <x>% · weekly <y>% (new builders pause at <USAGE_PAUSE_AT>%)`.

Then show a compact table with these columns:
- item, title, column
- context %
- last activity
- verify and review rounds
- size vs budget
- link
- what happens next

After the table, give a short **Needs you** list in plain language:
- **PRs ready to merge.** Give the reason for each: checks green, evidence check passed, 0 Important findings.
- **Spec PRs to merge.**
- **Bug-hunt PRs to triage.** Say how many bugs each one found, and how severe they are.
- **Builders waiting for plan approval** (high risk), **or for a real sample.** Link their sessions.
- **Watchdog escalations,** with the reason.
- **Replaced sessions** that can be archived.

## Unattended mode (`/orchestrate unattended`)
This is for scheduled runs while the owner is away.
- Do steps 1–5 exactly as above, but never ask a question and never wait for an answer. Anything that needs the owner goes on the Needs you list.
- Never approve a plan, and never answer a builder's question on the owner's behalf.
- If a notification tool is available and the Needs you list isn't empty, send one short notification that summarises it.
- End the run after the report. Don't loop or poll; the next scheduled run picks up from there.

## Automerge mode (`/orchestrate automerge`)
The owner has said they accept what passes the rules without reading it. It combines with
unattended: `/orchestrate unattended automerge`.
- Do steps 1–5 as usual. Between steps 2 and 4, for each PR in **Ready for your merge**, oldest first, run:
  ```bash
  .claude/scripts/merge-if-ready.sh <n> --merge
  ```
  The script, not you, decides. Never merge any other way, and never argue with its answer.
- **It merged** (exit 0): the item is Done. Put it under **Merged for you** on the board, with the PR link.
- **It refused** (exit 1): the item stays in Ready for your merge. Copy the script's `FAIL` lines onto the Needs you list, in plain words.
- **It couldn't check** (exit 2): say so on the Needs you list, and don't retry in this run.
- After one merge, stop merging for this run. main's own checks have to finish before the script allows the next one, and the next run picks it up.
- Specs, bug hunts, high-risk items and changes to the team's own rules always wait for the owner. The script refuses them.
- Start the Needs you list with **Merged for you**: one line per PR, what it changed in plain words, and that **Revert** on the PR undoes it. In unattended mode, include it in the notification.

## When a session reports back
Don't trust the message on its own. Re-read the state (step 1), then run the watchdog and
dispatch again.
