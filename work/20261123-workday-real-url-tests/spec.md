---
id: 20261123-workday-real-url-tests
risk: high
areas:
  - smart-filler/test/live/
  - smart-filler/test/acceptance-20261123-workday-real-url-tests.test.js
  - smart-filler/package.json
  - smart-filler/mock/mock-workday.js
  - smart-filler/e2e/server.mjs
  - smart-filler/test/engine.test.js
  - smart-filler/test/choices.test.js
  - smart-filler/test/extension-workday.test.js
  - smart-filler/test/extension-panel-workday.test.js
  - smart-filler/test/fixtures.test.js
  - smart-filler/test/fixtures/
  - accounts/src/config.js
  - accounts/src/gmail.js
  - accounts/src/store.js
  - .gitignore
  - CLAUDE.md
  - README.md
---

# Spec: Workday is tested against real Workday URLs

## Summary
Today Workday is only tested on a pretend Workday site on this computer and on four saved copies of real Workday pages.
Nothing checks the account creator on a real Workday site. After this change, every `npm test` run in Smart Filler tests
Workday on 2–3 real Workday job postings, with the owner's real details. The test makes an account with the owner's own
Gmail address, reads Workday's verification email by itself, signs back
in, fills every page and submits the application. It keeps one account per site and reuses it next time. The pretend
Workday site and the saved Workday pages are retired, and the project rule "Never submit to a real site while testing"
is rewritten to allow this.

