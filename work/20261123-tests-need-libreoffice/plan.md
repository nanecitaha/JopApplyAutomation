---
id: 20261123-tests-need-libreoffice
---

# Plan: Four server tests pass only on a computer that has LibreOffice

## Approach
Four server tests already stand in a fake for LibreOffice's PDF step, but the server first asks "is LibreOffice
installed?" and gives up when the answer is no, before the fake is ever used. GitHub's CI machine has no LibreOffice,
so the tests fail there. The fix is to have the tests answer that question too: in the setup of the two test groups,
`find_libreoffice()` is replaced by one that returns a stand-in path. Nothing in the app, its assertions or CI changes.

Technical detail: `server/server.py` does `from platform_tools import find_libreoffice` (line 21) and calls the
imported name at lines 307 (resume PDF) and 738 (cover letter PDF). So the patch is
`mock.patch.object(server, 'find_libreoffice', lambda: 'soffice')`, on the `server` module, not on `platform_tools`.
Both fakes read the `.docx` path from the argument after `--convert-to pdf` and never look at `args[0]`, so the
stand-in path value doesn't matter.

## Interface
No new names. Two existing `setUp` methods each get one more patch in their existing patch list, started and cleaned
up the same way as the others:
- `server/test_server.py::SavedResumes.setUp`: add `mock.patch.object(server, 'find_libreoffice', lambda: 'soffice')`
- `server/test_server.py::CoverLetter.setUp`: add the same patch

## Size budget
- Files to change: 1 (`server/test_server.py`), plus this plan and `verification.md`
- Lines added/removed: ~4 added, ~2 changed (the lines that close each patch list)
- New libraries: none
- **Actual:** 1 file outside `work/` (`server/test_server.py`), 2 lines added and 0 removed
  (`git diff --shortstat origin/main...HEAD -- . ':!work/'`), within the ~4-line budget. Both patches went in as new
  lines inside the existing patch lists, so the planned ~2 changed lines weren't needed.

## Steps (in order)
1. `server/test_server.py`, `SavedResumes.setUp` (around line 1334): append the `find_libreoffice` patch to the
   `patches` list next to `mock.patch.object(server.subprocess, 'run', fake_soffice)`.
2. `server/test_server.py`, `CoverLetter.setUp` (around line 1880): append the same patch to the tuple next to
   `mock.patch.object(server.subprocess, 'run', fake_soffice)`.
3. Check: the intent's reproduction script in both modes (`as-is`, `hidden`); `server/test_server.py` on its own
   (baseline before the change: `Ran 146 tests … OK`); `.claude/scripts/syntax-check.sh`; and
   `git diff origin/main...HEAD --stat` shows only `server/test_server.py` outside `work/`.

Step 3 of the build protocol (tests first) is skipped: this is a chore that fixes existing tests' setup. The criteria
are the four existing tests themselves, and AC-4 allows no other changed file, so there is no new acceptance test file.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | The PR's CI "Python tests" job log for `server/test_server.py` (GitHub's machine has no LibreOffice); the CI "Evidence check" job re-runs the four cited tests there too |
| AC-2 | Intent's reproduction script, `as-is` and `hidden`: both print `Ran 4 tests` and `OK`; plus the four tests: `server/test_server.py::CoverLetter.test_a_docx_is_turned_into_a_pdf_once`, `server/test_server.py::SavedResumes.test_a_change_to_anything_in_it_makes_a_new_one`, `server/test_server.py::SavedResumes.test_a_missing_file_or_an_old_resume_without_a_record_makes_a_new_one`, `server/test_server.py::SavedResumes.test_a_retry_reuses_the_saved_resume` |
| AC-3 | `git diff origin/main...HEAD -- server/test_server.py`: only `+` lines in the two `setUp` methods, no `-` line that is an assert or part of the four test bodies |
| AC-4 | `git diff --name-only origin/main...HEAD` lists only `server/test_server.py` and `work/20261123-tests-need-libreoffice/` |
| AC-5 | `server/test_server.py` run on its own, before (`Ran 146 tests … OK`) and after |

## Risks
- Riskiest step: none of the steps is risky. The one thing to get right is patching `server.find_libreoffice`
  (the imported name) and not `platform_tools.find_libreoffice`, which the server would never see.
