---
name: spec-writer
description: Turn an accepted work/<id>/intent.md into work/<id>/spec.md (requirements, design, acceptance criteria, risk, affected areas), then open the docs PR that the owner merges to accept both. Use right after /intent-capture, or when the owner says "write the spec for <id>".
---

# Spec writer

## 1. Find the intent
Work in `.worktrees/docs-<id>` if it exists. If it doesn't:
- **The branch `docs/<id>` exists:** run `git worktree add .worktrees/docs-<id> docs/<id>`.
- **The intent is already on main:** run `git worktree add .worktrees/docs-<id> -b docs/<id>-spec origin/main`.

Read the intent, `CLAUDE.md`, and every **policy skill** in `.claude/skills/`. A policy skill
is one whose description says it is a policy (security, data handling, brand, UX and so on).
Ask the `researcher` subagent what the change would touch.

## 2. Write the spec
Fill `work/_template/spec.md` into `work/<id>/spec.md`:
- **Summary:** something a non-engineer can read.
- **Acceptance criteria:** numbered AC-1, AC-2 and so on. Each one must be observable and checkable, for example "When I upload a .docx over 10 MB, I see the message '…'". Write them in the owner's language, because the owner judges the result by them.
- **`risk`:**
  - **low:** small, reversible, no effect on data or security.
  - **medium:** anything between low and high.
  - **high:** touches data, money, sign-in or security, changes many files, or is hard to undo.

  When unsure, choose the higher level.
- **`areas`:** the folders and files likely to change. Be specific, because the orchestrator uses this to decide what can run in parallel.
- **Flagged concerns:** policy conflicts and assumptions the owner must decide. Never resolve a policy conflict yourself.

Then set `status: ready` in `work/<id>/intent.md`.

## 3. Show the owner, then open the docs PR
Tell the owner, in plain language:
- the summary
- the acceptance criteria
- the risk level and why
- each flagged concern, as a question

Apply their corrections. Then run:

```bash
git -C .worktrees/docs-<id> add work/<id>
git -C .worktrees/docs-<id> commit -m "spec: <id> <title>"
git -C .worktrees/docs-<id> push -u origin docs/<id>
cd .worktrees/docs-<id> && gh pr create --base main --title "Intent + spec: <title>" --body-file <file>
```

Write the PR body for the owner:
- the summary
- the acceptance criteria
- the risk level
- the flagged concerns
- this line: *"Merging this PR accepts the intent and spec. Builders start only after it is merged."*

Afterwards, remove the temporary worktree from the main checkout:

```bash
git worktree remove .worktrees/docs-<id>
```

## 4. Tell the owner
"Merge <PR link> to accept. Then run `/orchestrate` and a builder will pick it up."
