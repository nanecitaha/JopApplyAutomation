# Job Apply Automation

Finds jobs, makes a resume for each one, fills the application form and submits it, with a log of every answer. It runs on the owner's computer; the only paid part is the Anthropic API. The full manual is `README.md`.

## Commands (run from the repo root)
- Install: `npm ci` in each of `finder/ accounts/ smart-filler/ filler/`, and `server/venv/bin/pip install -r server/requirements.txt`
- Build: none. Plain JavaScript and Python, with no build step.
- Tests. Healthy output is shown after each command.
  - `cd finder && npm test`: `ℹ pass 152 ℹ fail 0`
  - `cd accounts && npm test`: `ℹ pass 35 ℹ fail 0` (slow, about 2.5 minutes, because it uses a real browser)
  - `cd smart-filler && npm test`: `ℹ fail 0` (slow: each test opens a real browser and takes about 20–55 seconds)
  - `node filler/test-harness/match-tests.js`: `All 79 checks passed.`
  - `python3 -m unittest test_launcher`: `Ran 21 tests … OK`
  - `python3 -m unittest gateway.test_gateway`: `Ran 56 tests … OK`
  - Server: run each file on its own. Run together, they interfere with each other.
    `for f in server/test_*.py; do .claude/scripts/run-one-test.sh "$f"; done`
    These failed on main at install time (2026-11-22): 3 tests in `test_server.Answers` (legal and standard answers), and 1 in `test_multi_user_migrate`. In Smart Filler, 1 test also failed before that run was stopped: "a guest Workday application is filled page by page and stops at Review without submitting".
- Run one test: `.claude/scripts/run-one-test.sh "<test file>::<test name>"`
- Lint: there is no linter. `.claude/scripts/syntax-check.sh` checks that every file parses, and it runs after each edit.
- Run the app: double-click **Job Apply**, or `python3 launcher.py` (`--help` lists the options).

## Architecture
- `finder/` (Node): finds jobs on Greenhouse, Lever and Ashby, and runs the dashboard.
- `server/` (Python, Flask): queue, batches, resume and tailor, AI, answer bank.
- `filler/`: Chrome extension (plain JavaScript): side panel, form filling, the Manual/Auto switch.
- `smart-filler/` (Node, Playwright): page-by-page filler agent. `accounts/` (Node, Playwright): makes and keeps site accounts.
- `gateway/` (Python, standard library only): HTTPS sign-in in front of the dashboard. `launcher.py` starts, watches and closes everything.
- `db/schema.sql`: the tables, read by both Node and Python. `prompts/`: the AI prompts.
- `private/` and `data/` hold the owner's personal files, database and logs. They are never committed.

## Conventions (the owner's rules from README.md)
- **Never submit while testing.** Real submissions only happen when the owner starts a batch. Tests run against real sites and real applications, filling pages and stopping at Review (never pressing Submit), plus one fast mock test per item (`filler/test-harness/e2e-batch.js`, saved pages in `smart-filler/test/fixtures/`, or `filler/test-harness/run.js` with the fake `test-bank.json`). Owner's change, 2026-11-23.
- Never read, copy or commit anything from `private/` or `data/`. The AI may invent an answer only when a wrong guess carries no legal or identity risk. Never invented, only the owner's saved answer may answer (and only if it matches an option offered; otherwise NeedsHuman): veteran or legal status, mother's maiden name, SSN, date of birth, criminal history, dates of employment, degrees and school names. Never delete answer bank entries unless asked. (Owner's rule, 2026-11-24, work item 20261124-injection-skip-invent-answers.)
- **Don't change the AI safety checks or the Auto Submit rules without asking the owner.** A spec that touches them must flag it as a concern. Don't change the resume tailor without discussing it either.
- Fix the filler's generic engine first. Add site-specific code only when that's impossible.
- The extension stays plain JavaScript with no build step. Playwright is for tests only. The Node parts need Node ≥ 22.13.
- Acceptance tests go next to the part's own tests: `<part>/test/acceptance-<id>.test.js` for Node parts, `<folder>/test_acceptance_<id>.py` for Python.

## How this team works
- Every change is a work item in `work/<id>/`: `intent.md`, then `spec.md`, then `plan.md`, then `verification.md`. Read intent, spec and plan before touching code. The acceptance criteria in `spec.md` define "done".
- **Tests come first.** The `test-writer` writes acceptance tests from the spec before any code exists. They're committed as `test: acceptance tests for <id>`, or for a bug fix as `test: failing test for <id>`, and that commit locks them. Change the code, never a locked test.
- Build the simplest thing that passes those tests, within the plan's size budget. New libraries need the owner's approval.
- Log each step under *Progress* in `plan.md`. Record any departure from the plan under *Divergences*, in the same commit.
- Builders work only on branch `work/<id>`, in their own worktree. Intent and spec go on `docs/<id>`. Never commit to or push to `main`, never force-push, approve or merge. The owner merges. The one exception is `/orchestrate automerge`, which merges only through `.claude/scripts/merge-if-ready.sh`.
- The agent that wrote a change never reviews it. Skills: `/intent-capture`, `/spec-writer`, `/build-item`, `/review-pr`, `/orchestrate`, `/bug-hunt`.
- The owner does not read code. Explain in plain language, and back every claim with evidence a script can check. A bug is only reported once it has been reproduced.

## Before you report done
1. Run the tests for every part you changed, plus `.claude/scripts/syntax-check.sh`. They must pass. Quote the summary lines.
2. If a test fails, fix the code, not the test. Never delete, skip or loosen a test to get green.
3. Have the `verifier` subagent check every acceptance criterion. Then run `.claude/scripts/evidence-check.sh`, which must pass.

## Things Claude gets wrong here
<!-- When the same mistake happens twice, add one line here: what goes wrong, and what to do instead. -->
- Running all the server test files in one process makes many of them fail through interference. Run them one file at a time.
