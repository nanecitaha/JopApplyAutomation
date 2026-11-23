---
id: 20261123-workday-account-creator
risk: high
areas:
  - finder/src/extCrawl.js
  - finder/src/siteAccounts.js
  - finder/src/ui.html
  - finder/test/extCrawl.test.js
  - finder/test/siteAccounts.test.js
  - finder/test/acceptance-20261123-workday-account-creator.test.js
  - accounts/src/config.js
  - accounts/src/signup.js
  - accounts/test/
  - config.example.json
  - smart-filler/src/cli.js
  - smart-filler/src/auth-recovery.js
  - smart-filler/src/engine.js
  - smart-filler/mock/mock-workday.js
  - smart-filler/e2e/server.mjs
  - smart-filler/test/extension-workday.test.js
  - smart-filler/test/acceptance-20261123-workday-account-creator.test.js
  - filler/workday/run.js
  - filler/workday/accounts/
  - filler/workday/engine/
  - filler/panel/panel.js
  - server/server.py
  - README.md
  - docs/site-accounts.md
---

# Spec: Workday accounts are made and signed back into by themselves, on for everyone

## Summary
Today Smart Filler makes Workday accounts only for people who tick a box on the dashboard, and that box is off by
default. Batch runs that go "in its own window" also stop at the terms box, and they stop whenever Workday sends a
verification email and Gmail isn't connected. After this change the box is on for everyone. Both kinds of run make the
account, then wait while you open Workday's email or type its code. Then they sign back in with the saved password and
carry on to Review. Next time, they sign straight in.

## Requirements
1. **On by default.** The dashboard box "Let Smart Filler create and sign in to job-site accounts for me (Workday)"
   is ticked for anyone who has never saved it. People who already have it saved as off are switched on once (the
   owner's decision, *Flagged concerns* 2). A person can still untick it, and once unticked it stays off.
2. **One switch for both kinds of run.** Batch runs that go "in its own window" (`smart-filler/src/cli.js`) obey the
   same switch as the extension's Smart Filler (`filler/workday/run.js`). Today they ignore it. With the switch off,
   neither makes an account. Both wait for the person to sign in, or stop as **Needs you**, as the extension does today.
3. **Terms accepted when on.** With the switch on, both kinds of run tick the site's terms and privacy boxes. They never
   tick marketing, newsletter or text-message boxes. In batch runs, `accounts.accept_terms` in `private/config.json` is
   treated as on when it isn't set. An explicit `false` there still stops at the terms box. The AI check for an unclear
   required checkbox is unchanged.
4. **The account is made.** On a Workday Sign In or Create Account page with no saved account for that site, the run
   makes one:
   - the person's job-site email (the dashboard's "Email for job-site accounts", else their sign-in email; in batch
     runs, the email in `private/config.json`, as today);
   - a new password that fits the site's rules;
   - name and phone from the answer bank.

   It sends the form and saves the password.
5. **The person verifies; the run waits.** If Workday asks for email verification, the run does not need Gmail.
   - **Link:** the run says "Open the verification link <site> emailed to <email>". It tries to sign in with the saved
     password every 20 seconds, for up to 10 minutes.
   - **Code:** in the extension, the panel asks for the code, as today. In a batch run, the message says to type the
     code into the Workday page in the Job Apply Chrome window and press its button. The run watches that page.
   - **Gmail:** when Gmail is connected, batch runs still look there first, as today. If Gmail isn't connected or finds
     nothing, the run waits for the person in the same way.
6. **Signs back in and carries on.** Once the account is verified, the run signs in with the saved password by itself
   and keeps filling to Review. If the sign-in page comes back later in the same run, it signs in again. It does not
   put the site on hold.
7. **Nobody verifies in time.** After 10 minutes the run stops as **Needs you** and says what's left. The account and
   its password stay saved (not on hold, not deleted), so a later run signs in once the account is verified. A batch
   then goes on to its next job.
8. **Next visit signs in.** A later run on the same company's Workday site signs in with the saved password and makes
   no second account.
9. **Passwords stay hidden.** No password appears in console output, status messages, the panel, run reports or audit
   events. Passwords for people other than the admin stay encrypted, as today.
10. **Copies stay matched.** `filler/workday/accounts/` must match `accounts/src/` (`signup.js`, `passwords.js`), and a
    test checks this, as one already does for `filler/workday/engine/`.
11. **The words match.** The dashboard text under the box (`finder/src/ui.html:187-194`), `docs/site-accounts.md` and
    the README's *Accounts on application sites* section (`README.md:157-181`, and `:257`) say:
    - it's on by default;
    - it accepts terms and privacy notices, never marketing;
    - you handle Workday's verification email or code;
    - how to turn it off.

## Design
In plain language: one switch decides, in both kinds of run. When it's on and a Workday site wants an account, the run
makes one, saves the password, and then waits while you verify. It keeps trying to sign in until it works or 10
minutes pass. Batch runs learn the patient waiting that the extension already has.

