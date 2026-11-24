---
name: intent-capture
description: Turn a plain-language idea, complaint, bug report or alert into a committed work/<id>/intent.md. Use when the owner says "I have an idea", "new feature", "something is broken", "capture this", or starts describing a problem they want solved.
---

# Intent capture

The owner does not write code. Your job is to be a good analyst: draw out the real problem,
then write it down so the rest of the team can work from it.

## 1. Listen, then ask
Let the owner describe the problem in their own words. Then ask the questions that are still
open, all in one message. Ask at most five, in plain language, and give each a suggested
answer they can simply confirm. Draw from these:
- What is wrong or missing today, and who notices?
- What should be true when it is done, and how would you check it?
- Who or what is affected (users, screens, data, other systems)?
- Are there constraints, like deadlines or things that must not change?
- What is explicitly not part of this?

If it helps, ask the `researcher` subagent which parts of the code are involved, so your
questions are grounded in the code.

## 2. Draft and confirm
Fill in `work/_template/intent.md`:
- **id:** today's date plus a short slug, for example `20261122-export-pdf`.
- **type:** `feature`, `bugfix` or `chore`.
- **status:** `draft`.

Show the owner the draft as readable prose, not as YAML. Ask: **"Accept, or what should
change?"** Revise until they say accept.

## 3. Commit on a docs branch (never on main)
Don't switch the branch of the current checkout. Use a temporary worktree instead:

```bash
git fetch origin
git worktree add .worktrees/docs-<id> -b docs/<id> origin/main
mkdir -p .worktrees/docs-<id>/work/<id>
# write .worktrees/docs-<id>/work/<id>/intent.md
git -C .worktrees/docs-<id> add work/<id>/intent.md
git -C .worktrees/docs-<id> commit -m "intent: <id> <title>"
```

## 4. Hand off
Continue straight into `/spec-writer <id>` in this same session. It reuses the same
worktree. Stop here only if the owner asks you to. The intent becomes final when the owner
merges the docs PR that spec-writer opens.
