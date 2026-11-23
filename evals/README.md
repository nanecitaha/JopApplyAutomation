# evals/: tests for the team itself (a later stage)

`CLAUDE.md`, the skills, the subagents and the hooks are the team's configuration. A change
to any of them can quietly make the team worse. Evals catch that, the same way tests catch
bugs in code.

## How it works
1. Collect real past work items that ended well. Start with 5–10, and grow to the playbook's 20–50.
2. Write each one as a case in `evals/cases/<name>.md`, using `_template/case.md`. A case has:
   - the git commit to start from
   - the prompt
   - checks that decide pass or fail (tests pass, lint clean, the behaviour is unchanged, a policy was followed)
3. Re-run all the cases whenever `CLAUDE.md`, a skill, a subagent or a hook changes. Merge the configuration change only if the pass rate holds.
4. Turn every production bug into a new case.
5. Replace any case that always passes and no longer tells you anything.

## Running them
Ask Claude: *"Run the evals"*. For each case, it:
1. checks out the starting commit in a temporary worktree
2. runs the prompt non-interactively with `claude -p`
3. runs the checks
4. reports a pass rate and lists the failing cases

When this becomes routine, ask Claude to turn it into an `/run-evals` skill or a scheduled CI job.