Technical approach:
- **Default.**
  - `finder/src/extCrawl.js:217` `FILLER_DEFAULTS.siteAccounts` becomes `true`.
  - A stored `false` can't be told apart from "never set", because every Save of the Smart Filler section writes all
    the boxes (`finder/src/ui.html:664`). For the one-time switch-on the owner chose (*Flagged concerns* 2), add a
    version marker to the `smart_filler` settings JSON. When it is missing, `readFillerSettings` reads `siteAccounts`
    as `true` once and writes the marker. After that, a stored `false` is respected. No new table or column is needed.
- **Batch runs obey the switch.**
  - `smart-filler/src/cli.js` reads the person's `smart_filler` settings through `readFillerSettings` and
    `accountSettings` (`finder/src/siteAccounts.js:50`), for the run's own person (`db.uid`).
  - Off: the `signIn` callback makes no account. It waits for the person to sign in in the window, as `waitForPerson`
    does in `run.js`, then returns **Needs you** after the wait.
- **accept_terms.** `accounts/src/config.js:17` becomes "true unless set to false". Update `config.example.json:15`
  and `README.md:162` to match.
- **Batch verification wait.**
  - Pass `deferVerificationLink: true` to `createAccount` when Gmail isn't connected, or after a Gmail search finds
    nothing.
  - Add a wait loop to `cli.js`, modelled on `waitForVerification` in `filler/workday/run.js:~134-180`. It retries
    `signInAgain` every 20 seconds, up to a limit (10 minutes by default; tests make it shorter, as `run.js` does with
    `signInWait`).
  - For a code box with no Gmail, watch the page until the code box is gone, then go on.
  - Write `state: 'waiting'` with the instruction to the status file, so the panel shows it.
  - Check that the panel's poll (`filler/panel/panel.js:~855-873`) and the server's status read
    (`server/server.py:899-927`) don't give up before the wait ends.
- **Sign in again without a hold.** In `cli.js`, a sign-in page that returns after verification must sign in with the
  saved password. It must not reach the "Email verification recovery already attempted" branch (`cli.js:~121`) and the
  `account_issue` hold (`cli.js:~190-197`). An account made in this run is known to be ours.
- **Mock Workday** (`smart-filler/mock/mock-workday.js`): it already has an unverified sign-in, a verify link
  (`/verify-test-account`) and a "check your email" page. Add a code-verification page and a count of sign-ups, so
  tests can show a second run made no new account.
- **Copies.** Change `accounts/src/signup.js` and `smart-filler/src/engine.js` first. Then run
  `node filler/workday/sync-engine.mjs`. Extend the drift check in `smart-filler/test/extension-workday.test.js:178` to
  cover the accounts copies.
- **Tests.** Update the existing tests that assert the old default: `finder/test/extCrawl.test.js:200,204` and
  `finder/test/siteAccounts.test.js:54` ("off by default"). This is a rule change the owner asked for, not a test being
  loosened.

## Acceptance criteria
- AC-1: **On for new people.** A person with nothing saved opens the dashboard's Smart Filler section and sees the box
  ticked. Smart Filler's account lookup for a Workday site answers "on", with their sign-in email.
- AC-2: **Existing people are switched on once.** After the update, a person whose saved settings say off sees the box
  ticked. When they untick it and press Save, it stays off after a restart and after any later reads.
- AC-3: **Off means off, in both kinds of run.** With the box unticked, on the mock Workday sign-in page, neither the
  extension nor a batch run makes an account (the mock counts 0 sign-ups). Both say to sign in yourself.
- AC-4: **The account is made, with default settings.** With default settings, no Gmail and no `accept_terms` in the
  config, a run on the mock Workday Create Account page does the following, in the extension and in a batch run:
  - fills the email, a new password and the terms box;
  - sends the form;
  - saves the account with its password (encrypted for a non-admin person).
- AC-5: **Link verification, then sign in.** On a mock site that wants the account verified:
  1. the run says to open the verification link the site emailed to that email;
  2. the test opens the mock's verify link about 30 seconds later;
  3. within 30 seconds of that, the run signs in by itself with the saved password and reaches Review.

  Nothing is submitted and the site isn't put on hold. This holds in the extension and in a batch run.
- AC-6: **Code verification.** On a mock site that shows a code box after sign-up:
  - **Extension:** the panel asks for the code, and once the test types it the run reaches Review.
  - **Batch run:** the message says to type the code into the Workday page in the Job Apply window. Once the test types
    it there and presses the button, the run reaches Review.
- AC-7: **Nobody verifies.** When no one verifies within the wait (shortened in the test), the run stops as **Needs
  you** with a message naming the site and the email to check. The account is still saved with its password and isn't
  on hold. A run after verifying signs in and reaches Review. In a batch, the next job then starts.
- AC-8: **Next visit signs in.** A second run on the same mock site signs in with the saved password and reaches
  Review. The mock still counts 1 sign-up.
- AC-9: **Sign-in page comes back.** After verifying, when the mock shows the sign-in page again later in the same
  run, the run signs in again and carries on. The site isn't put on hold.
