---
id: 20261123-workday-real-url-tests
title: Workday is tested against real Workday URLs
type: chore
status: draft
originator: owner
created: 2026-11-23
---

# Intent: Workday is tested against real Workday URLs

## Problem
In the owner's words: "Workday should be only tested against real urls" and "my code has account creator, so they
should always test against real urls".

What happens today:
- Workday is tested on a mock Workday site on localhost (`smart-filler/mock/mock-workday.js`) and on saved copies of
  real Workday pages (`smart-filler/test/fixtures/`, four pages today). The tests use a fake AI or the real server.
- No test opens a real Workday site, and no test makes a real account. The account creator (`accounts/`) has its own
  tests, which also run on local pages.
- So nothing checks that the account creator works on a real Workday site, where the sign-up form, its rules and its
  emails can differ from the mock.

This came up while building `20261122-workday-fewer-stops`. The builder warned the owner that tests on real URLs
would:
- create real accounts at real employers, with the owner's email;
- send verification emails;
- risk rate limits or blocks on the owner's email or computer;
- run into CAPTCHAs;
- and could submit a real application by mistake.

The owner still wants it.

## Proposed outcome
1. Workday tests run against real Workday job URLs, including making an account and signing back in.
2. A run on a real URL never submits. It stops at Review, and the test checks that it stopped there.
3. Every account a test makes is recorded (company, site, email, date), so the owner can see and clean them up.

How the owner will check it: run the Workday tests and see, for each real URL, that the account was made or signed
into, the form was filled, and the run stopped at Review with nothing submitted.

## Affected users and systems
- The owner: their email, their name on real employers' Workday sites, and their inbox.
- Real employers' Workday sites, which will see test accounts and test traffic.
- Code and tests: `smart-filler/` (Workday tests, mock site, saved pages), `accounts/` (sign-up and its tests),
  `filler/workday/` (the extension's copy), and the test commands in `CLAUDE.md` and `README.md`.

## Constraints
- **Rule conflict (the spec must flag it):** this goes against the owner's current rule in `CLAUDE.md` and
  `README.md`: "Never submit to a real site while testing", and the list of allowed test targets there (mock forms on
  localhost, saved real pages, `run.js` with the fake `test-bank.json`). The rule has to be changed or given a written
  exception before any test opens a real site. `CLAUDE.md` is a protected file, and the owner must approve its edit.
- **Real-world side effects (the spec must flag it):** real accounts, real emails, possible blocks and CAPTCHAs, and
  the chance of a real submission. Accepting Workday's terms is done in the owner's name.
- The Auto Submit rules and the AI safety checks stay as they are. If this item needs them changed, the owner is asked
  first.
- Tests must not read or copy anything from `private/` or `data/`, and must not invent the owner's answers.
- No new libraries without the owner's approval.
- Until the owner answers the open questions below, nobody opens a real Workday site for this item.

## Out of scope
- Real URLs for other sites (Greenhouse, Lever, Ashby).
- Submitting an application. Tests always stop at Review.
- Reading verification emails or codes automatically, unless the owner chooses it below.
- Solving CAPTCHAs. They always stop for a person.

## Open questions (for the owner)
1. **Which email account does testing use?** Suggested: a separate email made only for testing, not the owner's main
   or job-site email, so that real applications are never mixed up with test accounts.
2. **Which employers' Workday sites, and how many accounts may it make?** Suggested: a short fixed list the owner
   picks (for example 2–3 companies the owner would not apply to for real), at most one account per site, and a cap on
   new accounts per test run.
3. **Never submits, stops at Review:** confirm this is a hard rule, checked by the test, with no exception.
   Suggested: yes.
4. **Verification emails and CAPTCHAs:** who handles them? Suggested: the run pauses and the owner handles them by
   hand (as in `20261123-workday-account-creator`), so these tests only run when the owner is at the computer and are
   not part of the normal `npm test`.
5. **What happens to the accounts it makes?** Suggested: they are kept and reused on later runs (sign back in, no
   second account), and listed in one place so the owner can delete them on the employer's site later.
6. **Replace or add?** Does this replace the mock Workday site and the saved pages in `smart-filler/test/fixtures/`,
   or add to them? The owner said "only" and "always". Suggested: add to them. The mock and saved pages stay for fast,
   everyday tests that make no accounts, and the real-URL tests are a separate, slower set the owner starts.
7. **The rule in `CLAUDE.md` and `README.md`:** should it be rewritten to allow real Workday URLs (never submitting),
   or should real-URL testing be a written exception just for Workday?
