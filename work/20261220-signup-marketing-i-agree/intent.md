---
id: 20261220-signup-marketing-i-agree
title: The account creator ticks Accenture's marketing "I Agree" box
type: bugfix
status: ready
originator: bug-hunt
created: 2026-12-20
---

# Intent: The account creator ticks Accenture's marketing "I Agree" box

## Problem
The owner's rule (README, "Accounts on application sites"; `docs/site-accounts.md`): terms and privacy boxes are
ticked, marketing boxes never are.

Accenture's Workday Create Account form has one checkbox, labelled only **"I Agree"**. The text above it says:
"By ticking this box, I agree to receive information (including feedback surveys) about Accenture and new job
opportunities." That is a marketing opt-in. It is not required.

The account creator (`accounts/src/signup.js`, `fillSignup`; same code in `filler/workday/accounts/signup.js`)
decides from the label alone. "I Agree" contains "agree", so it counts as a terms box. The never-tick list
(`NOT_TERMS`: marketing, newsletter, promotional, text messages, job alerts, news and updates, special offers) is only
checked against the label, and its words don't cover "receive information" or "new job opportunities" anyway. So the
box is ticked, and the owner is signed up for Accenture marketing email.

**Steps to reproduce** (run by the bug hunt, 2026-12-20, on the live page; nothing typed or sent):
1. Open `https://accenture.wd103.myworkdayjobs.com/accenturecareers/job/Charlotte-1120-S-Tryon-St-Corp/Full-Stack-Engineer-6362140_14496035/apply/applyManually`,
   press Decline on the cookie banner, then **Sign in with email**, then **Create Account**.
2. In the page, run the creator's own checkbox rules (copied verbatim from `signup.js`: `TERMS`, `NOT_TERMS`, and
   the label lookup from `nearBox`):

```js
const TERMS = /agree|terms|privacy|consent|policy/i;
const NOT_TERMS = /marketing|newsletter|promotional|text messages?|\bsms\b|job alerts?|news and updates|special offers/i;
[...document.querySelectorAll('input[type=checkbox]')].map(el => {
  const lab = (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)) || el.closest('label');
  const label = (lab?.innerText || '').trim();
  return { label, required: el.required || el.getAttribute('aria-required') === 'true',
    accountCreatorTicksIt: !NOT_TERMS.test(label) && TERMS.test(label) };
});
```

Output:
```
[{ "label": "I Agree", "required": false, "accountCreatorTicksIt": true }]
```

**What happens:** the marketing opt-in is ticked when the account is made.
**What should happen:** it stays unticked (it isn't required, so the sign-up still goes through).

## Proposed outcome
A box whose label is a short "I agree" / "I accept" is judged by the text it belongs to. When that text is a
marketing or contact opt-in (receive information, surveys, job opportunities or job alerts, news, offers,
marketing), the box is left unticked, and if the site requires it, the run stops and names it, as it does today for
other marketing boxes.

## Affected users and systems
Everyone whose Smart Filler makes Workday accounts (batch runs and the extension). Code: `accounts/src/signup.js`
and its copy `filler/workday/accounts/signup.js`.

## Constraints
- Terms and privacy boxes that are ticked today (Acxiom "I understand", Evolent and Copeland "I accept", CVS Health
  "I Agree" under its Candidate Privacy Policy) must still be ticked.
- The AI checkbox question and its rules don't change.

## Out of scope
Unticking boxes on accounts that were already made.

## Open questions
- None.
