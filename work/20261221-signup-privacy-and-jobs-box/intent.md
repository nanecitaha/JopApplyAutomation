---
id: 20261221-signup-privacy-and-jobs-box
title: Tick an "I Agree" box that covers both the privacy notice and contact about future jobs
type: bugfix
status: ready
originator: owner
created: 2026-12-21
---

# Intent: Tick an "I Agree" box that covers both the privacy notice and contact about future jobs

## Problem
Some sign-up forms have one box, labelled only "I Agree", for the privacy notice and for contact about future jobs
together. Since `20261220-signup-marketing-i-agree`, the account creator leaves that box empty, because it reads any
mention of being contacted about job opportunities as a marketing opt-in. If the site requires the box, no account is
made and the job stops as Needs you.

Asked "When one box covers privacy and contact about future jobs, should it stay empty?", the owner answered
**"Tick it"** (2026-12-21).

**Steps to reproduce:**
1. Open a sign-up form with one "I Agree" box under "Privacy notice: we use your data to contact you about future job
   opportunities."
2. Let the account creator fill it, with accepting terms on.

**What happens:** the box is left empty. If the site requires it, the sign-up stops.
**What should happen:** the box is ticked and the account is made.

## Proposed outcome
- The box is ticked when one sentence is both a privacy, terms or data-use notice and about contact for future jobs.
- A box that is only an opt-in stays empty, including Accenture's.
- A box whose text mentions marketing, newsletters, job alerts or text messages stays empty, even beside a privacy
  notice.
- When the privacy notice and the job contact are in separate sentences beside one box, the box stays empty.

The owner accepted this draft on 2026-12-21.

## Affected users and systems
Everyone whose Smart Filler makes job-site accounts. Code: `accounts/src/signup.js` and its copy
`filler/workday/accounts/signup.js`. Documents: `README.md`, `docs/site-accounts.md`.

## Constraints
- Every box that is ticked today must still be ticked.
- The AI checkbox question and its rules don't change.

## Out of scope
Accounts that were already made.

## Open questions
None.
