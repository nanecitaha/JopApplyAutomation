---
id: 20261203-workday-signup-understand-box
---

# Plan: Workday account creator leaves Acxiom's "I understand" box unticked, so the sign-up is refused

## Approach
Plain language: the account creator learns one more fixed wording rule. A box labeled only "I understand"
(or "I have read", "Understood" and the like) that sits under a terms, privacy or data-use notice is ticked
like "I accept" already is, when accepting terms is on, and never when the notice is about marketing, job alerts
or texts. If a site still answers Create Account with "Please check the box to continue", the creator finds that
box, ticks it only if it passes the same consent rules, and clicks Create Account one more time. Otherwise the job
stops as Needs you with a message naming the box. The AI's checkbox question is not touched.

Technical detail, all in `accounts/src/signup.js` (then copied to `filler/workday/accounts/signup.js`):
- New pattern `SHORT_UNDERSTAND = /^(i )?(understand|understood|have read( and understand)?|confirm (that )?i have read)( (the|this) (above|notice|statement))?[.!]?$/i`.
  `shortConsent` becomes `acceptTerms && (SHORT_ACCEPT.test(label) || SHORT_UNDERSTAND.test(label)) && CONSENT_TEXT.test(context) && !NOT_TERMS.test(context)`.
  The log line already says `Accepting the terms box "<label>": the text beside it is the site's terms and privacy notice.`
- `CONSENT_TEXT` gains data-use wording: `use (of )?(my|your) (personal )?(data|information)`, `information we collect`,
  `data .{0,40}for the purposes? of`. `NOT_TERMS` is unchanged and still checked on both label and context.