## Requirements
1. **Live Workday tests run inside `npm test`.** `cd smart-filler && npm test` runs the real-URL Workday tests along
   with the rest (owner's choice, *Flagged concerns* 3). `npm run test:workday-live` runs only the live ones.
2. **Live settings live outside the repo, `private/` and `data/`.** The live tests read one folder,
   `~/.jobapply-live/` (another folder can be given with the `JOBAPPLY_LIVE_DIR` environment variable). Being outside
   the repo, it is shared by every worktree, so the ledger in Requirement 7 sees every run. It holds:
   - `config.json`: the owner's own Gmail address (owner's choice, *Flagged concerns* 7), and the owner's real name, phone and answers, which the owner types in
     themself (owner's choice, *Flagged concerns* 2). Nothing copies them from `private/` or the answer bank;
   - `gmail.json`: a read-only Gmail token for the owner's Gmail, in the same format as today's `private/gmail.json`.
     The owner copies it there themself (or makes a new one with the README's Gmail setup); no code copies it from
     `private/`;
   - `accounts.db`: the test accounts and the submissions ledger.

   If any of these is missing, the live tests open no site and fail with a message saying exactly what to add and where.
   They are not skipped. The live tests never read `private/` or `data/`, and never use the owner's answer bank or
   resume.
3. **A fixed list of postings.** The committed file `smart-filler/test/live/postings.json` lists the 2–3 Workday job
   postings the builder picks (company, URL, date picked). Each URL must be on a `myworkdayjobs.com` host. The command
   refuses any URL that is not on that list. The owner approves the list before the first live run,
   because each listed posting gets a real application from the owner.
4. **Account made once, then reused.** On the first run for a site, the account creator makes an account with the
   owner's Gmail address and a new password, using the existing code (`accounts/src/signup.js`). The password is saved only in
   `accounts.db`. On later runs it signs in with the saved account and never makes a second one.
5. **Verification email read automatically.** When Workday sends a verification link or code, the test reads it from the
   owner's Gmail with the existing Gmail reader (`accounts/src/gmail.js`, which uses plain `fetch` and no library). It
   waits up to 5 minutes, then fails that site with "No verification email from <site> to <email> after 5 minutes".
6. **Fills and submits.** The test fills every page with the details in `config.json` and submits. It passes only when the
   site shows Workday's own confirmation that the application was received.
7. **Never twice to the same posting.** Every submission is written to the ledger (company, URL, email, date,
   confirmation text). A posting already in the ledger is filled up to Review and stopped there, not submitted again.
   One run submits at most 3 applications.
8. **CAPTCHAs stop the site, never solved.** If the existing CAPTCHA check (`smart-filler/src/page.js`) sees a CAPTCHA,
   that site fails with "CAPTCHA at <site> — not solved by design", and the run goes on to the next site.
9. **Accounts listed.** `npm run test:workday-live -- --list` prints every test account and submission (company, site,
   email, date made, submitted yes or no). It never prints a password.
10. **Mock and saved Workday pages retired.** `smart-filler/mock/mock-workday.js`, the mock part of
    `smart-filler/e2e/server.mjs`, and the saved Workday pages in `smart-filler/test/fixtures/` are removed. The tests
    that used them (`engine.test.js`, `choices.test.js`, `extension-workday.test.js`,
    `extension-panel-workday.test.js`, `fixtures.test.js`) are moved into the live suite and run against the listed
    postings. Their checks are kept in kind (for example "the ethnicity question is found with its choices"), but exact
    counts that a live site may change are loosened only where the owner approves in the build PR (*Flagged concerns* 5).
11. **The rule is rewritten.** In `CLAUDE.md` (Conventions) and `README.md` (Rules for working on this, and Tests), the
    rule becomes: "Smart Filler's `npm test` tests real Workday job postings. It may make accounts and submit
    applications, only on the postings in `smart-filler/test/live/postings.json`, with the owner's Gmail address. Never submit
    to any other real site while testing." The list of allowed test targets is updated to match.
12. **Unchanged:** the Auto Submit rules in `server/server.py`, the AI safety checks, and the resume tailor. The live
    tests submit through Smart Filler's existing `submit` option, not through a batch.

## Design
Plain language: a separate test command reads a private test folder (the owner's Gmail address and details, Gmail token, test
accounts). For each listed posting it opens the real site in a Playwright browser, makes or reuses the account, reads
the verification email, fills the pages and submits, then writes what happened to the ledger.

Technical approach:
- New folder `smart-filler/test/live/`: `postings.json` (committed), a small runner, and the moved Workday tests as
  `*.live.test.js`. `npm test` runs `test/` and `test/live/`; `npm run test:workday-live` runs `test/live/` only. The
  settings folder is `~/.jobapply-live/` or `JOBAPPLY_LIVE_DIR`.
- `accounts/src/config.js` gains a way to pass the config folder in, so the live tests point it at
  `~/.jobapply-live/` instead of `private/`. No other caller changes.
- `accounts/src/store.js` is opened on `accounts.db` in the settings folder with the existing `db/schema.sql` `accounts` table, plus a
  `live_submissions` table defined in the live folder only (not in `db/schema.sql`).
- Submission uses `fillApplication` with `submit: true`, as `smart-filler/src/cli.js` does with `--submit`. The ledger
  check happens before `submit: true` is passed; a posting already in the ledger runs with `submit: false`.
- Hosts are checked against `postings.json` and `*.myworkdayjobs.com` before the browser opens a page.

## Acceptance criteria
- AC-1: When I run `npm test` in `smart-filler/` with the settings folder missing, the live tests open no website and
  fail, telling me which files to add and where. (Checkable offline.)
- AC-2: When I run `npm test` in `smart-filler/` with the settings folder in place, the live Workday tests run in it,
  and the only real sites contacted are the postings in `postings.json` and Gmail.
- AC-3: `smart-filler/test/live/postings.json` lists 2 or 3 postings, each on a `myworkdayjobs.com` host. When a test
  is given a URL not on the list, it refuses before opening it.
- AC-4: On the first live run for a posting, a Workday account is made with the owner's Gmail address, its verification
  email is read from the owner's Gmail, the run signs back in, and `--list` shows one account for that site.
- AC-5: On a second live run, the run signs in with the saved account and `--list` still shows exactly one account per
  site.
- AC-6: When a posting has not been submitted before, the run submits it, the test passes only after Workday's
  confirmation appears, and `--list` shows it as submitted with the date.
- AC-7: When a posting is already in the ledger, the run stops at Review and does not submit it again. One run submits
  at most 3 applications.
- AC-8: When a CAPTCHA appears, that posting fails with "CAPTCHA at <site> — not solved by design" and the other
  postings still run.
- AC-9: `--list` never prints a password. No password appears in any test output or log.
- AC-10: No live test file reads `private/` or `data/`; the application details come only from `config.json` in the
  settings folder (a search of `smart-filler/test/live/` for those paths finds
  none), and running with those folders absent still works.
- AC-11: `smart-filler/mock/mock-workday.js` and the saved Workday pages are gone, and the checks of the five tests
  that used them run in the live suite.
- AC-12: `CLAUDE.md` and `README.md` state the rewritten rule from Requirement 11, word for word.
- AC-13: `server/server.py`'s Auto Submit rules and the AI safety checks are unchanged (their diff is empty).
- AC-14: When the owner already has an account on a listed site that the tests did not make, that posting fails with
  "Account already exists for <site> — not made by the tests", and no password reset is started.
- AC-15: The test output and logs contain no email other than Workday verification emails from the listed sites.

## Real-world check
- Real input to test with: the 2–3 real Workday postings in `postings.json`.
- End-to-end check: `npm run test:workday-live`, run by the builder after the owner has put their Gmail address and
  Gmail token in the settings folder. It makes real accounts and submits real applications.
- Live check after merge: every `npm test` run in Smart Filler. No schedule unless the owner asks.

## Policies applied
None. There are no policy skills in `.claude/skills/`. The rules in `CLAUDE.md` shaped this spec, and Requirement 11
changes one of them at the owner's request.

## Flagged concerns
1. **Real applications are submitted to real employers by tests (owner decided).** The owner chose "Allow submitting"
   and confirmed "Yes, allow submitting" on 2026-11-23. Every live run can send up to 3 real applications that the
   owner does not mean. Employers' recruiters will read them, and Workday may block the email or the computer. This
   cannot be undone. The spec limits it (fixed list, once per posting, 3 per run, separate command), but does not
   remove it.
2. **The owner's real details go in the applications (owner decided).** The owner chose "My real details" on
   2026-11-23. Each live run sends real applications from the owner to companies the builder picked. The owner types
   the details into `config.json` in the settings folder themself, so no code reads `private/` or invents an answer.
   The owner must approve `postings.json` before the first run, and should pick postings they would be glad to hear
   back from.
3. **Live tests run inside `npm test` (owner decided).** The owner chose "Inside npm test". Every builder's routine
   `npm test` in Smart Filler therefore opens real Workday sites, needs the internet and the owner's Gmail, and can
   submit real applications (once per posting, then it stops at Review). Without the settings folder, `npm test`
   fails. The healthy output in `CLAUDE.md` (`ℹ fail 0`) then holds only on a computer with the settings folder.
   Tests on real sites will also fail when a site is slow, changes, closes a posting or shows a CAPTCHA, so `npm test`
   will be less reliable than today.
4. **Rule rewrite in `CLAUDE.md` (owner approval needed).** `CLAUDE.md` is protected. The owner must approve the edit
   in Requirement 11 when the builder makes it. The healthy test output for Smart Filler in `CLAUDE.md` also changes.
5. **Retiring the mock and saved pages deletes tests (owner decided, but it conflicts with a rule).** `CLAUDE.md` says
   never delete, skip or loosen a test. The owner chose "replace". The spec moves those checks into the live suite
   instead of deleting them, but a live site can change, so some exact checks may have to be loosened. Each one is
   listed in the build PR for the owner's approval. Live tests will also fail when a posting closes, and the builder
   will then need a new posting.
6. **CAPTCHA and scheduling defaults (owner may change).** This spec picks: a CAPTCHA fails that posting, and live tests
   run only when someone starts them. Say if you want something else.
7. **The owner's own Gmail is used, not a test-only email (owner decided).** The owner said "just use my gmail" on
   2026-11-23. Consequences:
   - test accounts and real accounts share one address, and Workday's emails from tests land in the owner's inbox;
   - if the owner already has an account on a listed company's Workday site, the test has no password for it. The
     test then fails that posting with "Account already exists for <site> — not made by the tests", and the builder
     picks another posting. It never resets the password;
   - a block or rate limit from Workday would hit the address the owner uses for real applications;
   - the test reads the owner's whole inbox with the existing read-only token. It only looks for messages from the
     listed Workday sites, and never prints, saves or logs any other message.

   The owner puts the address and a Gmail token into the settings folder. Until then, only AC-1, AC-3, AC-9, AC-10,
   AC-12 and AC-13 can be checked.
8. **Workday's terms are accepted in the owner's name** on each listed employer's site.

## Risk
High: tests send real applications, make real accounts and accept terms on real employers' sites. None of that can be
undone from this code. It also changes a project rule in `CLAUDE.md`, removes existing tests, and touches the account
creator's config and store.

## Out of scope
- Real-URL tests for Greenhouse, Lever or Ashby.
- Solving CAPTCHAs.
- Deleting accounts on employers' sites. `--list` shows them; the owner deletes them by hand.
- Changing the Auto Submit rules, the AI safety checks or the resume tailor.
- Running live tests on a schedule (they run whenever `npm test` runs).
