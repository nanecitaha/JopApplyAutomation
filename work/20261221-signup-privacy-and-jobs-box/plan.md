---
id: 20261221-signup-privacy-and-jobs-box
---

# Plan: Tick an "I Agree" box that covers both the privacy notice and contact about future jobs

## Approach
Today any wording about contact for job opportunities makes a box a marketing opt-in, so it stays empty. The creator will
now read the box's text one sentence at a time. In a sentence that is also a privacy, terms or data-use notice, the words
about contact for jobs no longer count. If any opt-in wording is left after that, the box stays empty, as today.

Technical detail, all in `accounts/src/signup.js`:
- `optIn` keeps its three tests. Only the `OPT_IN` one gets the exception: the job-contact wording is taken out of each
  sentence that matches `CONSENT_TEXT`, and `OPT_IN` is tested again on what remains.
- The exception is refused when the text mentions anything in `NOT_TERMS`, and in a sentence that also offers surveys,
  news, offers, promotions, or something about the company ("about our products").
- A sentence ends at `.`, `!` or `?` before a space or a capital letter (Accenture has no space there; an address such as
  www.example.com is not split), or at a line break before anything but a small letter.
- The exception must see the box's whole text, or it could tick a box whose marketing words were cut off: labels are cut
  at 120 characters and `own` at 900. `optIn` gets a second argument, the full text the exception is judged on.
- `own` runs headings and paragraphs together when the form is one wrapper ("Privacy noticeContact me about…"), which
  would make two sentences look like one. `nearBox` therefore also returns `lines`: the same text, uncut, with a line
  break around each block. The existing tests keep using `own`, so nothing ticked today changes.
- For a box whose own label has the wording, the full text is the label and the text beside it, so marketing beside such
  a box still keeps it empty. Boxes without job wording in their label are judged as today.

## Interface
Nothing new is exported. `createAccount(page, { url, email, password, acceptTerms, ... })` keeps its arguments, results
and messages:
- log line `Left the box "<label>" unticked.`
- stop message `The sign-up form requires the box "<label>", and marketing or text-message boxes are never ticked.`

## Size budget
- Files to change: 4, besides the work item and the test
- Lines added/removed: ~80, counting the extension's identical copy (~35 of its own in `signup.js`)
- New libraries: none

## Steps (in order)
1. `accounts/src/signup.js`: the sentence rule in `optIn`, `lines` from `nearBox`, and both callers (`fillSignup` and
   `tickRequiredBox`).
2. `node filler/workday/sync-engine.mjs`: refresh `filler/workday/accounts/signup.js`.
3. `README.md` and `docs/site-accounts.md`: the sentence about "I agree" boxes.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 to AC-5, AC-7 | `accounts/test/acceptance-20261221-signup-privacy-and-jobs-box.test.js::test_ac<n>_...` |
| AC-6 | `cd accounts && npm test`: `fail 0` |
| Real page | the new decision run on Accenture's Create Account page, read only; `npm run test:workday-live` |

Cases the tests should include besides the spec's own examples:
- A form where the box shares one wrapper with the other fields (Accenture's layout), and one where it has its own.
- A heading "Privacy notice" and then a separate paragraph "Contact me about future job opportunities.": stays empty in
  both layouts.
- Marketing wording late in a long label (past 120 characters) or beside a box whose label has the combined sentence:
  stays empty.
- A separate newsletter box just before the combined box: the combined one is ticked, the newsletter one is not.
- A web address inside the combined sentence: ticked.

## Risks
- Riskiest step: deciding where a sentence ends. A wrong join could tick an opt-in box; a wrong split leaves a box empty.
  Unclear cases are split.
- What could break: a combined sentence worded in a way the lists don't know stays empty, as today.

## Options considered and rejected
- `!CONSENT_TEXT` for the whole text: ticks Accenture's box (see the spec).
- Changing `own` itself to have line breaks: it would change how today's word lists match, and so which boxes are ticked.
- Asking the AI: the spec keeps the AI question unchanged.

## Rollback
Revert the PR on GitHub.

## Divergences
- `to receive information about future job opportunities` in a privacy sentence is also let through: it is contact about
  jobs and nothing else. Information about the company still keeps the box empty.
- The live run did not end `fail 0`, for the known reasons (see *Progress*).
- Size: budget ~80 lines in 4 files; actual +56 -16 in 4 files, half of it the extension's copy, besides the test and work item.

## Progress
- 2026-12-21 Plan committed
- 2026-12-21 Failing tests written by the test-writer and locked (11 of 25 fail for the missing rule; 14 are guards that already pass)
- 2026-12-21 Implemented; the locked tests pass
- 2026-12-21 `accounts` tests, one process per file in a clean clone whose `main` is `origin/main`: pass 75, fail 0 (`evidence/accounts-tests.txt`)
- 2026-12-21 Accenture's real page, read only: the box is still left empty (`evidence/accenture-page.txt`)
- 2026-12-21 Live Workday run (no --submit): pass 7, fail 2, skipped 5. Both failures are the closed Highmark posting, and Summit Racing stops on From/To dates; both known. Every site already had an account, so no sign-up form was exercised (`evidence/workday-live.txt`)
- 2026-12-21 Verify round 1: FAIL (INCOMPLETE: AC-1 to AC-7 pass; only the Accenture check is open, because the verifier has no browser for that page and saw only the builder's record)
- 2026-12-21 Simplifier: no edits needed
- 2026-12-21 Verify round 2: PASS (the verifier ran the real account creator on Accenture's recorded text: the box stays empty)
- 2026-12-21 Evidence check on the final commit: all evidence holds up. PR opened: https://github.com/nanecitaha/JopApplyAutomation/pull/84
