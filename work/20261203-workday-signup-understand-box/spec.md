---
id: 20261203-workday-signup-understand-box
risk: high
areas:
  - accounts/src/signup.js
  - filler/workday/accounts/signup.js     # the copy, made by filler/workday/sync-engine.mjs; never edited by hand
  - accounts/test/acceptance-20261203-workday-signup-understand-box.test.js
  - README.md                             # the "Accounts on application sites" lines about which boxes are ticked
  - docs/site-accounts.md                 # same rule, second copy
---

# Spec: Workday account creator leaves Acxiom's "I understand" box unticked, so the sign-up is refused

## Summary
When a sign-up form has a box labeled only "I understand" under the site's privacy or data-use notice (as Acxiom's
Workday site does), the account creator will tick it by itself, the same way it already ticks "I accept" and
"I acknowledge" boxes. And if a site still refuses the sign-up with "Please check the box to continue", the creator
ticks that box and tries Create Account once more, but only when the box is a terms, privacy or data-use box and
accepting terms is on. Otherwise the job stops with a message that names the box. The AI's checkbox rules are not
changed.

## What the run did (open question 1, confirmed from the code and the run's own records)
The AI was asked about the box, did **not** say yes, and the creator skipped the box without a word, because the page
does not mark it as required. It then clicked Create Account with the box empty.

How we know, without a new live run:
- "I understand" is not on the creator's fixed list of words ("agree, terms, privacy, consent, policy", or a short
  "I accept / I agree / I acknowledge / I consent"), so the creator asked the AI (`accounts/src/signup.js`, the
  checkbox loop in `fillSignup`).
- The AI answer was logged at 23:55:01.700 (audit file); the snapshot taken just before the Create Account click is at
  23:55:01.823 (sign-up record, stage `before-1`). That is 0.12 seconds.
- If the AI had said yes, the creator would have ticked the box and then waited 0.4 seconds before checking it stuck
  (`await sleep(400)` in the same loop), and if it had not stuck it would have stopped with "Could not tick the box …"
  instead of clicking. Neither fits 0.12 seconds and a click. The only path that fits is: AI did not say yes, box not
  marked required, `continue` (skip), click.

## Owner's decisions (Orchestrate chat, 2026-12-03)
- **Open question 2, answered "yes":** a short "I understand" label (and similar short wording) next to a privacy or
  data-use notice is accepted by the creator's fixed wording rule, with no AI. What the AI is asked about checkboxes,
  and what it may accept, does not change, so the AI safety checks stay untouched.
- **Open question 3, answered "yes":** when the site refuses the sign-up with an error like "Please check the box to
  continue", the creator may tick the box the error points at and click Create Account once more, but only if that box
  passes the same consent rules (terms, privacy or data-use; never marketing, job alerts or texts; never when
  `accept_terms` is false). Otherwise it stops with a clear message naming the box.

## Requirements
1. **Fixed rule for short "understand" labels.** A sign-up checkbox whose own label is only a short phrase such as
   "I understand", "I have read and understand", "I have read", "Understood" or "I confirm I have read" is ticked
   without asking the AI, when all of these hold:
   - accepting terms is on (`accept_terms` is not false);
   - the text beside the box (the notice it sits under, not only the label's own wrapper) is a terms, privacy or
     data-use notice: it mentions terms, privacy, personal data or personal information, data protection, a notice or
     policy, or how the company will use the applicant's data;
   - neither the label nor that text is about marketing, newsletters, promotions, text messages or job alerts
     (the existing "never" list).
   This sits beside the existing short "I accept / I acknowledge" rule and logs the same kind of line:
   `Accepting the terms box "I understand": the text beside it is the site's terms and privacy notice.`
2. **The AI question is unchanged.** The text sent to the AI for an unclear checkbox, the instruction it gets, and the
   rule that only a "Yes" ticks a box stay exactly as they are (`accounts/src/signup.js` repair call;
   `server/ai.py` checkbox repair instruction).
3. **One retry after a "check the box" refusal.** After clicking Create Account, if the form is still there (password
   boxes still shown) and the site's error says a box must be ticked (wording such as "check the box", "tick the box",
   "you must accept", "please agree", "this box is required"), the creator:
   - finds the box the error points at: an unticked checkbox on the form that the site marks as invalid, or whose
     nearby text holds the error; if exactly one checkbox on the form is unticked, that one;
   - ticks it only if it passes the consent rules: accepting terms is on; its label is a terms/privacy/consent label
     (the existing fixed words, the short "accept/acknowledge" rule, or the new short "understand" rule) **or** the
     text beside it is a terms, privacy or data-use notice; and neither the label nor the text beside it is on the
     "never" list (marketing, newsletters, promotions, text messages, job alerts);
   - checks the tick really stuck, then clicks Create Account a second time. This happens at most once per sign-up.
