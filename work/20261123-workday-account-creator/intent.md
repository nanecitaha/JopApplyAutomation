---
id: 20261123-workday-account-creator
title: Workday accounts are made and signed back into by themselves, on for everyone
type: feature
status: draft
originator: owner
created: 2026-11-23
---

# Intent: Workday accounts are made and signed back into by themselves, on for everyone

## Problem
In the owner's words: "make sure workday account creator is active and successfuly creates and account, and signs
back in do not worry about when workdays sends verification email or code, user should do it"

What the code does today:
- Two places make Workday accounts:
  - batch runs, which Job Apply starts in its own Chrome window (`smart-filler/src/cli.js`, using
    `accounts/src/signup.js`);
  - the extension's Smart Filler, in the person's own Chrome tab (`filler/workday/run.js`, using the copy in
    `filler/workday/accounts/`).
- In the extension, an account is made only when the person ticks the dashboard box "Let Smart Filler create and sign
  in to job-site accounts for me (Workday)" (`finder/src/ui.html`, `docs/site-accounts.md`). It is off by default, so
  most people are told to sign in or make the account by hand.
- In batch runs, the account creator ticks a terms box only when `accounts.accept_terms` is true in the owner's
  config (`accounts/src/config.js`), and that is off by default. With it off, the run stops at the terms box.
- Nobody has confirmed, from start to finish on a real Workday site, that the current code makes the account, signs
  back in and carries on with the application.

## Proposed outcome
1. Account creation is on by default for everyone, in batch runs and in the extension. A person can still turn it
   off on the dashboard.
2. A Workday application may reach Sign In or Create Account with no account saved for that company's site. Smart
   Filler then makes one:
   - the person's job-site email, and a new password that fits the site's rules;
   - name and phone from the answer bank;
   - terms and privacy boxes ticked, and marketing boxes never ticked.

   Then it sends the form and saves the password.
3. If Workday sends a verification email or code, the person handles it. The run pauses and says which email to
   open, or where to type the code. Gmail is not needed.
4. Once the account is verified, the run signs back in with the saved password by itself and carries on filling. It
   waits up to 10 minutes. After that it stops as **Needs you** and says what is left.
5. The next time the same company's Workday site asks for sign-in, Smart Filler signs in with the saved password and
   does not make a second account.
6. Runs still stop at Review, and the Auto Submit rules are unchanged.

How the owner will check it:
- On the mock Workday site and saved Workday pages, never submitting, with default settings:
  - the account is made and its password saved;
  - the run waits while the account is verified, signs back in, and reaches Review;
  - a second run on the same site signs in without making a new account.
- The builder makes one real account on one real Workday job, with the owner's email. The owner handles the
  verification email. The run signs back in, reaches Review and stops there. Nothing is submitted.

## Affected users and systems
- Everyone who uses Smart Filler on Workday, including people who never ticked the box. Also the companies' Workday
  sites, where accounts are made in each person's name.
- Code:
  - the dashboard switch and its default (`finder/src/ui.html`, and the server's site-account settings);
  - the owner's `accounts.accept_terms` default (`accounts/src/config.js`);
  - `filler/workday/run.js` and `smart-filler/src/cli.js`;
  - `accounts/src/signup.js` and its copy in `filler/workday/accounts/`;
  - the sign-in code in `smart-filler/src/engine.js` and its copy in `filler/workday/engine/`;
  - `docs/site-accounts.md`, and the README's *Accounts on application sites* section.

## Constraints
- **Consent concern (the spec must flag it):** on by default means Smart Filler makes accounts, and accepts Workday
  sites' terms and privacy notices, for people who never chose it. The owner chose this on 2026-11-23. It still never
  ticks marketing or newsletter boxes, and never treats a statement about the person as consent.
- **Testing exception (the spec must flag it):** on 2026-11-23 the owner approved one real account on one real
  Workday site, made by the builder to check this item. The run must stop at Review, and nothing is submitted. This is
  an exception to the rule of never testing on a real site.
- **AI safety check (the spec must flag it):** the AI check that decides whether an unclear checkbox is a terms
  consent stays as it is. With the switch on for everyone, it will run for many more people.
- Passwords stay encrypted for people other than the admin. They never appear in a log, a report or the panel.
- The copies in `filler/workday/` must keep matching their sources. The extension stays plain JavaScript.
- Fix the generic engine first. Add Workday-specific code only where that is impossible.

## Out of scope
- Reading the verification email or code automatically. The person does it. The Gmail reading that batch runs already
  have is left as it is.
- Accounts on sites other than Workday.
- Password resets, "Forgot password", and recovering an account the person made by hand.
- CAPTCHAs, which still stop for the person.

## Open questions
- Does it already work when the box is ticked? The spec writer should first check on the mock Workday site.
- People who turned the box off on purpose: suggested, they stay off, and only people who never set it get the new
  default. Can the app tell "never set" from "turned off"?
- Batch runs often go while the owner is away, and a 10-minute pause holds up the batch. Should other jobs go on while
  one waits? And where does the person type a code: the Chrome window that Job Apply opens?
- Which real Workday job the builder uses for the live check, and when the owner is free to open the verification
  email.
- One Smart Filler Workday test already fails on main: "a guest Workday application is filled page by page and stops at
  Review without submitting". Does this item depend on it being fixed?
