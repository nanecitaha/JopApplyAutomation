---
name: bug-hunt
description: Look for bugs nobody has reported yet in the existing code and the running app. Every reported bug must be reproduced with a failing test or command output. Each one becomes a ready-to-build bug-fix work item in one PR for the owner to triage. Use when the owner says "/bug-hunt", "find bugs", "health check" or "what's broken?", and right after installing the kit on an existing project. "/bug-hunt <area>" narrows the search, and "/bug-hunt unattended" is for scheduled weekly runs.
---

# Bug hunt

You look for bugs. You don't fix them. Never change the project's code, and never commit
anything except the bug-hunt docs branch described below. Limits such as `BUG_HUNT_MAX` come
from `.claude/hooks/kit.conf`.

**The one rule that matters:** only report a bug you have reproduced. A reproduction is either
a test that fails, or a command whose output shows the wrong behaviour, and you ran it
yourself. Anything you couldn't reproduce goes under *Suspicions*, together with what would
confirm it. This rule is what keeps the owner from drowning in invented bugs.

## 0. Set up
Work in a scratch worktree, so the owner's checkout isn't disturbed:

```bash
git fetch origin
git worktree add .worktrees/bug-hunt-<YYYYMMDD> -b docs/bug-hunt-<YYYYMMDD> origin/main
```

Before you start, read these so you don't report what is already known:
- `CLAUDE.md`
- the README
- `work/_reports/bug-hunt-dismissed.md`: bugs the owner already dismissed, with the reasons
- every existing `work/*/intent.md`

**Scope:**
- The whole project, by default.
- Only the given area, with `/bug-hunt <area>`.
- Always give extra attention to code changed recently: `git log --since="30 days ago" --stat`.

## 1. Cheap automatic checks first
1. Run the full test suite, the lint and, if the project has one, the type check, all from `CLAUDE.md`. A test that fails on main is either a bug or a broken test. Find out which.
2. Check the project's libraries for known security problems, if a tool is already installed (for example `pip-audit`, `npm audit`). Don't install a tool. If none is there, suggest one in the report.

## 2. Use the real thing
- **App with a UI:** start it. If a browser tool is available, go through the main user flows named in the README or `CLAUDE.md`. Watch for errors on the page and in the console.
- **Scraper or crawler:** load the real target pages, one or two per site and at a gentle pace. Check that the code still finds what it expects. Compare with the saved copies in `tests/fixtures/real/`, because sites change without warning.
- **Command-line tool or library:** run the main commands with realistic input. Then try the edge cases real users hit: empty input, very large input, non-English text, missing fields, files that aren't there.

## 3. Read the risky code
Ask the `researcher` subagent to list hotspots, with `path:line`:
- errors that are caught and silently ignored
- values that can be missing but are used anyway
- network calls without timeouts or retries
- file paths
- dates and time zones
- text encoding
- off-by-one loops
- risky files that no test touches

Read only those spots. Don't read the whole project.

## 4. Reproduce or drop
For each suspected bug:
1. Write a minimal failing test, or a command, inside the scratch worktree.
2. Run it.
3. If it shows the wrong behaviour, it's a **bug**. Rate it:
   - **high:** data loss, a security problem, a crash in a main flow, or silently wrong output
   - **medium:** a broken secondary flow, or a wrong result in an edge case
   - **low:** cosmetic
4. If you can't reproduce it within a few tries, it's a **suspicion**. Note what would confirm it, then move on.
5. **Check which side is wrong when an existing test fails.** Look at the git history (`git log -L` or `git log -p` on the code and the test). Sometimes the code was changed on purpose and the test was never updated. Then the code is right and the **test** is out of date. Write that up as a **stale test**, not a bug.

Stop collecting once you have `BUG_HUNT_MAX` reproduced bugs. Keep the most severe ones.

## 5. Write up each bug as a ready work item
For each bug, create `work/<YYYYMMDD>-<slug>/` in the scratch worktree with two files.

**`intent.md`**, from the template, with:
- `type: bugfix`
- `originator: bug-hunt`
- `status: ready`
- a *Problem* section containing:
  - the steps to reproduce
  - what happens and what should happen
  - the exact failing test code or command, and its output

**`spec.md`**, from the template, kept short:
- `AC-1: <the reproduction now gives the right result>`, plus any closely related criteria
- `risk` and `areas`
- a *Real-world check*

The builder's test-writer will turn the reproduction into the locked failing test.

**A stale test is a `chore`, not a `bugfix`.** The work is to change the tests themselves, and
the bug-fix lock blocks editing tests, so a `bugfix` label would leave the builder stuck. For
a stale test:
- Set `type: chore` in the intent.
- In the spec, name exactly which tests change, and state the intended behaviour they must check.
- Add a *Flagged concern* asking the owner to confirm that the newer behaviour is what they want. If it isn't, the item becomes a bug fix to the code instead.

Write `work/_reports/bug-hunt-<YYYYMMDD>.md` in plain language, with:
- a table of the bugs: number, one-line summary, severity, how it was reproduced, work item id
- the **Suspicions**, each with what would confirm it
- **Checks that couldn't run**, and why (no browser tool, no audit tool, site unreachable)
- **Risky areas with no tests**. These are candidates for an "add tests" chore.

Delete the scratch tests. Only the work items and the report get committed.

## 6. Open one PR for the owner to triage
```bash
git -C .worktrees/bug-hunt-<YYYYMMDD> add work
git -C .worktrees/bug-hunt-<YYYYMMDD> commit -m "bug hunt: <YYYYMMDD>, <n> bugs"
git -C .worktrees/bug-hunt-<YYYYMMDD> push -u origin docs/bug-hunt-<YYYYMMDD>
cd .worktrees/bug-hunt-<YYYYMMDD> && gh pr create --base main --title "Bug hunt <YYYYMMDD>: <n> bugs, <m> suspicions" --body-file <file>
```

Write the PR body for the owner:
- the bug table in plain language, most severe first
- the suspicions
- this triage line: *"Tell Claude which to fix and which to dismiss, for example: 'fix 1 and 3; dismiss 2 because it's expected behaviour'. Merging accepts the remaining bugs, and `/orchestrate` will start fixing them."*

Afterwards, remove the scratch worktree from the owner's checkout:

```bash
git worktree remove --force .worktrees/bug-hunt-<YYYYMMDD>
```

If you found no bugs, don't open a PR. Tell the owner what you checked, and list the
suspicions.

## 7. When the owner triages
For each dismissed bug:
1. Remove its `work/<id>/` folder from the PR branch.
2. Add a line to `work/_reports/bug-hunt-dismissed.md`: the date, a summary, and the owner's reason in their own words.
3. Commit and push.

Future hunts read that file, so they don't report the same thing again. Never merge. The
owner merges.

## Unattended mode (`/bug-hunt unattended`)
This is for a scheduled weekly run. Do steps 0–6 exactly as above, but never ask a question
and never wait for an answer. If a notification tool is available and you opened a PR, send
one short notification with its title and link.