4. **Stop with a clear message otherwise.** When the refusal says a box must be ticked and the creator cannot or may
   not tick it (no single box it can point to, the box is marketing or a personal statement, accepting terms is off,
   the tick does not stick, or the second click is refused again), the job stops as Needs you with a message that
   names the box, for example:
   `The site requires the box "I understand" before creating the account, and it was not ticked: accepting terms is off in the settings.`
   It never ticks a marketing, job-alert or text-message box, and never ticks anything when `accept_terms` is false.
5. **Logged.** When the creator leaves an unrequired box unticked during the first fill, it logs one line naming the
   box (for example `Left the box "Send me job alerts" unticked.`), so a later refusal can be traced.
6. **Both copies behave the same.** The change is made in `accounts/src/signup.js`, and
   `filler/workday/accounts/signup.js` is refreshed from it with `node filler/workday/sync-engine.mjs`. The two files
   are identical afterwards.
7. **Generic, no site-specific code.** Nothing mentions Acxiom, Workday host names or this one notice's wording.
8. **Rules written down.** README.md ("Accounts on application sites") and docs/site-accounts.md say that short
   "I understand"-style boxes under a privacy or data-use notice are ticked, and that one retry happens after a
   "check the box" refusal under the same rules.

## Design
Plain language: the creator gets one more fixed wording rule, and one second chance after the site says "tick the
box". Both use only fixed word lists, never the AI, so nothing about what the AI may accept changes.

Technical approach (in `accounts/src/signup.js`):
- Add a pattern for short "understand / have read" labels next to `SHORT_ACCEPT`, and use it in the same place as
  `shortConsent` (`SHORT_ACCEPT.test(label) || SHORT_UNDERSTAND.test(label)`). Widen `CONSENT_TEXT` only as far as
  needed for data-use wording ("use my data", "personal information we collect", "data … for the purposes of"), and keep
  the `NOT_TERMS` check on both label and context.
- The "text beside it" reader stops at the first ancestor with more than 25 characters. On Workday the notice may be a
  sibling paragraph above the box's own wrapper, so the reader must reach it (for example: keep climbing a few levels
  while the gathered text does not yet match the consent words, capped at about 900 characters). The builder confirms
  on the live Acxiom page that the gathered text holds the notice.
- Add a "box required" error pattern. In the `createAccount` attempt loop, after `settle`, when the password boxes are
  still there and the alerts match it, call a small helper that picks the box (aria-invalid, nearby error text, or
  the single unticked box), applies the consent test from requirement 3, ticks it the same way `fillSignup` does
  (check, then label click, then confirm after 400 ms), and loops once more. A flag keeps it to one retry; the
  password retries stay as they are and do not consume it.
- When the retry cannot happen, return `needs_human` with the box's label in the reason (requirement 4) instead of
  falling through to `finish`'s generic "The site refused the sign-up: …" (`failed`).
- Run `node filler/workday/sync-engine.mjs` to refresh the extension copy.

## Acceptance criteria
- AC-1: On a local sign-up form shaped like Acxiom's (a privacy/data-use notice paragraph, then a checkbox labeled only
  "I understand" that is not marked required, the real box hidden under a drawn one), with accepting terms on, the
  creator ticks the box, the AI is not asked about it, and the account is created. The log shows
  `Accepting the terms box "I understand"`.
- AC-2: On the same form with accepting terms off, the box is not ticked, and the job stops as Needs you with a message
  that names the "I understand" box.
- AC-3: On a form where an "I understand" box sits under text about marketing, newsletters, job alerts or text
  messages, the box is never ticked.
- AC-4: On a local form whose box the creator does not recognise and the AI declines (label that is not on the fixed
  lists, privacy/data-use notice beside it, box not marked required), and that refuses the first Create Account with
  "Please check the box to continue": the creator ticks that box, clicks Create Account a second time, and the account
  is created. It clicks Create Account exactly twice.
