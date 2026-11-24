---
id: 20261123-workday-account-creator
---

# Plan: Workday accounts are made and signed back into by themselves, on for everyone

## Approach
In plain language: the dashboard box "Let Smart Filler create and sign in to job-site accounts for me" becomes ticked
for everyone, once, and both kinds of Workday run obey it. The extension's Smart Filler already makes the account,
waits while you open the link or type the code, and signs back in; its code barely changes. The batch run "in its own
window" (`smart-filler/src/cli.js`) is where the work is: it learns to obey the box, to accept terms unless the config
says `false`, and to wait for you the way the extension does: every 20 seconds it tries to sign in with the saved
password, for up to 10 minutes, then stops as Needs you, with the account and password kept. An account it made or
signed in to in this run is never put on hold.

Technical detail:
- **Default and one-time switch-on** (`finder/src/extCrawl.js`). `FILLER_DEFAULTS.siteAccounts` becomes `true`. The
  stored `smart_filler` settings JSON gets a marker, `siteAccountsOn: 1`. `readFillerSettings(my)`: when the person has
  a saved row without the marker, it sets `siteAccounts: true` and the marker in that row and writes it back, once.
  `saveFillerSettings` always writes the marker, so an "off" saved from now on sticks. The marker is never returned:
  the settings object keeps exactly the keys it has today.
- **Terms in batch runs** (`accounts/src/config.js`). `acceptTerms` is `a.accept_terms !== false`. Because the account
  creator's own command (`node accounts/src/cli.js create`) reads the same config, it also accepts terms by default now.
  `config.example.json` shows `"accept_terms": true`.
- **Batch runs obey the switch** (`smart-filler/src/cli.js`). The run reads its person's settings with
  `readFillerSettings(db)` and `accountSettings(db, settings).enabled` (the person is `JOB_APPLY_USER`, else the admin,
  as today). Off: the sign-in callback makes no account and does not use a saved password either (the same as the
  extension, where the server hands out no password when off). It waits for the person to sign in in the window
  (password boxes gone), then goes on, or after the wait stops as Needs you.
