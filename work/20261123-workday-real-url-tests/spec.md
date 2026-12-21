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
  - smart-filler/test/acceptance-20261122-workday-fewer-stops.test.js
  - smart-filler/test/acceptance-20261123-workday-account-creator.test.js
  - smart-filler/test/acceptance-20261123-local-gateway.test.js
  - smart-filler/test/acceptance-20261123-looser-ai-answers.test.js
  - smart-filler/test/acceptance-20261123-yes-option-adds-claim.test.js
  - server/test_*.py (Workday cases only)
  - finder/test/ (Workday cases only)
  - accounts/test/ (Workday cases only)
  - .claude/agents/verifier.md
  - .claude/agents/test-writer.md
  - .claude/skills/build-item/SKILL.md
  - CLAUDE.md
  - README.md
---

# Spec: Workday is tested against real Workday URLs

> **Amended 2026-11-24 (owner):** your real account, stop at Review unless you submit, and no mock. See the last section, which wins where the two differ.

## Summary
Today Workday is only tested on a pretend Workday site on this computer and on four saved copies of real Workday pages.
Nothing checks the account creator on a real Workday site. After this change, every `npm test` run in Smart Filler tests
Workday on 2–3 real Workday job postings, with the owner's real details. The test makes an account with a test-only
email, reads Workday's verification email by itself, signs back
in, fills every page and submits the application. It keeps one account per site and reuses it next time. The pretend
Workday site and the saved Workday pages are retired, and the project rule "Never submit to a real site while testing"
is rewritten to allow this.

