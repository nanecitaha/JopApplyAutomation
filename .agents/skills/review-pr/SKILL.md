---
name: review-pr
description: Independent review of a work item's pull request against REVIEW.md, posted as one PR comment. Use when a session is started with "/review-pr <PR number>", or when the owner or the orchestrator asks for a review. Never run it in the session that built the change.
---

# Review a PR

**Separation of duties:** if this session wrote any commit on the PR's branch, stop. A fresh
session must do the review.

1. Look up the PR:
   ```bash
   gh pr view <n> --json number,title,headRefName,url,body
   ```
   The work id is the head branch name without its `work/` prefix.
2. Check out the PR so the surrounding code can be read. Do this in this session's own worktree, never in the owner's main checkout.
   ```bash
   gh pr checkout <n>
   ```
3. Ask the `reviewer` subagent to review PR `<n>` for work item `<id>`. It returns the comment text.
4. Sanity-check the comment before posting:
   - Every Important finding has a `path:line` and a reason.
   - There are no more than 5 nits.
   - The verdict line matches the number of Important findings.
5. Post it:
   ```bash
   gh pr comment <n> --body-file <file>
   ```
   Never run `gh pr review --approve`, never merge, and never push.
6. Tell the owner the verdict in one or two plain sentences, with the PR link.