- **Whose account, where kept** (batch runs). The admin, as today: `accounts.email` from `private/config.json`, the
  plain `accounts.password` column, and Gmail when connected. Anyone else: their own job-site email (the dashboard's,
  else their sign-in email) and the password sealed in `accounts.secret` with the site-accounts key, exactly as the
  extension stores it (`siteAccount` / `saveSiteAccount` in `finder/src/siteAccounts.js`), and no Gmail (the connected
  Gmail is the admin's). The key is `private/site-accounts.key` under the folder above the config file's folder, which
  for the app is the project's own `private/site-accounts.key`. This is a small adapter inside `cli.js`:
  `{ email, gmail, find(siteKey), save(fields) }`.
- **The batch wait** (`cli.js`, modelled on `waitForVerification` in `filler/workday/run.js`). Three closures inside
  `fill()`, each writing `state: 'waiting'` and its instruction to the status file (so the panel shows it) and printing
  it once:
  - `waitForPerson(text)`: polls every 2 s until no visible password box is left.
  - `waitForLink(siteKey, email, password, signInUrl)`: every 20 s (or sooner if the wait is shorter) it reopens the
    sign-in page the first time, then calls the engine's existing `signInAgain(page, email, password, audit, origin)`.
    Signed in: saves `verified` and goes on. Refused for a reason other than "verify first": reopens the job and lets
    the engine carry on (`{ resume: true }`), as `run.js` does. Out of time: Needs you.
  - `waitForCode(siteKey, email)`: polls every 2 s until the code box is gone (the person typed the code and pressed the
    button in the Job Apply window), then goes on; the engine signs in with the saved password if the site asks.
  - All three end when the window is closed, and wait `--sign-in-wait-ms` (default 10 minutes).
- **The batch sign-in callback, step by step** (`cli.js`):
  1. Switched off: `waitForPerson`.
  2. A saved password: sign in with it. Signed in: `verified`. The site wants the account verified (`r.verify`, the
     engine's `VERIFY_FIRST`, or the existing `needsEmailVerification` check, unchanged): Gmail first when the admin has
     it connected and it hasn't been tried for this site in this run (today's code: open the link, reopen the job). If
     Gmail isn't connected, or finds no email, or the site still wants it verified after the link: `waitForLink` once
     per site per run, then Needs you ("Confirm the account with the link <site> emailed to <email>, then fill this job
     again."). Other refusals: today's code (`exists`, `LIKELY_EXISTS`, the AI navigation recovery and the hold).
  3. No saved password: `createAccount` with `acceptTerms: config.acceptTerms`, `deferVerificationLink: !gmail`, and the
     Gmail reader only when Gmail is connected. Then:
     - a code box is still on the page and a password was kept: save `verification_pending`, `waitForCode`;
     - `verification_pending`, or Gmail found no email (`NO_EMAIL`), with a password kept: save `verification_pending`,
       `waitForLink` (starting from the sign-in page the sign-up was on);
     - otherwise as today.
  4. A site whose account this run made (and the site took it: `verified`, `created`, a code box or a "check your email"
     page) or signed in to is "ours": its sign-in failures never go to the AI recovery or the `account_issue` hold. They
     stop as Needs you with the reason. A sign-up that only went back to Sign In isn't "ours": that is the case where the
     email most likely had an account already (`LIKELY_EXISTS`, unchanged).
- **`accounts/src/signup.js`**: two small exports, `codeAsked(page)` and `NO_EMAIL`, then
  `node filler/workday/sync-engine.mjs` copies it into `filler/workday/accounts/`. No change to how it fills or which
  boxes it ticks.
- **Mock Workday** (`smart-filler/mock/mock-workday.js`): a code-verification path, a stand-in for the person typing in
  the Job Apply window, and a once-only "signed out" on step 2. See *Interface*.
- **No change** to `smart-filler/src/engine.js`, `filler/workday/engine/`, `server/server.py` or `filler/panel/panel.js`.
  The engine already exports `signInAgain`, `signInWith` and `VERIFY_FIRST`. The server's status read and the panel's
  poll wait until the run says it's done, with no time limit, and the panel's Auto-mode job clock is not used for Workday
  jobs (`job.filler === 'smart'`). The extension (`filler/workday/run.js`) already makes the account, waits for a link
  every 20 s for 10 minutes, asks for a code in the panel, and signs back in; it changes only if a locked test shows a
  gap.
- **Words**: the dashboard text under the box, `docs/site-accounts.md`, and the README's *Accounts on application sites*
  section (and its `accept_terms` line further down) say: on by default; terms and privacy accepted, never marketing;
  you open the verification email or type the code; untick the box and press Save to turn it off.

## Interface
For the test-writer. Tests go in `finder/test/acceptance-20261123-workday-account-creator.test.js`,
`accounts/test/acceptance-20261123-workday-account-creator.test.js` and
`smart-filler/test/acceptance-20261123-workday-account-creator.test.js`.

**Settings** (`finder/src/extCrawl.js`, `finder/src/siteAccounts.js`):
- `FILLER_DEFAULTS.siteAccounts === true`.
- `readFillerSettings(my) -> { resumeMode, tailorTimeout, threshold, autoRun, displayResumePath, useAi, autoDelay, siteAccounts, accountEmail }`.
  The same keys as today. A person with no saved row gets `siteAccounts: true`. A person whose saved row predates this
  change (no `siteAccountsOn` in the stored JSON) gets `siteAccounts: true`, and the row is rewritten once with
  `siteAccounts: true, siteAccountsOn: 1`.
- `saveFillerSettings(my, body)`: as today; the stored JSON always includes `siteAccountsOn: 1`, so a saved
  `siteAccounts: false` stays false on every later read.
- Unchanged: `accountSettings(my, settings) -> { enabled, email }`, `siteAccount(...)`, `saveSiteAccount(...)`, and the
  routes `GET /api/filler-settings`, `GET /ext/crawl/settings`, `GET /ext/accounts/site?site=`, `POST /ext/accounts/save`.
- The dashboard box is `#f-siteAccounts` in `finder/src/ui.html`; its text is the `<p class="muted">` right after the
  email box.
- Existing tests that assert the old default and must change with the rule (the owner's decision, not a loosening):
  `finder/test/extCrawl.test.js:200,204` (`siteAccounts: false` becomes `true`) and `finder/test/siteAccounts.test.js:54`
  ("off by default": becomes "off when the person saved it off").

**Config** (`accounts/src/config.js`):
- `loadConfig(path) -> { email, acceptTerms, profileDir, gmailFile, dbPath, experiencePath, keyRoot }`.
  `acceptTerms` is `true` when `accounts.accept_terms` is missing or anything but `false`; `false` only for an explicit
  `false`. `keyRoot` is the folder above the config file's folder: the batch run reads
  `<keyRoot>/private/site-accounts.key` for people other than the admin. A test that runs a non-admin batch puts its
  config at `<temp>/private/config.json`, so the key is made at `<temp>/private/site-accounts.key`.

**Account creator** (`accounts/src/signup.js`, copied to `filler/workday/accounts/signup.js`):
- `codeAsked(page) -> Promise<boolean>`: the page shows a box for an emailed code (the existing `isCode` rule).
- `NO_EMAIL`: the reason `createAccount` gives when Gmail found no verification email in time (today's text, "No
  verification email arrived in time.").
- `createAccount(...)`: unchanged signature and outcomes.
- The drift check (AC-12) compares `ACCOUNTS` (`signup.js`, `passwords.js`) between `ACCOUNTS_FROM` and `ACCOUNTS_TO`,
  all exported by `filler/workday/sync-engine.mjs`.

**Batch run** (`node smart-filler/src/cli.js fill <url> --headless --no-ai --status-file <f> --server <stand-in>`):
- New option `--sign-in-wait-ms <n>`, default `600000` (10 minutes): how long it waits for the person (signing in by
  hand, opening the link, typing the code). Sign-in is retried every 20 s, or at the end of the wait if that is sooner.
- The person: `JOB_APPLY_USER` (id or email), else the admin. The switch: their `smart_filler` settings (set them with
  `saveFillerSettings` on a handle from `openTestDb` / `forUser`). Config: `JOB_APPLY_CONFIG`.
- The admin's account: the row for `accounts.email` in `accounts`, password in the `password` column. Anyone else's:
  the row for their job-site email, `password` NULL, the sealed password in `secret`.
- While waiting, the status file holds `state: 'waiting'` and the message below; when the run ends, `state: 'done'`
  with `status` and `reason`. `<site>` is the host (`127.0.0.1` on the mock), `<email>` the account's email.
  - Off: message `Sign in or create your account on this site in the Job Apply Chrome window. Smart Filler goes on by
    itself once you're in. Or let Smart Filler do it: in the dashboard's Smart Filler section tick "Let Smart Filler
    create and sign in to job-site accounts for me" and press Save.` After the wait: `status: 'needs_human'`, reason
    `Sign in to this site in the Job Apply Chrome window, then fill this job again.`
  - Link: message `Open the verification link <site> emailed to <email>. Smart Filler signs in by itself once it's
    verified.` After the wait: `needs_human`, reason `Nobody verified the account in time: open the verification link
    <site> emailed to <email>, then fill this job again. The account and its password are saved.`
  - Code: message `Type the code <site> emailed to <email> into the Workday page in the Job Apply Chrome window, then
    press its button. Smart Filler goes on by itself.` After the wait: `needs_human`, reason `Nobody typed the code
    <site> emailed to <email> in time: sign in to <site> and enter the code it emails, then fill this job again. The
    account and its password are saved.`
- Account status saved: `verification_pending` (with the password) while waiting and after a wait runs out; `verified`
  after signing in. Never `account_issue` for an account this run made or signed in to.
- The run's files: stdout (the `Report: <file>` and `Audit timeline: <file>` lines name the report JSON and the audit
  JSONL), the status file. None of them contains the password.

**Extension** (`filler/workday/run.js`, unchanged interface): `fillWorkday({ ..., signInWait, ask })`. Link: `ask({ kind:
'done', text: 'Open the verification link <site> emailed to <email>. ...' })`; code: `ask({ kind: 'code', text: '<site>
emailed a code to <email>. Type it here.' })` resolved with `{ code }`; nobody verifies: `status: 'needs_human'`,
reason `Confirm the account with the link <site> emailed to <email>, then press Fill again.`

**Mock Workday** (`startMock() -> { server, log, base }`):
- Existing: `log.signups` (an array of `{ e, p }`, `undefined` until the first sign-up), `log.signins`, `log.submitted`,
  `log.verified`; `/job-wdaccount` (no verification), `/job-wdaccount-email` → `/wdaccount-email` (link: sign-in says
  "Verify your account before you sign in…" until `GET /verify-test-account`), `/check-test-email`.
- New, code: `/job-wdaccount-code` → Apply Manually → `/wdaccount-code`, a Workday Create Account page. After Create
  Account it goes to `/enter-code`: a "Verification Code" box and a "Verify" button. The right code is `log.code`
  (`'246810'`): it sets `log.verified = true` and goes back to `/wdaccount-code`, where Sign In now works (before, it
  shows "Verify your account before you sign in…"). A wrong code shows an error and stays.
- New, the person typing in the Job Apply window: `GET /person-types-code?code=<code>`. Within about a second, an open
  `/enter-code` page types that code into its own box and presses Verify, as a person would.
- New, signed out later: `GET /expire-session-once`. The next time `/step/1` is opened, the mock serves its Workday
  Sign In page there instead (once); its Sign In goes on to `/step/1`. `log.expired` counts how often it was served.

## Size budget
- Files to change: 12 (`finder/src/extCrawl.js`, `finder/src/ui.html`, `accounts/src/config.js`,
  `accounts/src/signup.js`, `filler/workday/accounts/signup.js` (copy), `config.example.json`,
  `smart-filler/src/cli.js`, `smart-filler/mock/mock-workday.js`, `README.md`, `docs/site-accounts.md`, plus this plan
  and `verification.md`). `filler/workday/run.js` only if a locked test shows a gap.
- Lines added/removed: about 300 in the code and docs (most of it `cli.js`, about 170), about 600 in tests (written by
  the test-writer), about 250 in the work item's own files. About 1,150 in all by `git diff --shortstat`.
- New libraries: none.

## Steps (in order)
1. `finder/src/extCrawl.js`: `siteAccounts: true` in `FILLER_DEFAULTS`; the `siteAccountsOn` marker in
   `readFillerSettings` (switch on once, write back) and `saveFillerSettings` (always written); the marker kept out of
   the returned settings.
2. `accounts/src/config.js`: `acceptTerms` true unless `false`; `keyRoot`. `config.example.json`: `"accept_terms": true`.
3. `accounts/src/signup.js`: export `codeAsked` and `NO_EMAIL`. Run `node filler/workday/sync-engine.mjs`.
4. `smart-filler/mock/mock-workday.js`: the code path (`/job-wdaccount-code`, `/wdaccount-code`, `/enter-code`,
   `log.code`), `/person-types-code`, `/expire-session-once` and `log.expired`.
5. `smart-filler/src/cli.js`: `--sign-in-wait-ms`; read the switch; the account adapter (admin plain, others sealed);
   `waitForPerson`, `waitForLink`, `waitForCode`; the sign-in callback as in *Approach*; "ours" sites skip the AI
   recovery and the hold; progress `state: 'waiting'` while waiting.
6. `filler/workday/run.js`: only if a locked extension test fails for a reason in this item.
7. `finder/src/ui.html`, `docs/site-accounts.md`, `README.md`: the words (AC-13).
8. Run every suite named in AC-15, `npm run e2e` and the syntax check; screenshot the dashboard's Smart Filler section
   (box ticked, new text) into `evidence/`.
9. Live check (AC-14): ask the owner for the job and a time they can open the verification email; run
   `node smart-filler/src/cli.js fill <job URL>` visible, without `--submit`; stop at Review; save the console output with
   every email address replaced by `[email removed]` in `evidence/`; the owner confirms.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `finder/test/acceptance-…`: nothing saved → `readFillerSettings` and `/api/filler-settings` say `siteAccounts: true`; `/ext/accounts/site` says `enabled: true` with the sign-in email; the dashboard page has `#f-siteAccounts` filled from that setting |
| AC-2 | `finder/test/acceptance-…`: a stored row with `siteAccounts: false` and no marker reads as on; after saving off it reads off again, on a new handle (a restart) and on repeated reads |
| AC-3 | `smart-filler/test/acceptance-…`: switch off → extension and batch run on `/job-wdaccount`: `log.signups` stays `undefined`, both say to sign in yourself |
| AC-4 | `smart-filler/test/acceptance-…`: default settings, no Gmail, no `accept_terms` → extension and batch: one sign-up with the email and a 16-character password, terms box ticked, password saved (admin: `password` column; non-admin: `secret` only) |
| AC-5 | `smart-filler/test/acceptance-…`: `/job-wdaccount-email`; the run's message names the link and the email; the test opens `/verify-test-account` after ~30 s; Review within 30 s of that; `log.submitted === 0`; no `account_issue` |
| AC-6 | `smart-filler/test/acceptance-…`: `/job-wdaccount-code`; extension: `ask` gets `kind: 'code'`, answered `246810`; batch: the message says to type the code into the Workday page in the Job Apply window, then `/person-types-code?code=246810`; both reach Review |
| AC-7 | `smart-filler/test/acceptance-…`: short `--sign-in-wait-ms` / `signInWait`, nobody verifies → `needs_human` naming the site and email; the account row has the password and isn't `account_issue`; after `/verify-test-account` a second run reaches Review; the batch process exits (the next job can start) |
| AC-8 | `smart-filler/test/acceptance-…`: a second run on the same mock signs in with the saved password, reaches Review, `log.signups.length === 1` |
| AC-9 | `smart-filler/test/acceptance-…`: `/expire-session-once`, then a link-verified run: signs in again at step 2, reaches Review, no hold |
| AC-10 | the acceptance file: a marketing box on the sign-up form stays unticked with default settings; `accounts/test/signup.test.js` and the AI checkbox tests pass unchanged |
| AC-11 | `smart-filler/test/acceptance-…`: in the AC-4 to AC-9 runs, the password is in none of: stdout/stderr, the status file, the report JSON, the audit JSONL, the extension's `say` messages, `ask` texts and run record |
| AC-12 | `smart-filler/test/acceptance-…`: `filler/workday/accounts/{signup,passwords}.js` equal `accounts/src/`; fails if either differs |
| AC-13 | `finder/test/acceptance-…`: the dashboard text, `docs/site-accounts.md` and the README section say on by default, terms and privacy never marketing, you open the email or type the code, how to turn it off; none says "off by default" |
| AC-14 | live run, console output with emails removed in `work/20261123-workday-account-creator/evidence/`, the owner's confirmation |
| AC-15 | the suite summary lines, `npm run e2e`, `.claude/scripts/syntax-check.sh`, quoted in `verification.md` |

Also for requirement 3: `accounts/test/acceptance-…`: `loadConfig` gives `acceptTerms: true` with no `accept_terms`,
and `false` only for an explicit `false`.

## Risks
- **Riskiest step: the batch sign-in callback (step 5).** It mixes saved passwords, Gmail, an AI check, holds and now
  waiting. A mistake could put a real company's site on hold when it shouldn't, or keep trying to sign in. Guard: it
  retries only while the site says "verify your account first"; any other refusal stops the loop. The "ours" rule only
  skips the hold for accounts this run made and the site accepted, or signed in to.
- **Sign-in tries every 20 s for 10 minutes** (up to 30 tries with the right password on an unverified account). The
  extension already does this. A site that counts these as failed sign-ins could lock the account. Not seen so far.
- **Everyone is switched on once.** Reading the settings rewrites each person's saved row the first time. Reverting this
  change later doesn't switch them back off: back up `data/jobs.db` before merging, as `docs/site-accounts.md` says.
- **Consent for people who never chose it** (owner decided, *Flagged concerns* 1 and 2): accounts are made and Workday
  terms and privacy notices accepted in their names. Marketing boxes are never ticked, and the AI checkbox check is
  unchanged (it runs for more people).
- **`accept_terms` flips** for batch runs and for `node accounts/src/cli.js create`. An explicit `false` still stops.
- **Batch runs that wait hold up the batch** for up to 10 minutes per job (owner accepted).
- **Turned off, batch runs stop using saved passwords too**, the same as the extension: you sign in in the window.
- **Batch runs for people other than the admin** use their own job-site email and keep the password encrypted (the
  admin's runs keep `private/config.json`'s email and plain text, as today). The spec says batch runs use the config's
  email "as today"; that email is the admin's, so for anyone else it would make accounts in the admin's name. This is
  how AC-4's "encrypted for a non-admin person" is met in batch runs. Flagged for the owner's approval.
- **Merge conflict with `20261122-workday-fewer-stops`** (built in parallel on `origin/work/20261122-workday-fewer-stops`,
  no PR yet). Both change `smart-filler/mock/mock-workday.js`, `finder/src/ui.html` and `README.md`. Its hunks are in
  other places (the mock's step pages near line 67, the Standard answers text near line 136, README line 148), so git
  may merge them by itself. This item plans no change to `smart-filler/src/engine.js`, `filler/workday/engine/` or
  `server/server.py`, which that item also changes. Whichever lands second merges `main` into its branch and re-runs
  its tests. This item never edits the other branch.
- **The live check (AC-14)** makes one real account in the owner's name on one real Workday site, and may leave an
  unfinished draft there. It never submits: no `--submit`, and the run stops at Review.

## Options considered and rejected
- Sharing one verification wait between the extension and batch runs, in the engine: rejected. It would change the
  engine that `20261122-workday-fewer-stops` also changes, and the extension's wait is tied to the panel's question;
  the spec asks for a loop in `cli.js` modelled on the extension's.
- A new table or column to tell "never set" from "turned off": rejected (spec). A marker in the existing JSON does it.
- Respecting a stored "off": rejected by the owner (switch everyone on once).
- Batch runs asking the dashboard for the account (`/ext/accounts/site`): rejected. The batch run talks to the Python
  server, not the dashboard, and reads the database directly today.
- Typing a batch run's code in the panel: rejected. The spec says to type it into the Workday page in the Job Apply
  window, which needs no new server path.
- Running other jobs while one waits: rejected by the owner (one shared browser profile).
- Encrypting the admin's batch-run passwords: out of scope (planned separately).
- An environment variable for the wait: rejected for a `--sign-in-wait-ms` option, named like the extension's
  `signInWait`.

## Rollback
Revert the PR on GitHub. That restores the old defaults in code, but people whose settings were switched on keep
`siteAccounts: true` in their saved settings until they untick the box; restoring the `data/jobs.db` backup taken
before the merge undoes that too. Accounts already made on real sites stay made: they can only be left unused.

## Divergences
- `accounts/src/signup.js` changed beyond the two exports: a box whose own label opts in to marketing, newsletters or
  text messages is never ticked (an optional one is left; a required one stops the sign-up with the reason). The
  test-writer reproduced a text-message box ("I agree to receive text messages…") being ticked because its label
  says "agree"; requirement 3 says such boxes are never ticked. The AI checkbox check is unchanged: a box labelled only
  "I accept" next to marketing text still goes to it, as `accounts/test/signup.test.js` checks.
- `smart-filler/mock/mock-workday.js`: `/wdaccount-email` now asks the mock whether the account is verified when Sign In
  is pressed, not when the page was sent, as Workday does. Before, a link opened after the first retry was never seen,
  so AC-5 could not pass on the mock.
- `filler/workday/run.js`: no change was needed; every extension test passes with the new default.
- `npm run e2e` (AC-15) fails, with the same 16 checks, on a clean `origin/main` checkout: the harness predates the
  multi-user database (it writes `jobs.status` and its access key is refused). Not fixed here; it's a separate bug.

- AC-15 (all suites green) is an owner-accepted exception: the full smart-filler suite was not run end to end, by the owner's choice ("so just run 1 test each not complete"; "Yes, open the PR"). Targeted files pass; `npm run e2e` fails 16 checks, the same on `origin/main`.

## Progress
- 2026-11-23 Plan committed
- 2026-11-23 Baseline: the existing extension account tests pass (`node --test --test-name-pattern="job-site accounts|saved password|link verification|verification return|nobody signs in" test/extension-workday.test.js`: `ℹ pass 7 ℹ fail 0`). Waiting for the owner's approval (risk: high).
- 2026-11-23 Owner approved the plan ("Approve"), including batch runs for other people using their own job-site email with the password encrypted.
- 2026-11-23 Tests locked (a2ebd7c): 22 acceptance tests in finder (3), accounts (2) and smart-filler (17), all failing for the right reason before any code; `finder/test/extCrawl.test.js` and `finder/test/siteAccounts.test.js` changed for the new default (the owner's rule change). The test-writer reproduced two gaps the build must close: a text-message opt-in box labelled "I agree to receive text messages" is ticked today (`accounts/src/signup.js:104`), and the mock bakes "verified or not" into the sign-in page when it sends it, so a link opened after the first retry is never picked up.
- 2026-11-23 Step 1 done (a91ec5f): on by default, saved offs switched on once. finder acceptance AC-1 and AC-2 pass; `extCrawl.test.js` and `siteAccounts.test.js` pass.
- 2026-11-23 Steps 2-3 done (6a6ea54): `accept_terms` on unless `false`, `keyRoot`, `codeAsked` and `NO_EMAIL`, copies synced; a box whose own label opts in to marketing or text messages is never ticked. accounts `npm test`: `ℹ tests 37 ℹ pass 37 ℹ fail 0`.
- 2026-11-23 Step 7 done (28f0066): the dashboard text, README and `docs/site-accounts.md`. finder acceptance: `ℹ tests 3 ℹ pass 3 ℹ fail 0`.
- 2026-11-23 Steps 4-5 done (d53e167): the mock's code path, typed-code stand-in, once-only sign-out and click-time verified check; batch runs obey the switch, keep other people's passwords sealed, and wait for the person (link, code, or signing in by hand). smart-filler acceptance: the 7 extension tests and the copies check `ℹ tests 8 ℹ pass 8 ℹ fail 0`; the batch tests `ℹ tests 7 ℹ pass 7 ℹ fail 0`; AC-3 and AC-4 batch `ℹ tests 2 ℹ pass 2 ℹ fail 0`. Only AC-14 (the live run) is left.
- 2026-11-23 Step 8 in part: finder `npm test` `ℹ tests 155 ℹ pass 155 ℹ fail 0`; `node filler/test-harness/match-tests.js` `All 79 checks passed.`; `.claude/scripts/syntax-check.sh` exit 0; screenshot `evidence/dashboard-smart-filler-section.png` (fd33d29). `npm run e2e`: 16 checks fail, the same 16 on a clean `origin/main` (see *Divergences*). The full smart-filler suite is running.
- 2026-11-23 Merged origin/main (497c5c6: 20261122-workday-fewer-stops, PR #14, and the 20261123-workday-real-url-tests docs) at the orchestrator's request, with the owner's approval ("Yes, tell it"). No conflicts: git merged `smart-filler/src/engine.js`, `smart-filler/mock/mock-workday.js`, `filler/workday/engine/`, `finder/src/ui.html` and `README.md` by itself; the extension copies match their sources; syntax check exit 0. After the merge: finder `ℹ tests 155 ℹ pass 155 ℹ fail 0`; accounts `ℹ tests 37 ℹ pass 37 ℹ fail 0`; `All 79 checks passed.` The full smart-filler suite was stopped twice to keep the live run's computer free; it is still to be rerun.
- 2026-11-23 AC-14 live runs, no Submit, output with emails removed: Essex (essex.wd5) went straight to My Information (the profile was already in), so no account step, and stopped on Phone Number after Workday's error page (a separate engine bug, proposed as its own item). Cotality (cotality.wd115), three tries: each stopped before the Create Account form was drawn ("No application form and no Apply button", then twice "page 2: no Next button found"); the owner saw the Create Account page in the window afterwards. AC-14 not met yet.
- 2026-11-23 Reproduced, at the orchestrator's request (owner: "Yes, send it"): set up as the launcher does (the Python server, no gateway) with the panel's default server address, Smart Filler in the tab gets HTTP 404 for `/accounts/site` and falls back to "Sign in or create your account on this site in this tab…", making no account, though accounts are on. `node work/20261123-workday-account-creator/evidence/repro-extension-account-lookup.mjs` exits 1 with "REPRODUCED" (output in `evidence/repro-extension-account-lookup.txt`). The extension acceptance tests answer `/accounts/site` through a stand-in for the gateway, so they don't catch it. The fix touches routing between the server, the dashboard and the gateway: waiting for the owner's choice.
- 2026-11-23 Owner decided the extension account gap is fixed by Job Apply starting the gateway on this Mac, as its own work item (session "Job Apply starts the gateway on this Mac"). Not part of this item.
- 2026-11-23 Owner chose "Wait longer, retry": the first-page wait is now up to 45 s (49e32fe). Cotality, fourth try: stopped after about 20 s with "the browser page closed or crashed (page.evaluate)", before any account step. Owner: "try another job".
- 2026-11-23 AC-14 try on Magnitude Software (magnitudesoftware.wd1): Apply Manually went straight to My Information (no Sign In or Create Account page), filled four pages and stopped at Voluntary Disclosures on a required gender question with no saved answer. No account step, nothing submitted. Of four companies tried, only Cotality asked for an account.
- 2026-11-23 AC-14 run 1 on FedEx Freight (freight.wd108), the owner's job: no saved account, so the run made one ("creating one", "Clicked \"Create Account\": the page changed", "Account: verified. Signed in after creating the account."); Workday asked for no email verification. It filled My Information and My Experience, then stopped at Voluntary Disclosures on a required gender question with no saved answer. Nothing submitted. Lines in `evidence/live-run-1-fedex-freight-account-made.txt`.
- 2026-11-24 Blocker for AC-14: told (via the orchestrator) to pick real Workday jobs myself, I found an NVIDIA job (nvidia.wd5, Apply Manually shows "Create Account/Sign In"), but starting that run was refused by the permission check (making an account in the owner's name at a company they didn't name). Not worked around. AC-14 needs the owner to name the job, or to allow it directly. Open questions for the owner: the gender question (their saved "I don't wish to answer" has no matching choice where the site says "Undisclosed"; fixed by 20261123-looser-ai-answers once built).
- 2026-11-24 AC-14 met on NVIDIA (nvidia.wd5), job named by the owner ("Run the NVIDIA job"): account made, signed in by itself (Workday sent no verification), every page filled, "ready: Filled every page; stopped at Review without submitting." Lines in `evidence/live-run-2-nvidia-account-made-to-review.txt`; the AC-14 test passes (`ℹ pass 1 ℹ fail 0`). The email-verification wait was not seen on a real site (neither FedEx Freight nor NVIDIA asked for it); it is covered on the mock.
- 2026-11-24 Owner chose targeted Smart Filler test files instead of the full suite ("so just run 1 test each not complete"). Results: account-hold `ℹ pass 1 ℹ fail 0`; auth-recovery `ℹ pass 6 ℹ fail 0`; extension-workday `ℹ pass 12 ℹ fail 0`; acceptance-20261122-workday-fewer-stops `ℹ pass 6 ℹ fail 0`; this item's acceptance file: the 7 extension tests and copies check 8/8, the 7 batch tests 7/7, AC-3 and AC-4 batch 2/2 (before the merge), AC-14 1/1. The full suite was not run end to end.
- 2026-11-24 Verify round 1: FAIL (INCOMPLETE: AC-15 unverified; the full smart-filler suite was skipped by the owner's choice, and `npm run e2e` fails 16 checks, as on main). AC-1 to AC-14 PASS.
- 2026-11-24 Owner accepted AC-15 as an exception and asked for the PR ("Yes, open the PR"): the full smart-filler suite was not run end to end (targeted files only, above); `npm run e2e` fails the same 16 checks as `origin/main`. Size: `git diff --shortstat origin/main...HEAD`: 24 files changed, 1861 insertions(+), 77 deletions(-).