## Requirements
1. **Live Workday tests run inside `npm test`.** `cd smart-filler && npm test` runs the real-URL Workday tests along
   with the rest (owner's choice, *Flagged concerns* 3). `npm run test:workday-live` runs only the live ones.
2. **Live settings live outside the repo, `private/` and `data/`.** The live tests read one folder,
   `~/.jobapply-live/` (another folder can be given with the `JOBAPPLY_LIVE_DIR` environment variable). Being outside
   the repo, it is shared by every worktree, so the ledger in Requirement 7 sees every run. It holds:
   - `config.json`: the test-only email, and the owner's real name, phone and answers, which the owner types in
     themself (owner's choice, *Flagged concerns* 2). Nothing copies them from `private/` or the answer bank;
   - `gmail.json`: a read-only Gmail token for the test mailbox, in the same format as today's `private/gmail.json`;
   - `accounts.db`: the test accounts and the submissions ledger.

   If any of these is missing, the live tests open no site and fail with a message saying exactly what to add and where.
   They are not skipped. The live tests never read `private/` or `data/`, and never use the owner's main email, answer
   bank or resume.
3. **A fixed list of postings.** The committed file `smart-filler/test/live/postings.json` lists the 2–3 Workday job
   postings the builder picks (company, URL, date picked). Each URL must be on a `myworkdayjobs.com` host. The command
   refuses any URL that is not on that list. The owner approves the list before the first live run,
   because each listed posting gets a real application from the owner.
4. **Account made once, then reused.** On the first run for a site, the account creator makes an account with the
   test-only email and a new password, using the existing code (`accounts/src/signup.js`). The password is saved only in
   `accounts.db`. On later runs it signs in with the saved account and never makes a second one.
5. **Verification email read automatically.** When Workday sends a verification link or code, the test reads it from the
   test mailbox with the existing Gmail reader (`accounts/src/gmail.js`, which uses plain `fetch` and no library). It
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
    applications, only on the postings in `smart-filler/test/live/postings.json`, with the test-only email. Never submit
    to any other real site while testing." The list of allowed test targets is updated to match.
12. **Unchanged:** the Auto Submit rules in `server/server.py`, the AI safety checks, and the resume tailor. The live
    tests submit through Smart Filler's existing `submit` option, not through a batch.

## Design
Plain language: a separate test command reads a private test folder (test email, the owner's details, Gmail token, test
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
- AC-3: `smart-filler/test/live/postings.json` lists 2 to 4 postings (owner, 2026-12-20: "Allow 4 postings"), each on a `myworkdayjobs.com` host. When a test
  is given a URL not on the list, it refuses before opening it.
- AC-4: On the first live run for a posting, a Workday account is made with the test-only email, its verification email
  is read from the test mailbox, the run signs back in, and `--list` shows one account for that site.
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

## Real-world check
- Real input to test with: the 2–3 real Workday postings in `postings.json`.
- End-to-end check: `npm run test:workday-live`, run by the builder after the owner has made the test email and its
  Gmail token. It makes real accounts and submits real applications.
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
   `npm test` in Smart Filler therefore opens real Workday sites, needs the internet and the test mailbox, and can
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
7. **The test email is the owner's to make.** The builder cannot create the test email or its Gmail token. The owner
   makes the email, then signs in to make `gmail.json` (the same steps as today's Gmail setup in the README). Until then,
   only AC-1, AC-2, AC-3, AC-9, AC-10, AC-12 and AC-13 can be checked.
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

## Amendment 2026-11-24: rule wording already merged (PR #32)
Requirement 11 and AC-12 ask for the rewritten rule "word for word". The owner's wording was merged in PR #32 and is
the text to check: `CLAUDE.md` (Conventions) and `README.md` (Rules for working on this) say that tests may submit real
applications, that Smart Filler's live Workday tests use `smart-filler/test/live/postings.json` with the test-only email
and at most 3 submissions per run, and that real batches start only when the owner starts them. Where it differs from
the wording in Requirement 11 (the sentence "Never submit to any other real site while testing" was not kept), the
merged `CLAUDE.md` text wins. The builder does not rewrite these files again; AC-12 is checked against the merged text.
The owner's own chat words override the rule files (`CLAUDE.md`, 2026-11-24).

## Amendment 2026-11-24 (2): your real account, stop at Review, no mock (owner, chat)
The owner's words: "disable mock workday testing, all of them implement real ones with my real account do not submit
as long as I don't submit but let me do if I want to". The follow-up answers, also from chat: everything real; stop at
Review plus a flag; remove the mock site and the saved pages; run only through the live command.
**Where this section and the sections above disagree, this section wins.**

### Replaced requirements
- **R1 (replaced): the live tests are not part of `npm test`.** `cd smart-filler && npm test` runs no live test and opens
  no real site. Only `npm run test:workday-live` runs them. A builder whose change touches Workday filling
  (`smart-filler/src/`, `filler/workday/`, `accounts/`) runs it before opening the PR and quotes its summary.
- **R2 (replaced): your real account and details.** The live tests use what Job Apply itself uses:
  - the job-site email in `private/config.json` (`accounts.email`)
  - the Workday accounts already saved in Job Apply's database (`data/jobs.db`, `accounts` table, the admin user)
  - the answer bank, Standard answers and resume, through the running Job Apply server, as a real Workday run does
  - the read-only Gmail token in `private/gmail.json`

  There is no `~/.jobapply-live/` folder and no test-only email. The test *code* reads `private/` and `data/` when it
  runs. Agents still never open, copy, print or commit anything from `private/`. If something is missing (no
  `accounts.email`, no Gmail token, server not running), the live command opens no site and fails, saying what is
  missing and where.
- **R4 (replaced): account.** The live test signs in with the account Job Apply already saved for that company's site. If
  there is none, the account creator makes one with your job-site email and saves it in Job Apply's database, exactly
  as a real Smart Filler run does. Never a second account for the same site.
- **R5 (replaced): verification email.** Read from your real mailbox with the existing read-only Gmail reader, waiting up to
  5 minutes, with the same failure message.
- **R6 (replaced): fill and stop at Review.** The test fills every page with your real answers and stops on Review. The code
  never clicks Submit. The Chrome window stays open on Review so you can check it, then click Submit yourself or close
  it. The test passes when Review is reached with nothing blocking it.
- **R7 (replaced): submit only with your flag.** `npm run test:workday-live -- --submit` submits. Before each submission
  it shows the company and posting in the terminal and waits for you to type `submit`. Anything else skips that one.
  A run with `--submit` still submits each posting at most once (the ledger) and at most 3 per run. **Agents never pass
  `--submit`.** The ledger (company, URL, date, confirmation text) lives in its own table in `data/`, never in
  `private/`, and is never committed.
- **R10 (widened): every mock Workday test and every saved Workday page goes.**
  - Removed: `smart-filler/mock/mock-workday.js`, the mock part of `smart-filler/e2e/server.mjs` (and `npm run e2e` if
    nothing else is left in it), and the five saved Workday pages in `smart-filler/test/fixtures/` (`alkami-ethnicity`,
    `collegeboard-salary`, `looser-gender`, `slate-disability`, `wex-skills-field-of-study`).
    `greenhouse-yes-options.json` is not Workday and stays.
  - The checks of every test that used them move into the live suite: `engine.test.js`, `choices.test.js`,
    `extension-workday.test.js`, `extension-panel-workday.test.js`, `fixtures.test.js`, and the locked acceptance
    tests of finished items: `acceptance-20261122-workday-fewer-stops`, `acceptance-20261123-workday-account-creator`,
    `acceptance-20261123-local-gateway`, `acceptance-20261123-looser-ai-answers`, `acceptance-20261123-yes-option-adds-claim`.
  - README.md's own mentions of the mock (`npm run e2e` "on a mock site" under *Page-by-page filler*, and the Tests
    section) are updated in the same PR that removes it.
  - A check that only made sense on the mock (for example "the mock counted zero submissions") is replaced by the live
    equivalent ("Submit was never clicked"). Each moved or dropped check is listed in the build PR.
- **R11 (replaced): the rule.** `CLAUDE.md` and `README.md` say: live Workday tests fill real postings with the owner's real
  account and stop at Review; they submit only when the owner runs them with `--submit` and types `submit`; agents never
  pass `--submit`; they run only through `npm run test:workday-live`; there are no mock Workday tests. This docs PR
  writes that text. The builder checks it and doesn't rewrite it.

### Replaced acceptance criteria
- AC-1 (replaced): with `accounts.email` missing from `private/config.json`, the Gmail token missing, or the server not
  running, `npm run test:workday-live` opens no website and fails, naming what is missing.
- AC-2 (replaced): `cd smart-filler && npm test` contacts no real site (no live test runs). `npm run test:workday-live`
  contacts only the listed postings, Gmail and the local Job Apply server.
- AC-4 (replaced): on a posting whose site has no saved account, one is made with the job-site email from
  `private/config.json`, its verification email is read, and it appears once in Job Apply's accounts list.
- AC-5 (unchanged in kind): a second run signs in with the saved account; still one account per site.
- AC-6 (replaced): without `--submit`, every posting is filled to Review, Submit is never clicked (checked from the run's
  own record of every click), and the window is left open on Review.
- AC-7 (replaced): with `--submit`, a posting is submitted only after `submit` is typed at its prompt; any other answer
  skips it. A posting already in the ledger is not submitted again, and one run submits at most 3.
- AC-10 (replaced): no live test file, and nothing it prints or logs, shows a password, an answer bank entry or anything
  else from `private/`. The live command reads `private/` and `data/` only through Job Apply's existing loaders.
- AC-11 (widened): the mock site and the five saved Workday pages are gone. `npm test` has no test that imports
  `mock-workday.js` or reads a removed fixture, and every check listed in R10 runs in the live suite or is listed as
  replaced in the build PR.
- AC-12 (replaced): `CLAUDE.md` and `README.md` state the rule in R11.
- AC-3, AC-8, AC-9 and AC-13 are unchanged.

### Flagged concerns for this amendment
A. **Rules this overrides (owner's chat words, 2026-11-24):**
   - CLAUDE.md "Tests may submit real applications … with the test-only email, at most 3 submissions per run" (PR #32).
   - CLAUDE.md "`private/` stays off limits": the test code now reads `private/config.json` and `private/gmail.json`.
     Agents still don't open them.
   - CLAUDE.md "Never delete, skip or loosen a test": the mock and saved-page tests are removed, including five locked
     acceptance tests of finished items. Their checks move to the live suite.
   - This spec's own R2, R6, R7 and concerns 1–3.
B. **Locked tests change.** The acceptance tests locked in commit `45552b7` check the old plan (settings folder, live
   tests in `npm test`, submitting, never reading `private/`): `ac1`, `ac2`, `ac6`, `ac7`, both `ac10`, `ac11` and both
   `ac12`. Each change needs the owner's OK and an `Owner-approved test change:` line in `verification.md`.
C. **What runs on real sites now.** Each live run fills real applications in your name, with your real answers. That
   means AI spending against your limit, possible new accounts on the listed companies' sites with your email, and
   verification emails in your inbox. Drafts may stay in those Workday accounts. Nothing is sent without `--submit`
   and your typed `submit`.
D. **Ordinary `npm test` loses all Workday coverage.** Workday code is then checked only by the live command, which
   needs the internet, the server, your account and open postings. A closed posting or a CAPTCHA makes it fail, and the
   builder then needs a new posting (with your OK, R3).
E. **Other specs that rely on the mock or the saved pages:**
   - `20261124-injection-skip-invent-answers` (its *Real-world check* uses `smart-filler/e2e/server.mjs`)
   - `20261123-e2e-checks-stale` (AC-1 is `npm run e2e`)
   - `20261123-posting-text-reads-as-submitted` (mock Workday site)

   Their Workday checks become `npm run test:workday-live` runs that stop at Review. Each one needs a one-line
   amendment before it is built. The extension's own mock forms (`filler/test-harness/`) are not Workday and stay.
F. **The builder's open question about the database is answered.** The ledger and accounts use Job Apply's real
   database, where the admin exists, so the "No admin yet" blocker in the plan's *Progress* goes away.

## Amendment 2026-11-24 (3): delete every fake Workday test; real tests only (owner, chat)
The owner's words: "I want to get rid of all mock/fake tests. Let's say you change something on workday such as how
filler detects or talks to ai. delete any workday related test cases run this change against non real fake/mock tests."
**This section wins over R10, AC-11 and Amendment (2)'s R10.**

- **R10 (replaced): delete, don't move.** Every test case that checks Workday behaviour with anything fake is deleted:
  the mock Workday site, saved Workday pages, a fake AI, or a made-up Workday page or form. This covers Workday filling,
  field detection, talking to the AI, accounts and sign-in, and the extension's hand-off to Smart Filler. In a file that
  also tests other things (for example `server/test_server.py` or `finder/test/*`), only the Workday cases go. The other
  cases stay. Files left with no test are deleted. The mock site, `npm run e2e`'s Workday part and the five saved
  Workday pages are deleted. Their checks are **not** moved to the live suite.
- **The only Workday tests are live tests:** real postings from `postings.json`, your real account, the **real AI**
  through the running server, stopping at Review (Amendment 2, R6 and R7).
- **Who runs them:** for any change that touches Workday behaviour, the builder runs `npm run test:workday-live` before
  asking the verifier, and the verifier runs it again and cites its tests. If it can't run (server down, posting
  closed, CAPTCHA), the criterion is UNVERIFIED, never PASS. The test-writer writes a Workday criterion's tests only
  in `smart-filler/test/live/`, using the real AI.
- **The list of deleted cases goes in the build PR**, file by file with each test's name, so you can see what went.
- AC-11 (replaced): no test outside `smart-filler/test/live/` exercises Workday behaviour with a mock site, saved page,
  fake AI or made-up Workday page. `smart-filler/mock/`, the five saved Workday pages and `npm run e2e`'s Workday part are
  gone. The build PR lists every deleted test case.
- AC-14 (new): `CLAUDE.md` *Commands*, `.claude/agents/verifier.md`, `.claude/agents/test-writer.md` and
  `.claude/skills/build-item/SKILL.md` say to run `npm run test:workday-live` for any Workday change.

### Flagged concerns
G. **Workday checks are lost, not moved.** About 30 test files on main mention Workday. Cases for errors a real site can't
   be made to show on demand (a rejected code, a sign-in error, a CAPTCHA, a broken page) will no longer be tested at all.
H. **Every Workday test run uses the real AI** and counts against your spending limit.
I. **The rule "Never delete, skip or loosen a test"** is overridden for these Workday cases by your words above.
   The locked acceptance tests of finished items that test Workday are deleted too.
J. **Other specs.** `20261123-e2e-checks-stale` now only needs to fix the extension's batch check
   (`filler/test-harness/e2e-batch.js`); its Smart Filler half goes away. `20261124-injection-skip-invent-answers` and
   `20261123-posting-text-reads-as-submitted` must check their Workday behaviour with the live command.

### Flagged concerns added by the build (owner decisions relayed 2026-11-26)
K. **AC-6 fails for Highmark Health only, accepted as a known failure** (owner: "Accept as known failure"). The
   live runs reach Review on Alkami and Green Dot every time. Highmark stops first at "School or University" (Workday's
   list has no match for the saved school), then at sign-in (Workday's click layer ignores the filler's click; a
   person's click works). Tracked as bug `20261127-workday-highmark-signin-school`.
L. **The AC-6 "window open" check reads the run record** (owner: "Read the record"): it checks the `windowOpen`
   value the run wrote, not that the filler is still running, so the proof can be re-checked after the window closes.
   An owner-approved change to a locked test.