- What could break: another test in `SavedResumes` or `CoverLetter` that expects "LibreOffice not found" behaviour.
  None does today (both groups always install the fake converter), and AC-5's full-file run would show it.

## Options considered and rejected
- Installing LibreOffice on CI: rejected by the owner (intent), and it would change the CI workflow.
- Patching `platform_tools.find_libreoffice`: wouldn't work, because `server.py` holds its own reference.
- Patching inside each of the four tests: more lines, and the rest of the two groups would still depend on the machine.
- Making the stand-in return a real path such as `shutil.which('true')`: unneeded, the fake never runs it.

## Rollback
Revert the PR on GitHub. Only test setup changes.

## Divergences
- The PR is opened as a **draft before verification passes** (build protocol step 7 comes after step 5). AC-1 can
  only be checked on the PR's own GitHub CI run, and CI runs only on pull requests. A draft can't be automerged
  (`merge-if-ready.sh` refuses drafts). It's marked ready for review once a verify round passes.

## Progress
- 2026-11-23 Plan committed. Before the change: reproduction `as-is` OK, `hidden` FAILED (failures=4) with the
  intent's messages; `server/test_server.py` alone `Ran 146 tests … OK`.
- 2026-11-23 Steps 1–2 done: one `find_libreoffice` patch added to each `setUp`, as new lines only (no existing line
  changed). Reproduction `as-is` and `hidden`: both `Ran 4 tests … OK`. With the real `find_libreoffice()` returning
  None (Linux-like `sys.platform`, no `soffice` on PATH): origin/main's file `FAILED (failures=4)`, this branch `OK`.
  `server/test_server.py` alone `Ran 146 tests … OK`; `syntax-check.sh` exit 0.
- 2026-11-23 All six `server/test_*.py` files run one at a time: each OK.
- 2026-11-23 Verify round 1: FAIL (INCOMPLETE, no failures): AC-2, AC-3, AC-5 PASS. AC-1 UNVERIFIED because CI runs
  only on pull requests, so there is no CI run yet. AC-4 UNVERIFIED because a git diff can't be cited as `test:` or
  `screenshot:` evidence. Next: open the PR as a draft to get CI, then save screenshots of its CI run and file list.
- 2026-11-23 Simplifier: nothing to tidy, no change. Draft PR #12 opened. Saved
  `evidence/pr-12-files-changed.png`: PR #12's file list and its `server/test_server.py` diff, as `gh pr view` and
  `gh pr diff` report them (rendered locally, because the in-app browser isn't signed in to the private repository).
- 2026-11-23 Verify round 2: FAIL (INCOMPLETE, no failures): AC-2, AC-3, AC-4, AC-5 PASS. AC-1 UNVERIFIED because
  the PR's "Python tests" job hadn't finished when the verifier read it. On the first CI run, the "Evidence check"
  job re-ran the four tests one at a time on GitHub's machine and each passed.
- 2026-11-23 CI run 45240266765 (commit dfc9d2c), "Python tests" job: success. Every file OK, `server/test_server.py`
  `Ran 146 tests … OK`, no FAIL or ERROR line, and no "LibreOffice was not found" line. Saved as
  `evidence/pr-12-ci-python-tests.png`, rendered from the job's log.
- 2026-11-23 Verify round 3: PASS (all five criteria). Builder re-check: `evidence-check.sh` "all evidence holds up",
  `syntax-check.sh` exit 0. Fix mode was never on (chore). Intent set to `status: done`. Next: mark PR #12 ready.
- 2026-11-23 PR #12 marked ready for review.
- 2026-11-23 Review fixes: round 1. Important finding: CI "Python tests" red on aac6a7a (run 45241381603). The failing
  test is `test_launcher.Services.test_closing_forces_stubborn_processes_and_their_children` (`test_launcher.py:95`),
  which this PR doesn't touch. In the same job, `server/test_server.py` gave `Ran 146 tests … OK`. Locally that
  launcher test passed 15 out of 15 times. Re-running only the failed job was refused while the run's Node job was
  still going ("This workflow is already running"), so this commit starts a fresh CI run on a new head. The launcher
  test isn't changed here. Nits fixed: re-rendered `evidence/pr-12-files-changed.png` at aac6a7a (6 files). The
  verifier re-ran the verify step (PASS): AC-2 notes now give the real-lookup check, AC-3 and AC-4 rest on the
  screenshot, and AC-5 cites the whole `server/test_server.py`.