- AC-10: **Terms only.** A marketing or newsletter box on the sign-up form is left unticked. These existing tests pass
  unchanged:
  - `accounts/test/signup.test.js` (terms box ticked only when accepting is on);
  - the AI checkbox tests.
- AC-11: **Passwords never shown.** In every run from AC-4 to AC-9, the password text doesn't appear in console output,
  the status file, the panel's messages, the run report or the audit events.
- AC-12: **Copies match.** A test fails if `filler/workday/accounts/signup.js` or `passwords.js` differs from
  `accounts/src/`. It passes on the finished change.
- AC-13: **The words match.** The dashboard text under the box, `docs/site-accounts.md` and the README's *Accounts on
  application sites* section all say:
  - on by default;
  - terms and privacy accepted, never marketing;
  - you open the verification email or type the code;
  - how to turn it off.

  None of them still says "off by default".
- AC-14: **One real Workday site** (the owner's approved exception). On one real Workday job, using the owner's
  settings:
  1. the account is made;
  2. the owner opens the verification email;
  3. the run signs back in and reaches Review;
  4. it stops there, with nothing submitted.

  The run's console output, with the email removed, is saved in `work/20261123-workday-account-creator/evidence/`, and
  the owner confirms it.
- AC-15: **All green.** These pass, apart from the failures already on main and named in `CLAUDE.md`:
  - the finder, accounts and Smart Filler test suites;
  - the filler match checks;
  - `npm run e2e` in `smart-filler/`;
  - the syntax check.

## Real-world check
- Real input to test with: the mock Workday site (`smart-filler/mock/mock-workday.js`), extended with a code step and a
  sign-up count. No saved real page in `smart-filler/test/fixtures/` covers Workday sign-up.
- End-to-end check: AC-3 to AC-9 run the real Smart Filler, as the extension and as a batch run, in a browser against
  the mock site, never submitting.
- Live check, before the PR (AC-14, owner approved 2026-11-23):
  - the builder runs `node smart-filler/src/cli.js fill <job URL>` without `--submit`, visible, on one real Workday
    job the owner picks;
  - the owner is at hand to open Workday's email;
  - the run must stop at Review, and Workday may keep the unfinished application as a draft in that account;
  - the builder doesn't read `private/` or `data/`, and the saved evidence has the email removed.

## Policies applied
No policy skills exist in `.claude/skills/`. The owner's rules in `CLAUDE.md` shaped this spec:
- never submit to a real site while testing (AC-14 is the owner's exception, and it stops at Review);
- don't change AI safety checks without asking (the checkbox check is unchanged, but it runs more often; see below);
- never read or commit `private/` or `data/`;
- fix the generic engine first;
- the extension stays plain JavaScript, and its copies match their sources.

## Flagged concerns
The owner answered each of these on 2026-11-23 ("Accept suggestions").
1. **Consent for people who never chose it.** On by default means accounts are made, and Workday terms and privacy
   notices accepted, in the name of people who never ticked the box. **Decided:** yes, on by default for everyone.
2. **People who already have it saved as off.** The app can't tell "turned off on purpose" from "pressed Save on other
   settings". **Decided:** everyone is switched on once. A later "off" sticks.
3. **Batch runs start obeying the switch.** Today batch runs make accounts whenever `private/config.json` has an
   email, whatever the box says. **Decided:** yes, unticking the box stops batch runs too.
4. **Waiting holds up a batch.** Batch runs do one job at a time, because they share one browser profile. A job
   waiting for verification holds the batch for up to 10 minutes. **Decided:** accepted. No running jobs side by side.
5. **The AI checkbox check runs for more people.** An AI decides only whether an unclear required checkbox is a terms
   consent, and declines marketing. With the switch on for everyone, it runs far more often. **Decided:** the rule
   stays exactly as it is. This item must not change it.
6. **`accept_terms` flips for batch runs.** **Decided:** when it isn't set in `private/config.json`, it counts as on.
   An explicit `false` still stops at terms boxes.
7. **Live check on a real site.** This breaks the "never test on a real site" rule, with the owner's approval. A real
   account is made in the owner's name, and an unfinished draft may stay in it. **Decided:** the owner picks one job
   from their queue when the builder is ready. The builder asks the owner then, and waits until the owner is free to
   open the verification email.

## Risk
High. It touches sign-in, passwords and consent, and it acts on real company sites in people's names. It changes a
default for every person, and it spans four parts: finder, accounts, Smart Filler and the extension. A default flipped
for everyone, and accounts already made on real sites, can't simply be undone.

It also shares files with `20261122-workday-fewer-stops`: `smart-filler/src/engine.js`, `filler/workday/engine/`,
`finder/src/ui.html` and `README.md`. The two shouldn't be built at the same time.

## Out of scope
- Reading verification emails or codes automatically. The Gmail reading batch runs already have stays as it is.
- Accounts on sites other than Workday.
- Password resets, "Forgot password", and recovering accounts the person made by hand.
- CAPTCHAs, which still stop for the person.
- Encrypting the admin's batch-run passwords (stored in plain text today; planned separately).
- The guest Workday test that already fails on main (`smart-filler/test/engine.test.js:71`).
