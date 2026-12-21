---
id: 20261221-signup-privacy-and-jobs-box
risk: medium
areas:
  - accounts/src/signup.js
  - filler/workday/accounts/signup.js     # the copy, made by filler/workday/sync-engine.mjs; never edited by hand
  - accounts/test/
  - README.md
  - docs/site-accounts.md
---

# Spec: Tick an "I Agree" box that covers both the privacy notice and contact about future jobs

## Summary
Some sign-up forms use one box for the privacy notice and for contact about future jobs. Job Apply leaves it empty
today, which can stop the sign-up. After this change it ticks that box, and still leaves pure opt-in boxes empty.

## Requirements
1. Wording about contact for future jobs does not count as an opt-in when the same sentence is also a privacy, terms
   or data-use notice, and contact about jobs is the only thing that sentence opts in to.
2. Everything else that counts as an opt-in today still does. That includes surveys, news, offers and information about
   the company, even in a sentence with privacy wording, and any mention of marketing, newsletters, promotions, job
   alerts or text messages anywhere in the box's text.
3. Sentences are judged one by one. An opt-in sentence with no privacy wording of its own keeps the box empty, even when
   the sentence before it is a privacy notice.
4. The rule is the same for a box's own label, for the text beside a short label ("I Agree", "I accept"), on the first
   fill, and on the retry after the site refuses the form (`tickRequiredBox`).
5. `README.md` and `docs/site-accounts.md` say so, in the sentence about "I agree" boxes.

## Design
The decision is made in one place, `optIn` in `accounts/src/signup.js`, which both the first fill and the retry use.
It looks at the text sentence by sentence and applies the exception only to the job-contact wording in `OPT_IN`.

**Don't add a `!CONSENT_TEXT` exception for the whole text**, the way `MAYBE_OPT_IN` has one. Accenture's text beside the
box has a privacy sentence and then a separate opt-in sentence, so that would tick Accenture's box again (tried on the
page's recorded text on 2026-12-21: it did; a check by sentence left it empty). On that page the sentences run
together with no space after the full stop ("…opportunities.By ticking this box…"), so splitting must not need one.

`node filler/workday/sync-engine.mjs` then refreshes the extension's copy.

## Acceptance criteria
- AC-1: On a sign-up page with an "I Agree" box under "Privacy notice: we use your data to contact you about future job
  opportunities.", the box is ticked when the form is sent and the account is created. The same holds when the site
  marks the box required, and for "I agree to the privacy policy and to be contacted about future job opportunities."
  as the text beside the box or as the box's own label.
- AC-2: On a site that refuses the form until that box is ticked, the retry ticks it and the account is created.
- AC-3: An "I Agree" box stays empty under two sentences like Accenture's, with no space between them: "By creating the
  account I confirm that I have read the privacy statement.By ticking this box, I agree to receive information
  (including feedback surveys) about the company and new job opportunities." The account is still created.
- AC-4: An "I Agree" box stays empty under "I have read the privacy policy. You may contact me about future job
  opportunities."
- AC-5: An "I Agree" box stays empty when a privacy sentence that mentions contact about future job opportunities also
  mentions marketing, a newsletter, job alerts, text messages or feedback surveys (one case for each).
- AC-6: The existing accounts tests still pass (`cd accounts && npm test`: `ℹ fail 0`), including the locked tests of
  `20261220-signup-marketing-i-agree`.
- AC-7: `README.md` and `docs/site-accounts.md` describe the new rule, and `filler/workday/accounts/signup.js` matches
  `accounts/src/signup.js`.

## Real-world check
- Real input: Accenture's Create Account page (address in `work/20261220-signup-marketing-i-agree/intent.md`). Run the
  new decision on the box's text there, read only: nothing typed, ticked or sent. It must stay empty. Save the result,
  with the full text beside the box, as evidence.
- End-to-end check: `cd smart-filler && npm run test:workday-live` (stops at Review; never `--submit`). It uses saved
  accounts, so it may not reach a sign-up form. Two stops are already known: Highmark's closed job and Summit Racing's
  employment dates.

## Policies applied
None (the project has no policy skills). The owner's rule that marketing boxes are never ticked still holds.

## Flagged concerns
- **This changes a written rule, on the owner's decision.** `README.md` and `docs/site-accounts.md` say an "I agree" box
  stays unticked when its text asks about job opportunities. The owner answered "Tick it" on 2026-12-21 for a box that
  covers both privacy and future-job contact. Requirement 5 updates both documents.
- **Unclear cases stay empty.** The owner accepted that separate sentences leave the box empty. If a site requires such a
  box, the job stops as Needs you.
- **For the reviewer:** the last fix in `20261220-signup-marketing-i-agree` (commit `f34dfb8`, `MAYBE_OPT_IN`) was merged
  without an independent review. It is the same rule, so review it together with this change.

## Risk
Medium: it changes which boxes are ticked on new accounts. Too wide, and the owner is signed up for marketing (AC-3 to
AC-5 guard that). Too narrow, and a required box stops the sign-up (AC-1 and AC-2). It is easy to undo in the code, but
a ticked box on an account already made is not.

## Out of scope
- Accounts already made.
- Wording that isn't recognised as an opt-in today.
- The AI checkbox question.
