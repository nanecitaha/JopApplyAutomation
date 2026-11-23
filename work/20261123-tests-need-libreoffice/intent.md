---
id: 20261123-tests-need-libreoffice
title: Four server tests pass only on a computer that has LibreOffice
type: chore
status: draft
originator: owner
created: 2026-11-23
---

# Intent: Four server tests pass only on a computer that has LibreOffice

## Problem
GitHub's CI fails four server tests that pass on the owner's Mac, so the Python test check is red on every PR and on
`main`. That hides real failures. The four tests are:
- `test_server.CoverLetter.test_a_docx_is_turned_into_a_pdf_once`
- `test_server.SavedResumes.test_a_change_to_anything_in_it_makes_a_new_one`
- `test_server.SavedResumes.test_a_missing_file_or_an_old_resume_without_a_record_makes_a_new_one`
- `test_server.SavedResumes.test_a_retry_reuses_the_saved_resume`

The cause: each test stands in a fake for the LibreOffice step that makes the PDF (it replaces `subprocess.run`). But
the server first looks for LibreOffice on the computer (`find_libreoffice()` in `server/server.py`), and when there is
none it gives up before the fake is ever reached. The Mac has LibreOffice, so the fake runs there. GitHub's machine
doesn't, and nothing in `.github/workflows/ci.yml` installs it. CI's own log for PR #5's Python job says so: "LibreOffice
PDF Conversion failed: LibreOffice was not found." (5 times) and "Cover letter PDF conversion failed: LibreOffice was
not found" (once).

**Steps to reproduce** (from the repo root on a Mac with LibreOffice; it changes nothing):

```python
# save as no_libreoffice.py outside the repo; run: server/venv/bin/python no_libreoffice.py "$PWD" as-is   (then: hidden)
import os, sys, unittest
from unittest import mock
root, mode = sys.argv[1], sys.argv[2]
sys.path.insert(0, os.path.join(root, 'server'))
import test_server
server = sys.modules["server"]
names = ['CoverLetter.test_a_docx_is_turned_into_a_pdf_once',
         'SavedResumes.test_a_change_to_anything_in_it_makes_a_new_one',
         'SavedResumes.test_a_missing_file_or_an_old_resume_without_a_record_makes_a_new_one',
         'SavedResumes.test_a_retry_reuses_the_saved_resume']
if mode == 'hidden':
    mock.patch.object(server, 'find_libreoffice', lambda: None).start()
suite = unittest.TestSuite(unittest.defaultTestLoader.loadTestsFromName(n, test_server) for n in names)
unittest.TextTestRunner(verbosity=2, stream=sys.stdout).run(suite)
```

**What happens:** `as-is` (LibreOffice found at `/Applications/LibreOffice.app/Contents/MacOS/soffice`): `Ran 4 tests …
OK`. `hidden` (as on a computer without it): `FAILED (failures=4)`, with the same messages CI shows:

```
AssertionError: Tuples differ: (200, b'docx') != (200, b'%PDF-1.4 cover')
AssertionError: 0 != 2
AssertionError: 0 != 2
AssertionError: Tuples differ: (200, 'backup') != (200, 'tailored')
```

**What should happen:** the four tests pass whether or not LibreOffice is installed. They are testing the server's own
logic (make the PDF once, reuse a saved resume), not LibreOffice itself.

## Proposed outcome
The four tests also stand in for finding LibreOffice, so they pass on any computer. GitHub's Python test check no longer
fails on them.

## Affected users and systems
The owner and every builder and reviewer, who read CI on each PR. Only `server/test_server.py` should change.

## Constraints
- The fix is in the tests. The app's real PDF making (`find_libreoffice`, the conversion in `server/server.py`) does not
  change.
- Each test must still check what it checks today: no test is loosened, skipped or deleted.
- No change to the CI workflow.

## Out of scope
- The five tests that `20261122-stale-tests-on-main` (PR #7) is fixing.
- Installing LibreOffice on CI.
- How the app behaves on a computer without LibreOffice.

## Open questions
None. The owner chose fixing the tests over installing LibreOffice on CI. Done means all four pass on GitHub CI and,
here, with LibreOffice hidden as in the reproduction.