- AC-5: On a local form that refuses with "Please check the box to continue" where the unticked box is a marketing,
  job-alert or text-message box (or a personal statement such as "I have a professional license"), the box stays
  unticked, Create Account is clicked only once, and the job stops as Needs you with a message that names that box.
- AC-6: On a local form that refuses with "Please check the box to continue" every time, Create Account is clicked at
  most twice, and the job stops as Needs you with a message that names the box.
- AC-7: The AI checkbox question is unchanged: the instruction text and options sent by the account creator for an
  unclear checkbox are the same as before this change, and `server/ai.py`'s checkbox repair instruction is not edited
  (checked with `git diff main -- server/`, which shows nothing).
- AC-8: `accounts/src/signup.js` and `filler/workday/accounts/signup.js` are identical (`diff` prints nothing).
- AC-9: All existing account tests still pass (`cd accounts && npm test`: `ℹ fail 0`), including "a terms box is
  ticked only when accepting is turned on" and "AI cannot bypass disabled consent or turn required personal facts into
  terms".
- AC-10: Live check: `cd smart-filler && npm run test:workday-live` (never `--submit`), with no Acxiom account saved,
  makes the Acxiom account and that posting reaches Review (or, if Acxiom asks for email verification, it gets past
  the sign-up form with no "Please check the box" error). Healthy: `ℹ fail 0`, and the run record shows no
  "Please check the box to continue" for Acxiom.
- AC-11: README.md and docs/site-accounts.md describe the new "I understand" rule and the one retry, and still say
  marketing, job-alert and text-message boxes are never ticked.

## Real-world check
- Real input to test with: the live Acxiom posting already in `smart-filler/test/live/postings.json`
  (`acxiomllc.wd5.myworkdayjobs.com`, Senior Software Engineer – Identity Resolution, JR014681).
- End-to-end check: `npm run test:workday-live` in `smart-filler/`, never with `--submit`. It stops at Review.
  The Acxiom account must not be saved before the run (the test needs to create it). If the owner's account for
  Acxiom was made by hand since 2026-12-03, the builder says so and the sign-up part cannot be re-checked live.
- Local test: a generic sign-up form in `accounts/test/acceptance-20261203-workday-signup-understand-box.test.js`
  built like the existing `accounts/test/signup.test.js` forms. No saved Workday pages and no mock Workday tests.

## Policies applied
None: there are no policy skills in `.claude/skills/`. Rules applied from CLAUDE.md and README.md: AI safety checks
unchanged; generic engine first; live Workday test required and never `--submit`; marketing, job-alert and text-message
boxes never ticked; nothing ticked when `accept_terms` is false.

## Flagged concerns
1. **The retry can tick a box the AI said no to.** For an unclear label, the AI may decline today; after the site says
   "Please check the box", the retry ticks that box if the text beside it is a terms, privacy or data-use notice. This
   is what the owner approved for open question 3 ("only if that box passes the same consent rules"). The AI's own
   rules are not changed. Recorded here so it is not a surprise later.
2. **Which words count as "similar short wording".** The spec lists "I understand", "I have read and understand",
   "I have read", "Understood" and "I confirm I have read". Anything longer still goes to the AI as today. If the owner
   wants a shorter or longer list, say so before the builder starts.
3. **Status change for this kind of refusal.** A sign-up refused because of an unticked box will now end as Needs you
   with the box named, instead of `failed` with the site's raw error. Other refusals keep today's result.
4. **Live check depends on no saved Acxiom account.** If an Acxiom account was saved since the 2026-12-03 run, AC-10
   can only show that sign-in works, not the fixed sign-up.

## Risk
High: it changes the account creator (sign-up on job sites, with the owner's real email and consent boxes), it is
used by both batch runs and the Chrome extension, and ticking a consent box on a real site cannot be taken back. The
change itself is small (one file plus its copy, a test file and two doc paragraphs) and easy to revert in code.

## Out of scope
- Highmark's sign-in problem (`20261127-workday-highmark-signin-school`, on hold).
- Any other sign-up field (CAPTCHA, extra fields, email verification).
- Changing which boxes count as marketing.
- Changing the AI's checkbox question or the server.
- Saving the AI's checkbox answer to the audit log (a separate item if wanted).
