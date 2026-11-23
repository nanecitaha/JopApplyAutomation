---
id: 20261123-tests-need-libreoffice
risk: low
areas:
  - server/test_server.py
---

# Spec: Four server tests pass only on a computer that has LibreOffice

## Summary
Four server tests check how the server makes and reuses PDFs, but they only pass on a computer with LibreOffice
installed. GitHub's CI machine has none, so the Python check is red on every PR. The tests will stand in for LibreOffice
completely, so they pass on any computer. The app itself does not change.

## Requirements
1. The four tests named in the intent pass on a computer without LibreOffice, and still pass on one with it.
2. Each of them still checks exactly what it checks today.
3. Only the tests change: not the app, not the CI workflow.

## Design
Each test already replaces the LibreOffice step with a fake that writes a small PDF. The missing piece is that the
server first asks whether LibreOffice is installed, and stops when it isn't. The tests will also answer that question
themselves.

Technical approach: `server/test_server.py`, in the `setUp` of `SavedResumes` and of `CoverLetter`, next to the
existing `mock.patch.object(server.subprocess, 'run', fake_soffice)`, add a patch of `server.find_libreoffice` that
returns a stand-in path (for example `'soffice'`). The server's code calls `find_libreoffice()` through the name it
imported (`from platform_tools import find_libreoffice` in `server/server.py`), so the patch goes on `server`, not on
`platform_tools`. No assertion and no other test changes.

## Acceptance criteria
- AC-1: On GitHub CI, the Python tests job's `test_server.py` output has no FAIL or ERROR line for any of these four:
  `CoverLetter.test_a_docx_is_turned_into_a_pdf_once`, `SavedResumes.test_a_change_to_anything_in_it_makes_a_new_one`,
  `SavedResumes.test_a_missing_file_or_an_old_resume_without_a_record_makes_a_new_one`,
  `SavedResumes.test_a_retry_reuses_the_saved_resume`.
- AC-2: The intent's reproduction script prints `Ran 4 tests` and `OK` in both modes: `as-is` and `hidden`
  (LibreOffice made unfindable).
- AC-3: In the change to `server/test_server.py`, no line of these four tests' bodies, and no `assert` line anywhere in
  the file, is removed or changed. Only patches are added in the two `setUp` methods.
- AC-4: Apart from `work/20261123-tests-need-libreoffice/`, the only file changed is `server/test_server.py`.
- AC-5: Run on its own, `server/test_server.py` has no new failures: any test that fails afterwards also failed before.

## Real-world check
- Real input to test with: GitHub's own CI machine, which really has no LibreOffice (its log says "LibreOffice was not
  found").
- End-to-end check: the PR's CI run (AC-1), plus the intent's reproduction with LibreOffice hidden on the Mac (AC-2).
- Live check after merge: not needed.

## Policies applied
None. The project has no policy skills.

## Flagged concerns
- **This changes existing tests.** CLAUDE.md says to change the code, never a test, to get to green. Here the app is
  right and the tests' setup is incomplete, so the owner chose to fix the tests rather than install LibreOffice on CI.
  AC-3 makes sure nothing is loosened.
- **It edits the same file as `20261122-stale-tests-on-main` (PR #7),** which changes other tests in
  `server/test_server.py`. Build this after PR #7 merges, so the two don't conflict.

## Risk
Low: only test setup changes. The app, its data and the CI workflow are untouched, and reverting the PR undoes it
completely.

## Out of scope
- The five tests that `20261122-stale-tests-on-main` (PR #7) fixes.
- Installing LibreOffice on CI.
- How the app behaves on a computer without LibreOffice.