- A small in-page reader `nearText(el)` (one function, used by the first-fill check and the retry) replaces the
  "text beside it" loop in `fillSignup`: climb up to 6 ancestors; stop at the first one with more than 25 characters
  whose text matches the consent words; never take an ancestor whose text is over 1,500 characters (keep the last
  smaller one); cap the result at 900 characters. This reaches a notice paragraph that is a sibling of the box's own
  wrapper (Workday's layout). The separate reader that builds the AI's `context` stays exactly as it is (AC-7).
- Requirement 5: each place `fillSignup` leaves an unrequired box unticked (`continue`) first logs
  `Left the box "<label>" unticked.`
- New pattern `BOX_REQUIRED = /check (the |this )?box|tick (the |this )?box|you must (accept|agree)|please (accept|agree)|(this )?box is required|must be (checked|ticked)/i`.
- New helper `tickRequiredBox(page, state, { acceptTerms, log })` returning `null` (ticked, retry) or a reason string:
  1. Pick the box: unticked checkboxes on the page; prefer one that is `aria-invalid="true"` (or inside an element
     that is) or whose nearby text holds the alert text; else, if exactly one checkbox is unticked, that one; else
     reason "could not tell which box".
  2. Consent test: `acceptTerms`; and (`TERMS`, `SHORT_ACCEPT` or `SHORT_UNDERSTAND` on the label, or `CONSENT_TEXT`
     on the nearby text); and `NOT_TERMS` matches neither label nor nearby text.
  3. Tick it the same way `fillSignup` does (check with force, label click if that did not stick, re-check after
     400 ms). The tick code moves into one shared `tick(page, id)` helper used by both places.
  Reasons are built as `The site requires the box "<label>" before creating the account, and it was not ticked: <why>.`
  with `<why>` one of: `accepting terms is off in the settings`, `it is a marketing, job-alert or text-message box`,
  `it is not a terms or privacy box`, `the tick did not stick`, `the site refused it again`,
  `could not tell which box` (label then "a checkbox").
- In `createAccount`'s attempt loop, after the click and `settle`: if password boxes are still shown and
  `BOX_REQUIRED.test(state.alerts)`: when the box retry was already used, return `needs_human` with
  "the site refused it again"; otherwise call `tickRequiredBox`; a reason → return `needs_human` with it (password
  `null`, recorder saved, like the existing early returns); `null` → set the flag, log
  `The site asked for the box "<label>" to be ticked. Ticked it and trying once more.`, re-read the page, and go round
  the loop again (this pass does not count toward the password tries).
- `node filler/workday/sync-engine.mjs` to refresh the extension copy.

## Interface
Tests drive the public function that already exists; no new exports.
- `createAccount(page, { url, email, acceptTerms, repair, log, ... }) -> { status, reason, password }`
  - AC-1: `status` is `created`/`verified` (as the existing mock forms give), `repair` not called for the box, a log
    line contains `Accepting the terms box "I understand"`.
  - AC-2/AC-5/AC-6: `status === 'needs_human'`, `reason` contains the box's label (e.g. `"I understand"`).
  - AC-4: the mock server sees exactly two POSTs; the second has the box ticked.
- Log lines (exact prefixes): `Accepting the terms box "`, `Left the box "`, `The site asked for the box "`.
- Reason format: `The site requires the box "<label>" before creating the account, and it was not ticked: <why>.`
- The repair call payload for an unclear checkbox is unchanged (`original`, `error`, `options: ['Yes','No']`,
  `kind: 'checkbox'`, `constraints: { context }`).

## Size budget
- Files to change: 5 (`accounts/src/signup.js`, its copy `filler/workday/accounts/signup.js`, the new acceptance test
  `accounts/test/acceptance-20261203-workday-signup-understand-box.test.js`, `README.md`, `docs/site-accounts.md`)
  plus this work item's files.
- Lines: about +70 / -15 in `signup.js` (same in the copy), about +200 in the test, about +4 in the docs.
- New libraries: none.

## Steps (in order)
1. `accounts/src/signup.js`: add `SHORT_UNDERSTAND`, widen `CONSENT_TEXT`, add `nearText` and `tick`, use them in
   `fillSignup`, add the `Left the box` log lines.
2. `accounts/src/signup.js`: add `BOX_REQUIRED`, `tickRequiredBox`, and the one-retry branch in `createAccount`.
3. `node filler/workday/sync-engine.mjs`; `diff accounts/src/signup.js filler/workday/accounts/signup.js` is empty.
4. `README.md` (Accounts on application sites, line ~162 and ~172) and `docs/site-accounts.md` (~line 46): the
   "I understand" rule and the one retry; keep "never marketing, job alerts or text messages".
5. Tests: `cd accounts && npm test`, `cd smart-filler && npm test` (the extension copy check), syntax check,
   `git diff origin/main -- server/` empty.
6. Live: check whether an Acxiom account is already saved (read-only look at the database in `data/`). Then
   `cd smart-filler && npm run test:workday-live` (never `--submit`). Confirm in the run's sign-up record that the
   gathered text beside "I understand" holds the notice, and that Acxiom gets past sign-up.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `accounts/test/acceptance-20261203-workday-signup-understand-box.test.js` (Acxiom-shaped form, accept on) |
| AC-2 | same file (accept off → needs_human naming "I understand") |
| AC-3 | same file ("I understand" under marketing/job-alert/text text → never ticked) |
| AC-4 | same file (unknown label, AI says no, refusal → tick, exactly two clicks, created) |
| AC-5 | same file (marketing box / "I have a professional license" → one click, needs_human naming box) |
| AC-6 | same file (always refuses → at most two clicks, needs_human naming box) |
| AC-7 | same file (repair payload unchanged) + `git diff origin/main -- server/` empty |
| AC-8 | `diff accounts/src/signup.js filler/workday/accounts/signup.js` empty, plus `smart-filler/test/extension-workday.test.js` |
| AC-9 | `cd accounts && npm test`: `ℹ fail 0` |
| AC-10 | `cd smart-filler && npm run test:workday-live`: `ℹ fail 0`, run record shows no "Please check the box" for Acxiom |
| AC-11 | grep of README.md and docs/site-accounts.md for the new rule and "never marketing" |

## Risks
- Riskiest step: the wider "text beside the box" reader. Climbing higher could reach text that is not about this box
  (for example a page footer's "Privacy Policy" link) and make a short "I understand" box look like consent. Limits:
  only short understand/accept labels use it, at most 6 levels, never an ancestor over 1,500 characters, and any
  marketing/job-alert/text wording in that text blocks the tick.
- The retry can tick a box the AI declined (spec concern 1, owner-approved) — only when the site itself says a box is
  required and the box passes the fixed consent rules.
- What could break: existing sign-up tests that rely on unrequired boxes being silently skipped (they only gain a log
  line), and sites whose password error happens to say "please accept" (the box check runs only when a checkbox is
  unticked; otherwise the old password retry runs as before).
- Ticking a consent box on a real site cannot be undone; the live test only signs up on the approved Acxiom posting.

## Options considered and rejected
- Changing the AI checkbox question to accept "I understand": rejected by the owner's decision (touches an AI safety
  check).
- Adding "understand" to the broad `TERMS` word list: would tick any box mentioning "understand", including personal
  statements ("I understand I must be licensed"); the short-label rule is narrower.
- Acxiom-specific selectors: against the generic-engine rule.
- Retrying more than once: the spec says once; more clicks risk the site locking the email.

## Rollback
Revert the PR on GitHub. Accounts already made stay saved and keep working; nothing in the database changes shape.

## Divergences
- The notice reader climbs at most 8 levels, not 6: on the live Acxiom form the notice is in the form element, 7 levels
  above the box (evidence/live-acxiom-form-2026-12-04.md). Found by the first live run.
- Added one extra wait after a Create Account click when the only change was the old error disappearing (the box it
  named is now ticked). The live run showed the site accepted the second click but the creator read the page too early
  and reported "unconfirmed". Not in the plan's steps; one line in createAccount.
- One owner-approved test change (2026-12-04): a trailing comment naming src/cli.js removed from the new live test file.
- The plan named smart-filler/test/extension-workday.test.js for AC-8; the copy is checked by the new acceptance test
  (test_ac8) and `diff` instead.
- Size: budget about +70/-15 in signup.js; actual +83/-24 (the 8-level reader and the extra wait are the difference).
  Whole branch: 9 files, +681/-50 (the two copies of signup.js, two test files, docs, and this work item's files).
- Review round 1 (PR #57): the notice reader no longer climbs until it finds consent words; it takes the text closest
  to the box (first wrapper with more than 25 characters besides the label and the site's error). A new PERSONAL word
  list (certify, work authorization, sponsorship, licence, years of age, 18/21, convicted, veteran, citizen and the like)
  blocks a tick on both passes. The retry accepts a box only by its own consent label, or a short "I understand"/"I accept"/
  bare "Yes"/"OK" label with the notice right next to it. New non-locked test accounts/test/signup-notice-in-form.test.js.

## Progress
- 2026-12-03 Plan committed
- 2026-12-03 Owner approved the plan (risk high gate)
- 2026-12-03 Failing tests written by test-writer (accounts acceptance file + live AC-10 file): pass 2, fail 7 locally
- 2026-12-03 signup.js: "I understand" rule, wider notice reader, one retry after a "check the box" refusal (local AC-1..AC-7 pass)
- 2026-12-03 Extension copy synced (diff empty); README.md and docs/site-accounts.md updated; accounts npm test: pass 38 fail 0
- 2026-12-03 smart-filler npm test: pass 240 fail 4 (1 caused by the new locked live test's comment naming src/cli.js, asking owner; 1 pre-existing on main: postings.json has 4; 2 were a missing server/venv in the worktree, pass 5 fail 0 after linking it). Live run started.
- 2026-12-04 Live run 1 (2026-12-04T01-18-34-042Z): retry ticked the box and Acxiom registered the account, but the first-pass rule missed the box (notice 7 levels up) and the result was read too early. Fixed both; reader checked on the live form; accounts npm test: pass 38 fail 0
- 2026-12-04 Live run 2 (2026-12-04T01-27-19-224Z): Acxiom signed in with the new account and filled up to My Experience, stopped on a non-compete question (tier 2, owner's rule) - not this change. AC-10 sign-up check skipped (account already saved); no posting refused for an unticked box. Live: pass 6 fail 2 skipped 5 (fails: Highmark sign-in on hold; Acxiom/Summit/Highmark not at Review).
- 2026-12-04 Owner-approved test change: removed the trailing comment naming src/cli.js from the live acceptance file (it broke the older 20261123 test_ac2)
- 2026-12-04 Verify round 1: FAIL (INCOMPLETE: AC-1..AC-9 and AC-11 PASS; AC-10 UNVERIFIED because the Acxiom account now exists and the sign-up cannot be re-run live). smart-filler npm test: pass 243 fail 1 (test_ac3 postings count, fails on main too). Asking the owner.
- 2026-12-04 Owner accepted AC-10 as unverified and asked for the PR. Simplifier: moved one helper. accounts npm test: pass 38 fail 0; evidence-check: 12 ok, 1 problem (AC-10 UNVERIFIED).
- 2026-12-04 Review fixes: round 1 (3 Important findings from the PR #57 review; nits skipped as the owner chose). New test signup-notice-in-form.test.js failed 3 of 4 before the fix. accounts npm test: pass 42 fail 0. Reader re-checked read-only on the live Acxiom form: consent true, personal false.
- 2026-12-04 Live run 3 (2026-12-04T04-31-52-629Z): Acxiom and Flexera filled to Review without submitting; pass 6 fail 2 skipped 5 (fails: Highmark sign-in, on hold; Summit stopped on tier 2 employment dates). AC-10 sign-up check skipped (Acxiom account already saved).
- 2026-12-04 Verify round 2: FAIL (INCOMPLETE: AC-1..AC-9 and AC-11 PASS; AC-10 UNVERIFIED, already accepted by the owner). evidence-check: 1 problem (AC-10 UNVERIFIED). accounts npm test: pass 42 fail 0.
