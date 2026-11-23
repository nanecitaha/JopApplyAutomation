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
1. Workday is tested only against real Workday job URLs. The mock Workday site and the saved Workday pages are
   replaced, not kept alongside (owner's choice, 2026-11-23).
2. The tests make an account on each real site with a new email used only for testing, or sign back in with the
   saved password if the account already exists.
3. Verification emails are read automatically from that test email. CAPTCHAs still stop for a person.
4. Each run may submit the application (owner's choice, 2026-11-23; see the concern under *Constraints*).
5. Every account a test makes is recorded (company, site, email, date) and reused on later runs, so the owner can see
   and clean them up.

How the owner will check it: run the Workday tests and see, for each real URL, that the account was made or signed
into, the email was verified, and the form was filled through to the end.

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
- Solving CAPTCHAs. They always stop for a person.

## Owner decisions (2026-11-23)
Asked in the intent session; answers recorded as given.
1. **Email account:** a new email made only for testing. Not the owner's main or job-site email.
2. **Employers and number of accounts:** the builder picks 2–3 public Workday job postings and lists them in the spec
   for the owner's OK. At most one account per site.
3. **Submitting:** allowed. The owner chose "Allow submitting" and then confirmed it: "Yes, allow submitting". See the
   concern below.
4. **Verification emails and CAPTCHAs:** verification emails are read automatically from the test email. CAPTCHAs
   still stop for a person.
5. **Accounts it makes:** kept, reused on later runs, and listed so the owner can delete them on the employer's site.
6. **Replace or add:** replace. The mock Workday site and the saved Workday pages are no longer used for Workday
   tests.
7. **The rule in `CLAUDE.md` and `README.md`:** rewrite the rule itself, rather than adding a Workday-only exception.
   The rewritten rule allows real Workday URLs in tests, including submitting.

## Concerns the spec must flag
- **Real submissions in tests.** Test runs send real applications, in a test persona's name, to real employers. That
  misleads those employers, can get the owner's computer or IP blocked by Workday, and cannot be undone. The owner
  confirmed on 2026-11-23, after this was pointed out: "Yes, allow submitting". So the rewritten rule in `CLAUDE.md`
  and `README.md` allows real Workday submissions in tests. The spec must still flag this, and must say how the Auto
  Submit rules apply to test runs (changing them needs the owner's approval).
- **Replacing the mock and saved pages.** Every Workday test run then needs the internet, a working test email, live
  employer sites that change or disappear, and no CAPTCHA. The normal `npm test` would become slow and flaky, and
  could not run unattended. Suggested to raise once more: keep the mock for fast tests.
- **Reading email automatically** needs access to the test mailbox. That may need a new library or a mail connection,
  which needs the owner's approval.
- **Accepting terms in a test persona's name** on real employers' sites.

## Open questions
- Which email provider for the test-only email, and who creates it (the owner, since making accounts is theirs to do).
- How the tests get into that mailbox (the existing Gmail reading in batch runs, or something new).
- What a test does when a CAPTCHA appears: fail, skip that site, or wait for a person.
- Whether tests run on a schedule or only when the owner starts them.
