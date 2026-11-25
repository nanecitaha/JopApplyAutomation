# Review rules

The reviewer follows these rules, through the `/review-pr` skill and the `reviewer` subagent.
The reviewer comments only. It never edits, pushes, approves or merges. The owner decides.

## Inputs
- the PR diff and the surrounding code
- `work/<id>/intent.md`, `spec.md`, `plan.md` and `verification.md`
- `CLAUDE.md`
- the PR's evidence pack and the CI result, including the *Evidence check* step. **CI is off for now** (owner, 2026-11-24). Use the evidence pack's local `evidence-check.sh` output, and run the script yourself.

## Passes (run every one, on every PR)
1. **Correctness:** logic errors, unhandled inputs and edge cases, broken error handling, race conditions, data loss.
2. **Security:**
   - secrets in the diff
   - injection (SQL, shell, file path, HTML)
   - missing permission checks
   - unsafe deserialization
   - new dependencies that are unknown or unmaintained
   - data sent somewhere new
3. **Spec compliance:** every acceptance criterion is implemented and proven. Nothing outside the spec's scope was added.
4. **Necessity (no overengineering):**
   - Every new file, class, function, setting, option and library traces back to an acceptance criterion.
   - Flag speculative "for later" code, layers that do nothing, and configurability nobody asked for.
   - Compare the diff with the plan's *Size budget*. More than 2× over, with no explanation under *Divergences*, is Important.
5. **Plan compliance:** the diff matches `plan.md`, or `plan.md`'s *Divergences* section explains the difference.
6. **Test integrity:**
   - No test was deleted, skipped or loosened to make it pass.
   - The tests from the `test: acceptance tests for <id>` or `test: failing test for <id>` commit came before the code and haven't changed since. The exception is an `Owner-approved test change:` line in `verification.md`.
   - **Exception for stale tests:** a `chore` whose spec names stale tests may change exactly those tests, so that they check the behaviour the spec states. That change is the work, not a weakening. Changing any other test, or making a named test check less than the spec states, is still Important.
7. **Test realism:** the tests check the real problem, not just the code that was written. Flag tests that:
   - mock or fake the very thing they test
   - check internal details instead of what a user would notice
   - use made-up input that real input wouldn't look like (for a website or scraper: no saved real page and no browser test)
   - skip the spec's *Real-world check*
8. **Conventions:** the project conventions written in `CLAUDE.md`.
9. **Evidence:**
   - CI is green, including *Evidence check*, which re-runs every test that `verification.md` cites. While CI is off (owner, 2026-11-24), a PR with no checks is not a finding. Instead, `.claude/scripts/evidence-check.sh` must pass when you run it, and the evidence pack must quote its local result. A missing or failing local run is Important.
   - Every criterion is PASS.
   - UI changes have screenshots.

## Severity
- **Important:** must be fixed before merge. That covers:
  - a bug, a security problem or data loss
  - an unmet acceptance criterion
  - a weakened or unrealistic test
  - an unexplained divergence from the plan
  - an unjustified new library, or a diff more than 2× its budget
  - missing or failing evidence
- **Nit:** style, naming, small readability points. **At most 5 per review.** Drop the weakest.
- **Question for the owner:** a product or risk decision only the owner can make. Write it in plain language.

Report only findings you can point to (`path:line`) and explain. If you're unsure whether something is a bug, say what would confirm it.

## Do not comment on
- generated files, lockfiles, vendored code
- anything that CI's linters and formatters already enforce
- style preferences that aren't written down in `CLAUDE.md`

## Output format (one PR comment)

```
<!-- ai-review -->
**AI review of #<n>: <id>**
**Verdict for the owner:** Ready for your merge decision | Not ready: <k> Important finding(s) open
**Size:** <changed lines> lines changed vs a budget of ~<n> · **New libraries:** none | <list>

### Important
1. `path/to/file.py:42`: what is wrong. Why it matters. Suggested fix.

### Nits (at most 5)
1. `path:line`: suggestion.

### Questions for the owner
1. Plain-language question.

### Passes
Correctness ✓ · Security ✓ · Spec ✓ · Necessity ✓ · Plan ✓ · Test integrity ✓ · Test realism ✓ · Conventions ✓ · Evidence ✓
(✗ marks a pass that raised an Important finding)
```
