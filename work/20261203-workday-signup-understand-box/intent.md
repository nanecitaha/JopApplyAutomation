---
id: 20261203-workday-signup-understand-box
title: Workday account creator leaves Acxiom's "I understand" box unticked, so the sign-up is refused
type: bugfix
status: ready
originator: owner
created: 2026-12-03
---

# Intent: Workday account creator leaves Acxiom's "I understand" box unticked, so the sign-up is refused

## Problem
On the live Workday test of 2026-12-03, Smart Filler could not make an account on Acxiom, one of
the two new postings the owner approved that day (PR #53). It filled the email and both
password boxes, clicked **Create Account**, and the site answered
"Error: Please check the box to continue". The job stopped as Needs you before the application
form.

The box it skipped sits under Acxiom's data-use notice: "By creating an account I understand
that Acxiom will use my data for the purposes of application for employment. We will use the
personal information we collect about you to: …". Its label is only **"I understand"**.

**Steps to reproduce** (already happened; nobody re-ran it):
1. `npm run test:workday-live` in `smart-filler/`, with no Acxiom account saved for
   `acxiomllc.wd5.myworkdayjobs.com`.
2. The filler opens "Apply Manually" on
   `https://acxiomllc.wd5.myworkdayjobs.com/acxiomusa/job/RemoteHomebased/Senior-Software-Engineer---Identity-Resolution_JR014681`
   and reaches the Create Account form.

**What happens:** the box stays unticked, Create Account is clicked anyway, the site refuses
with "Please check the box to continue", and the job ends as `needs_human`.

**What should happen:** the box is ticked (it is the site's privacy notice, which accounts
already accept), the account is made, and the run goes on to the application pages.

**Evidence** (from the owner's `data/` folder, not committed):
- Run record `data/smart-filler/live/2026-12-03T23-54-34-700Z/run.json`: Acxiom
  `needs_human`, "Account: The site refused the sign-up: Error: Please check the box to
  continue". In the same run Flexera reached Review, and Highmark stopped at sign-in (its own
  on-hold item).
- Sign-up record `data/smart-filler/signup/2026-12-03T23-54-59-717Z-acxiomllc.wd5.myworkdayjobs.com-signup.json`:
  the page text before the click already shows "I understand"; after the click the alert is
  "Error: Please check the box to continue".
- Screenshot `data/smart-filler/2026-12-03T23-55-05-814Z-acxiomllc.wd5.myworkdayjobs.com.png`:
  the "I understand" box is empty and outlined in red, with the error under it.
- Audit `data/smart-filler/2026-12-03T23-54-38-018Z-acxiomllc.wd5.myworkdayjobs.com-audit.jsonl`:
  one AI `field_repair` call at 23:55:01.700, 0.1 s before the pre-click snapshot. The account
  creator makes that call only for a sign-up checkbox whose label it does not recognise. The
  AI's answer was not saved anywhere, so the record does not show what it said.

**Likely cause, from reading the code** (`accounts/src/signup.js`, same logic in
`filler/workday/accounts/signup.js`), for the spec writer to confirm:
- The account creator ticks a box on its own only when its label mentions agree, terms,
  privacy, consent or policy, or is a short "I accept / I agree / I acknowledge / I consent"
  next to terms or privacy text. "I understand" matches neither, so the box goes to the AI.
- If the AI does not say "Yes" and the box is not marked required in the page's code, the
  creator skips the box with no message and clicks Create Account anyway. Workday's drawn
  checkbox often isn't marked required, so a box the site does require can be skipped. The
  timing fits this path: ticking a box includes a 0.4 s wait, and the click came 0.1 s after
  the AI answered.
- The code's own comment says a refused sign-up costs the job, yet here it clicked with a box
  unticked.

## Proposed outcome
- A sign-up box labeled "I understand" (or similar short wording) under the site's privacy or
  data-use notice is ticked, like the "I accept" and "I acknowledge" boxes already are, when
  accepting terms is on.
- When a sign-up box is left unticked, the creator does not click Create Account blindly. It
  either finds out the box was needed and stops with a clear message naming the box, or it
  ticks a box that the site's own error shows is required, if that box passes the same
  consent rules.
- Both copies (the Node account creator and the extension copy) behave the same.
- Checked by: an automated test on a local copy of a sign-up form shaped like Acxiom's, and
  the live Workday test making the Acxiom account and reaching Review (`npm run
  test:workday-live`, never `--submit`).

## Affected users and systems
- The owner: Workday jobs on sites with this kind of box stop at sign-up instead of being
  filled.
- `accounts/src/signup.js` and `filler/workday/accounts/signup.js` (the account creator);
  maybe the checkbox question sent to the AI repair service (`server/`).
- The live Workday test (`smart-filler/test/live/`), where Acxiom is one of the postings.

## Constraints
Rules this touches (quoted so the spec can check against them):
- README.md:162: the account creator "accepts the site's terms and privacy notice (never
  marketing, job alerts or text messages)". Acxiom's box is a privacy notice, so ticking it is
  inside this rule. Marketing, job-alert and text-message boxes must still never be ticked.
- README.md:165 and docs/site-accounts.md:36: terms and privacy boxes are ticked unless
  `"accept_terms": false`. With it false, the box must still not be ticked.
- README.md:269: for unclear checkbox labels the AI gets only the label and nearby text, and
  "must decline marketing, personal declarations, or unclear context". Passwords and form
  values never go to the AI.
- CLAUDE.md: "Don't change the AI safety checks or the Auto Submit rules without asking the
  owner." If the fix changes what the AI is asked or allowed to accept for a checkbox, the
  spec must flag it as a concern for the owner.
- CLAUDE.md: fix the generic engine first; no Acxiom-only code.
- Live Workday test is required for this change; agents never pass `--submit`. No mock or
  saved Workday pages (a generic local sign-up form test in `accounts/` is fine, as other
  account tests already do).

## Out of scope
- Highmark's sign-in problem (`20261127-workday-highmark-signin-school`, on hold).
- Any other sign-up field (CAPTCHA, extra fields, email verification).
- Changing which boxes count as marketing.
- Saving the AI's checkbox answer to the audit log (useful, but a separate item if wanted).

## Open questions
1. Which path did the run take: did the AI say no to "I understand", or did it say yes and the
   tick not stick? The run did not save the AI's answer. The timing points to "said no, box not
   marked required, skipped". The spec writer should confirm from the code, without a new live
   run unless the owner asks.
2. Should "I understand" next to a privacy or data-use notice be accepted by the fixed wording
   rule (no AI), or should the AI question be changed to accept it? The second touches an AI
   safety check and needs the owner's OK.
3. After a refusal like "Please check the box to continue", may the creator tick the box the
   error points at and try once more, if it passes the consent rules, or should it only stop
   with a clearer message?
