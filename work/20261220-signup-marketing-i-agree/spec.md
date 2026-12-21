---
id: 20261220-signup-marketing-i-agree
risk: medium
areas:
  - accounts/src/signup.js
  - filler/workday/accounts/signup.js     # the copy, made by filler/workday/sync-engine.mjs; never edited by hand
  - accounts/test/acceptance-20261220-signup-marketing-i-agree.test.js
---

# Spec: The account creator ticks Accenture's marketing "I Agree" box

## Summary
A short "I Agree" box is ticked today because of its label alone. After this change the creator also reads the text
the box belongs to, and leaves the box unticked when that text is a marketing or contact opt-in.

## Requirements
1. A sign-up checkbox whose label is a short agree/accept phrase is not ticked when the text that belongs to it (the
   sentence or paragraph just above or around it) asks to receive information, surveys, news, offers, marketing, job
   alerts or new job opportunities.
2. Such a box that the site does not require is left unticked, with the existing log line
   `Left the box "…" unticked.`, and the sign-up goes on.
3. Such a box that the site requires stops the sign-up with the existing marketing-box message.
4. The same rule applies on the "check the box" retry (`tickRequiredBox`).

## Design
In `fillSignup` and `tickRequiredBox`, check the never-tick words against the box's nearby text as well as its label
when the label is a short generic phrase (`SHORT_ACCEPT` or a bare "I agree"). Add the missing opt-in wording
("receive information", "feedback surveys", "job opportunities", "contact me about") to `NOT_TERMS`. Then
`sync-engine.mjs` copies the change to the extension.

## Acceptance criteria
- AC-1: On a sign-up page with one unrequired box labelled "I Agree" under "By ticking this box, I agree to receive
  information (including feedback surveys) about the company and new job opportunities.", the account is created and
  the box is unticked when the form is sent.
- AC-2: On a sign-up page with a box labelled "I Agree" under "Candidate Privacy Policy - <link>", the box is ticked
  (no change from today).
- AC-3: The existing accounts tests still pass (`cd accounts && npm test`: `ℹ fail 0`).

## Real-world check
- Real input: the Accenture Create Account page above (the creator's checkbox decision can be read in the page
  without sending the form, as in the intent).
- End-to-end check: `cd smart-filler && npm run test:workday-live` (stops at Review; never `--submit`).

## Policies applied
README / `docs/site-accounts.md`: marketing boxes are never ticked.

## Flagged concerns
None. The AI checkbox question is unchanged.

## Risk
Medium: it changes which boxes are ticked on every new account. A too-broad word list could leave a required
privacy box unticked, which the site then refuses; AC-2 guards that.

## Out of scope
- Accounts already made.
