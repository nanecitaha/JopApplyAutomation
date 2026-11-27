---
id: 20261123-workday-real-url-tests
risk: high
---

# Plan: Workday is tested against real Workday URLs

> **Rewritten 2026-11-25 for spec Amendments 2 and 3** (owner's real account, stop at Review, submit only with
> `--submit` plus a typed `submit`, every fake Workday test deleted). The first plan, approved 2026-11-24, used a
> separate settings folder, a test-only email and submitted inside `npm test`. That design is gone. What changed and
> why is under *Divergences*.

## Approach
Plain language: `npm run test:workday-live` (in `smart-filler/`) checks that Job Apply is ready (your job-site email,
your Gmail token, the server running). If anything is missing, it stops before opening any site and says what is
missing. Then, for each of the 2–3 approved postings, it runs the **real filler command**, the same one Job Apply runs
for a Workday job, with your real account, answers, resume and the real AI. Each posting is filled to Review and its
Chrome window is left open there for you to check. Nothing is submitted. Only when you run it with `--submit` does the
filler stop at Review and ask in the terminal. It sends that application only if you type `submit`, once per posting,
and at most 3 per run. After the fills, the live tests read what each run recorded and check it, so each posting is
filled once per run however many live tests there are.

Every Workday test that uses something fake (the pretend Workday site, saved Workday pages, a fake AI, or a made-up
Workday page) is deleted, file by file, and listed in the PR. Other tests stay.

Simplest route: reuse the real command (`smart-filler/src/cli.js fill`) as a child process instead of rebuilding its
account, sign-in, Gmail and server logic. Add only what the live command needs: a readiness check, the posting
allow-list, the ledger, the run record, a way to reach your real folder from a worktree, and one question before Submit.

## Owner decisions this plan needs (asked 2026-11-25)
1. Approve this rewritten plan (risk is high).
2. The tests locked for the old plan (commit `45552b7`) check things the amendments removed: the settings folder, the
   test email, submitting inside `npm test`, never reading `private/`. Spec *Flagged concerns* B says each change needs
   the owner's OK. The ask: let the test-writer rewrite that file to the amended spec.
3. The postings. Candidates from your own job list, open on 2026-11-25 (checked with Workday's public job API):
   - Alkami Technology, Sr. Staff Software Engineer. You already have a verified account there.
     `https://alkami.wd12.myworkdayjobs.com/alkami/job/US-Remote/Sr-Staff-Software-Engineer_JR-000916-1`
   - Green Dot, Lead Software Engineer. You already have a verified account there.
     `https://greendotcorp.wd1.myworkdayjobs.com/gdc/job/United-States-USA/Lead-Software-Engineer_R4193`
   - ~~Hagerty, Solution Architect II~~: swapped out on 2026-11-25 (owner: "Swap in Highmark"). Live run 1 made its
     account, which stays unverified because Job Apply's Gmail token had expired.
   - ~~Highmark Health, Senior Software Engineer~~: added, then dropped before any run (owner, 2026-11-25: "Yes,
     finish it", to finish without the posting that needs an email). No account was made there.

## Interface
All new code is in `smart-filler/test/live/` unless named otherwise.
- `postings.json` (committed): `[{ company, url, datePicked }]`, 2–3 entries on `*.myworkdayjobs.com`.
- `postings.js` (kept): `loadPostings(file) -> postings`. `assertAllowed(url, postings)` throws `NotListed` unless the
  URL is exactly a listed one on a `myworkdayjobs.com` host.
- `preflight.js`: `preflight({ config, server, fetchImpl = fetch }) -> Promise<string[]>`. It returns one plain line
  per missing thing (empty list = ready):
  - `accounts.email` missing from `private/config.json`
  - the Gmail token (`config.gmailFile`) missing
  - `GET <server>/test` not answering `{"status":"success"}`

  It only reads `config` (from `accounts/src/config.js` `loadConfig()`) and file existence. It never opens
  `private/` files itself.
- `ledger.js`: `ledgerPath(config) -> <folder of config.dbPath>/workday-live-ledger.db`. `openLedger(path) -> db`
  uses `node:sqlite` and applies `schema.sql` (`live_submissions`: url, company, email, confirmation, submitted_at).
  `hasSubmitted(db, url) -> bool`. `recordSubmission(db, { url, company, email, confirmation, submittedAt })`.
  `listSubmissions(db) -> rows`.
- `run.js`, the live command: `npm run test:workday-live [-- --list | --submit] [--server URL]`
  (`package.json`: `"test:workday-live": "node test/live/run.js"`).
  - **Your real folder:** `JOB_APPLY_HOME` if set, else the main checkout (the parent of `git rev-parse
    --git-common-dir`). Children get `JOB_APPLY_HOME=<that>` and `JOB_APPLY_CONFIG=<that>/private/config.json`
    (unless already set), and `JOB_APPLY_USER` removed, so the filler runs as the admin, as Job Apply does.
  - **`--list`:** prints each Workday account (company, site, masked email, date made, status) and each ledger row
    (company, URL, date, submitted yes). It never prints a password. The email is masked (`t…@gmail.com`).
  - **Otherwise:** `preflight` → on any missing item, print `The live Workday tests can't start: <items>. No site was
    opened.` and exit 1. Then, one posting at a time: `assertAllowed`. Close the window an earlier live run left open
    for the same site. Note the site's account (status only) and the number of saved accounts for that site. Decide
    `submitThis = submitMode && !hasSubmitted(url) && submittedThisRun < 3`. Spawn `node src/cli.js fill <url>
    --company <company> --status-file <tmp> [--submit --confirm-submit]` with `JOB_APPLY_PROFILE_DIR=<data>/live-profiles/<site>`.
    Its stdout and stderr go to a log file under `<data>/smart-filler/live/<runId>/`, never to the console, because the
    filler prints answers. In submit mode, its stdin and the question come through the terminal. Poll the status file
    until `state` is `waiting` or `done` (cap 20 minutes), then record the outcome. Leave the filler running so its
    window stays open on Review (detached when not in submit mode).
  - **Run record:** `<data>/smart-filler/live/<runId>/run.json` = `{ runId, startedAt, submitMode, postings: [{
    company, url, site, accountBefore, accountAfter, accountsForSite, status, reason, message, report, audit, log, pid,
    submitted, typedSubmit }] }`. `status` is the filler's (`ready`, `submitted`, `needs_human`, `failed`,
    `account_issue`), or `captcha` or `skipped`. It holds no answers, passwords or email.
  - Then `node --test --test-force-exit --test-concurrency=1 "test/live/*.test.js"` with `WORKDAY_LIVE_RUN=<run.json>`.
    Exit with its code.
  - Pure helpers exported for offline tests: `maskEmail(email)`; `shouldSubmit({ submitMode, alreadySubmitted,
    submittedThisRun }) -> bool` (named by the test-writer);
    `outcomeOf(stop, { site, submitMode, submitThis }) -> { status, message }`, where `stop` is the filler's whole
    status-file entry. That maps a CAPTCHA or "human
    verification" stop to `CAPTCHA at <site> — not solved by design`, a declined question to `skipped`, and a Gmail
    timeout to `No verification email from <site> to your job-site email after 3 minutes`.
- `smart-filler/test/live/*.test.js`: the live tests. They read `WORKDAY_LIVE_RUN`. Without it they fail at once with
  "run npm run test:workday-live", and they never start a browser themselves.
- `accounts/src/config.js`: `export const HOME = process.env.JOB_APPLY_HOME ? resolve(process.env.JOB_APPLY_HOME) :
  ROOT`. The default `CONFIG_PATH` and every relative path in `loadConfig` resolve against `HOME` (same as today when
  unset). `profileDir` honours `JOB_APPLY_PROFILE_DIR`.
- `smart-filler/src/cli.js`: (a) the default resume path resolves against `HOME`, not `ROOT`. (b) A new
  `--confirm-submit` flag, used only with `--submit`. The engine's existing `beforeSubmit` hook then asks on the
  terminal `Type submit to send <company> (<url>), anything else to leave it:` and goes on only on exactly `submit`.
  Without the flag, nothing changes.
- `smart-filler/src/engine.js`: each page in the report records its address (`pages[].url`), so the live AC-2 check can
  see that every page stayed on the posting's own site (the test-writer's live test needs it).
- `smart-filler/package.json`: `"test": "node --test --test-force-exit \"test/*.test.js\""` (no live test). Remove
  `"e2e"` once `e2e/server.mjs` is deleted.

## Deletion rule (Amendment 3) and the expected list
A test case is deleted when it runs Workday code (Smart Filler's engine, account sign-up or sign-in, the Workday AI
calls, the extension's hand-off to Smart Filler) against anything fake: the mock site, a saved page, inline HTML or text
made to look like Workday, or a fake AI. A case that only uses a Workday URL or company name as a data value
(database rows, settings, lists) checks the dashboard or database, not Workday behaviour, and stays. A file left with
no test is deleted. Each file is re-read while deleting. The PR lists every deleted case by file and name.

Expected from the inventory (2026-11-25):
- **Deleted whole:** `smart-filler/mock/mock-workday.js`, `smart-filler/e2e/server.mjs`, the five saved Workday pages,
  `smart-filler/test/fixtures/fewer-stops-server.py`. Smart Filler: `extension-workday`, `extension-panel-workday`,
  `workday-agent`, `workday-controls`, `engine`, `fixtures`, `acceptance-20261122-workday-fewer-stops`,
  `acceptance-20261123-workday-account-creator`, `acceptance-20261123-looser-ai-answers`. Server:
  `test_acceptance_20261122_workday_fewer_stops.py`, `test_acceptance_20261123_looser_ai_answers.py`. Accounts:
  `acceptance-20261123-workday-account-creator.test.js` (if every case uses a fake site).
- **Cases deleted, rest kept:** `smart-filler/test/choices.test.js` (cases on Workday-shaped pages, the mock, or a fake
  AI; pure `pick()` rule cases stay), `submission.test.js` (2), `acceptance-20261123-local-gateway.test.js` (AC-10,
  AC-11 mock cases), `acceptance-20261123-yes-option-adds-claim.test.js` (Workday cases), `blockers`, `verify`,
  `recovery-report`, `repair-actions`, `starr-source`, `account-hold`, `checkbox-ladder` (cases on Workday markup).
  Also `server/test_server.py` (about 9 Workday cases), `accounts/test/signup.test.js` (Workday-like site cases) and
  `accounts/test/parts.test.js` (made-up Workday text cases).
- **Kept:** `finder/test/*` (Workday only as data), `server/test_multi_user_migrate.py`, `filler/test-harness/`,
  `gateway/`, `test_launcher.py`, `greenhouse-yes-options.json`.

## Size budget
- Files: about 45 touched, most of them deletions or case removals.
- Lines added: about 350 (`run.js` ~160, `preflight.js` ~30, `ledger.js` ~30, config and cli ~15, docs ~15, the
  rewritten acceptance tests ~100 by the test-writer).
- Lines removed: several thousand (mock site, saved pages, deleted test files and cases).
- New libraries: none (`node:sqlite`, `node:readline`, `node:child_process`).

## Steps (in order)
1. **Owner:** approve this plan, the rewrite of the locked tests, and the postings.
2. Commit `postings.json`. Remove `settings.js` and `list.js` (old design).
3. Test-writer rewrites `smart-filler/test/acceptance-20261123-workday-real-url-tests.test.js` (offline checks: AC-1,
   AC-2 `npm test` half, AC-3, AC-9, AC-10, AC-11, AC-12, AC-13, AC-14, and the pure helpers) and writes
   `smart-filler/test/live/acceptance-20261123-workday-real-url-tests.test.js` (live checks from the run record: AC-2
   live half, AC-4 to AC-8). Committed as `test: acceptance tests for 20261123-workday-real-url-tests`. Owner-approved
   test change recorded in `verification.md`.
4. `accounts/src/config.js` (`HOME`, `JOB_APPLY_PROFILE_DIR`) and `smart-filler/src/cli.js` (`HOME` resume path,
   `--confirm-submit`).
5. `preflight.js`, `ledger.js` (own file next to the app database), `run.js`, `package.json` scripts.
6. Delete the fake Workday tests per the rule above, one part per commit (smart-filler, server, accounts), and add each
   locked file of a finished item to `.claude/state/unlocked-tests` first (the owner's words in Amendment 3 cover them).
7. README: remove `npm run e2e` "on a mock site" and the mock from the Tests section, and add the live command's
   `--list` and `--submit` use. CLAUDE.md: only the healthy-output counts that the deletions change (owner approval is
   part of step 1).
8. Run `.claude/scripts/syntax-check.sh`, every changed part's tests (server one file at a time), then
   `npm run test:workday-live` (never `--submit`, run in the background), then the verifier, then
   `.claude/scripts/evidence-check.sh`.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | offline: `run.js` with a temp `JOB_APPLY_CONFIG` (no `accounts.email`, no Gmail file) and a dead server port exits 1, names each missing item, and starts no filler (no live folder made) |
| AC-2 | offline: the `test` script runs `test/*.test.js` only, and a live test file run without `WORKDAY_LIVE_RUN` fails at once without a browser. Live: every page URL in each run's report is on its posting's host |
| AC-3 | offline: `postings.json` has 2–3 `myworkdayjobs.com` entries, and `assertAllowed` refuses an unlisted URL |
| AC-4, AC-5 | live: run record shows one saved account for each posting's site after the run (Hagerty: none before, one after) |
| AC-6 | live: without `--submit`, every posting's status is `ready`, its audit has no Submit click and no "Submitting…", and its filler is still running (window open) |
| AC-7 | offline: `outcomeOf` and the submit decision (ledger, 3 per run). Live with `--submit`: owner only. Agents mark it UNVERIFIED |
| AC-8 | offline: `outcomeOf` maps a CAPTCHA stop to the message, and a failed posting does not stop the next. Live: only if a site shows one |
| AC-9 | offline: `--list` on a temp database with a known password never prints it |
| AC-10 | offline: grep of `test/live/` for direct reads of `private/` files; `run.js`'s console output and `run.json` hold no answer, password or email |
| AC-11 | offline: `smart-filler/mock/`, the five pages, `e2e/server.mjs` are gone, and no test outside `test/live/` imports them |
| AC-12, AC-14 | offline: the rule text in `CLAUDE.md`, `README.md`, `verifier.md`, `test-writer.md`, `build-item/SKILL.md` |
| AC-13 | offline: `git diff origin/main -- server/server.py server/ai.py` is empty |

## Risks
- **Riskiest step: the `--submit` path.** A bug could send an application you didn't mean. Guards: the engine still
  clicks Submit only when `submit` is on; `run.js` passes `--submit` only in submit mode, for a posting not in the
  ledger, at most 3 per run; the filler asks at Review and needs exactly `submit`. Agents never pass `--submit`, so
  only you can test this path.
- The `cli.js` change touches the real filler. Without `--confirm-submit` it behaves as today (the resume path is the
  same unless `JOB_APPLY_HOME` is set). The live run checks it.
- Deleting tests loses checks for cases a real site can't show on demand (spec concern G). Ordinary `npm test` keeps no
  Workday coverage.
- A posting can close. The live test then fails, and a new posting needs your OK.
- Windows left open hold a browser profile per site. The next live run closes them first.
- Each run spends real AI calls. Hagerty's first run makes a real account with your email.

## Options considered and rejected
- Rebuild the filler's account, sign-in and Gmail steps inside the test: rejected. Running the real command is what
  "as a real Smart Filler run does" means, and it's less code.
- Ask for `submit` before filling: rejected. You couldn't see the filled Review page first.
- Fill again with `--submit` after you type `submit`: rejected. What gets sent could differ from what you checked.
- Symlink `private/` and `data/` into worktrees: rejected. Other tests run there could touch your real data.
- Ledger table inside `jobs.db`: rejected. It would change the app's database outside `db/schema.sql`. A separate file
  next to it is still in `data/`.
- Change the app's verification-email wait from 3 to 5 minutes: rejected. It would change real runs for a test.

## Rollback
Revert the PR on GitHub. That brings back the deleted tests and the mock site. Accounts the live runs made stay on
the employers' sites: `--list` shows them, and you delete them there by hand. Drafts stay in those Workday accounts.

## Divergences
- **Amendments 2 and 3 replace most of the first plan (2026-11-25).** Gone: `settings.js`, the `~/.jobapply-live/`
  folder, the test email, `run-site.js`, live tests in `npm test`, and moving the old checks into the live suite
  (Amendment 3: delete, don't move). The commits on this branch before the resume (`settings.js`, `list.js`, the
  `npm test` script) are undone in step 2.
- **The live command runs the real `cli.js fill` per posting**, then the live tests check its run record. The spec's
  design text said `fillApplication` with `submit: true`. The real command calls exactly that.
- **Two source files outside the spec's areas:** `smart-filler/src/cli.js` (resume path under `HOME`,
  `--confirm-submit`) and the env overrides in `accounts/src/config.js`. Without them a run from a worktree can't
  reach your real folder, and the question at Review has no hook.
- **Email masked** in `--list` and messages. Amendment 2's AC-10 (nothing printed from `private/`) wins over R9's
  "prints email".
- **Verification wait is the app's own 3 minutes,** not 5 (R5), so the live run is a real run. The message says
  "after 3 minutes".
- **Ledger in its own file** (`data/workday-live-ledger.db`), not a table in `jobs.db`. This settles the old "No admin
  yet" blocker: accounts come from the real database, where the admin exists, and the ledger needs no user setup.
- **The locked acceptance tests are rewritten,** with the owner's OK (concern B).
- **`smart-filler/src/engine.js` records each page's address** in the run's report (`pages[].url`, 4 places), for
  the live AC-2 check. Report only: nothing the filler does changes.
- **`acceptance-20261123-yes-option-adds-claim` stays:** spec R10 lists it, but it has no Workday case (it tests
  Greenhouse, Lever and Ashby), so Amendment 3's rule keeps it.
- **`server/test_server.py` is not touched** (the plan expected about 9 Workday cases to go). Its stand-in-AI cases
  are being cut by `20261124-fewer-ai-tests`, which owns that file's AI tests; two items cutting the same cases would
  collide. Its other Workday cases (the `SmartFiller` class and two more) use a stand-in filler program, which is not
  one of the fakes Amendment 3 lists. They check the server's own rules, including the Auto Submit ones ("only an Auto
  batch job is submitted", "a manual batch stops at Review"), which CLAUDE.md asks the owner about before changing.
- **`accounts/test/parts.test.js` stays** (the plan expected some cases to go). On re-reading, it unit-tests the email,
  password and storage helpers with Workday addresses only as data: no fake site, page or AI.
- **The readiness check also tries the Gmail token** (with a search that reads no message), once everything else is
  ready. Live runs 1 and 2 showed why: the token file was there, but Google refused it ("Gmail sign-in failed
  (HTTP 400)"), so Hagerty's new account could not be verified. Now a dead token stops the run before any site opens.
- **Two postings, not three, and AC-4 is left unverified** (owner, chat, 2026-11-25: "Yes, finish it", to finish
  without the posting that needs an email). Alkami and Green Dot already have verified accounts. AC-4 (a new account and
  its verification email) needs a working Gmail token, and Job Apply's has expired. The Gmail check in the readiness
  step now runs only when a posting's site has no verified account yet.
- **The deletion line, as applied:** a case goes when its page uses Workday's own markup (`data-automation-id`), the
  mock site or a saved page, a stand-in AI answers its Workday questions, or the test itself calls its page Workday.
  Generic flows on plain pages stay (for example `signup.test.js`'s sign-up cases on plain forms).

- **Size against the budget:** 46 files, +1,671 / -5,642 lines (`git diff --shortstat origin/main...HEAD`). New code
  is over budget: `run.js` 297 lines against about 160, `preflight.js` 38, `ledger.js` 31; `config.js`, `cli.js` and
  `engine.js` 47 changed lines against about 15. Most of the extra is the log filter that keeps the email, passwords
  and answers out of the logs (AC-10), closing the windows a previous run left open, and the Gmail check. The tests
  are 950 lines (the test-writer's), and the deletions are larger than planned (211 cases, 5,642 lines).

- **A Smart Filler fix in this PR** (owner, chat, 2026-11-27: "Fix it in this PR"): the live run found that a Workday
  list search finds nothing when the company names an entry its own way (Highmark's school list, "No Items." for the
  saved school). The engine now also searches by the answer's distinctive words (`searchCore`, `smart-filler/src/engine.js`)
  before the whole list; the AI's existing same-meaning pick and Tier 2 rule are unchanged. Outside the spec's areas.

- **Highmark accepted as a known failure for AC-6** (owner, relayed 2026-11-26: "Accept as known failure"): spec
  *Flagged concerns* K, bug `20261127-workday-highmark-signin-school` (docs branch). The live run at 05:26 UTC showed
  Highmark's list has no match for the saved school even with the shorter search, so stopping there is the Tier 2 rule
  working. The sign-in fallback tried on 2026-11-27 was taken back out (unproven).
- **AC-6 reads the run record** (owner: "Read the record"): an owner-approved change to a locked test (e78b8c1).
- **The typed-submit question is its own module** (`smart-filler/src/confirm.js`, owner: "Fix, then I test"): input
  typed before the question is thrown away, with an offline test (`smart-filler/test/submit-question.test.js`).

- **Merged main after PR #41 (607becf), and 11 of PR #41's cases deleted** (owner, relayed 2026-11-27: "Delete those
  test cases"). In `server/test_acceptance_20261124_injection_skip_invent_answers.py`, the three-tier cases answered
  Workday-worded questions, with options from the deleted saved Workday pages, by a stand-in AI (Amendment 3):
  `test_ac4b_tier2_with_a_similar_saved_answer_is_answered_from_it`,
  `test_ac4b_tier2_with_nothing_similar_saved_waits_for_the_owner_and_nothing_is_invented`,
  `test_ac4c_mothers_maiden_name_with_no_bank_answer_gets_an_ai_answer_logged_as_ai`,
  `test_ac9_work_topics_with_a_similar_saved_answer_are_answered_from_it`,
  `test_ac9_work_topics_with_nothing_saved_on_them_wait_for_the_owner`,
  `test_ac9_are_you_18_or_older_with_no_written_position_waits_for_the_owner`,
  `test_ac9_salary_with_no_written_position_gets_an_ai_answer_logged_as_ai`,
  `test_ac9_salary_with_a_written_position_uses_that_position`,
  `test_ac9_gender_race_and_disability_with_no_saved_answer_get_an_offered_option_logged_as_ai`,
  `test_ac9_us_citizen_with_a_saved_answer_saying_so_is_answered_yes`,
  `test_ac9_us_citizen_with_no_saved_answer_on_the_topic_waits_for_the_owner`.
  The other 13 cases (generic questions, the start-date rule, the word lists, the rule files) stay and pass. In the
  merge, main's engine change (questions that try to instruct the AI are skipped, not stopped on) was kept.

## Progress
- 2026-11-24 Builder started. Branch `work/20261123-workday-real-url-tests` created from `origin/main`
  (the branch did not exist on the remote before this session).
- 2026-11-24 Plan written and committed. Gate: risk high, waiting for the owner's approval before any code or live run.
- 2026-11-24 00:01 Owner approved plan.md in chat. Postings list and test email are still open; live checks wait for them.
- 2026-11-24 08:35 Steps 2, 4, 6 partly done: settings.js, postings.js, ledger.js, list.js, schema.sql, npm scripts, CLAUDE.md and README rule (AC-1, AC-10, AC-12, AC-13 pass). Not done: run-site.js (step 5), moving the five tests and deleting mock (steps 7-8). AC-3 needs postings.json (owner). AC-9 test calls openDb with user 'live-test', which does not exist; the test needs a fix approved by the owner.
- 2026-11-24 08:37 Owner-approved test change: AC-9 test opened the store with user 'live-test', which does not exist. Owner said yes; the test now calls openDb with no user. New blocker: the shared database needs an admin set up first (server/multi_user_migrate.py), so AC-9 still fails with 'No admin yet'. Needs a decision: make the live ledger use its own database file without the user setup, or ask the owner to run the migration on the test folder.
- 2026-11-25 Resumed: stuck (no commit for 24h; spec amended on main after the last commit). Merged origin/main; took main's CLAUDE.md and README.md rule text (Amendments 1-2: the builder doesn't rewrite it).
- 2026-11-25 Plan rewritten for Amendments 2 and 3. Gate: risk high. Waiting for the owner on three things: the rewritten plan, the rewrite of the locked tests, and the postings.
- 2026-11-25 Owner approved the rewritten plan in chat ("Approve"), the rewrite of the locked tests ("Yes, rewrite"), and the postings ("Alkami, Green Dot, Hagerty"). Step 2: postings.json committed; settings.js and list.js (old design) removed.
- 2026-11-25 Step 3: test-writer rewrote the offline acceptance tests and wrote the live ones; committed as `test: acceptance tests for 20261123-workday-real-url-tests` (f4a619f). Owner-approved test change: the old locked tests checked the removed settings-folder design.
- 2026-11-25 Steps 4-5: `HOME` and `JOB_APPLY_PROFILE_DIR` in accounts config; `--confirm-submit` and the `HOME` resume path in cli.js; page addresses in the engine's report; `preflight.js`, `ledger.js`, `run.js`, npm scripts. Offline acceptance: 23 of 27 pass (AC-11 deletions and AC-14 left).
- 2026-11-25 Step 6-7: deleted the fake Workday tests, 211 cases in 22 files, one part per commit (smart-filler df9e11a, server 7958e9c, accounts 9dada45). Docs: README and test-writer.md (830f9ab). Offline acceptance AC-11 and AC-14 now pass. Live run 1 started (no `--submit`).
- 2026-11-25 Live run 1 (no `--submit`): Alkami and Green Dot reached Review with their windows open, signed in with the saved accounts; Hagerty's account was made (verification_pending) but no verification email reached Gmail in the app's 3 minutes, so it stopped. Live tests: 4 pass, 2 fail (AC-4, AC-6 on Hagerty), 2 skipped (AC-7, AC-8). Fixed: a filler the live command closes is now recorded as closed. Suites: smart-filler 159/159, accounts 29/29, finder 155/155, match-tests 105/105, launcher OK, gateway 56 OK, server files OK except test_repair.py's one error, which a clean copy of main shows too. CLAUDE.md's accounts count 35 -> 29.
- 2026-11-25 Live run 2: Alkami and Green Dot again reached Review, signed in with their saved accounts, one account each, windows open. Hagerty stopped again. Cause found: Job Apply's Gmail reader fails at once ("Gmail sign-in failed (HTTP 400). Run gmail-setup again."), audit event `account.verification_unavailable` within 2 s (also in a 2026-11-24 Zillow run, before this change). The readiness check now tries the token: the live command stops with "a working Gmail token: ..." and opens no site. Offline acceptance 27/27.
- 2026-11-25 Blocked on the owner: (1) reconnect Gmail (`node accounts/src/cli.js gmail-setup --client-id ... --client-secret ...` in the main folder); (2) AC-4 needs a posting at a company with no account, and Hagerty now has one (verification_pending): swap in another posting, or keep Hagerty and leave AC-4 unverified. Verifier not run yet (it needs a live run that can pass).
- 2026-11-25 Owner chose "Swap in Highmark" in chat: postings.json now lists Alkami, Green Dot and Highmark Health (open today, no saved account). Hagerty's unverified account stays in the database.
- 2026-11-25 Gmail checked again after the swap: still "Gmail sign-in failed (HTTP 400)". No live run started (the readiness check would stop it). Next, once the owner has reconnected Gmail: no builder live run first. The verifier's own `npm run test:workday-live` must be the run that makes Highmark's account, because an account is made only once per site (AC-4). Run the evidence check right after it, with `WORKDAY_LIVE_RUN=<that run.json>`, `JOB_APPLY_HOME=<main>` and `JOB_APPLY_CONFIG=<main>/private/config.json`, within 30 minutes, while its windows are still open (AC-6).
- 2026-11-25 Paused by the owner (chat, 2026-11-25): "let's skip this for now", in answer to reconnecting Gmail. Nothing is running. To resume: the owner reconnects Gmail (`node accounts/src/cli.js gmail-setup --client-id ... --client-secret ...`, then `gmail-check`), then `/build-item 20261123-workday-real-url-tests resume owner-unpaused`, starting at step 8 with the verifier's own live run (see the line above). No PR is open.
- 2026-11-25 Resumed by the owner ("Yes, finish it", without the posting that needs an email verification): postings.json is Alkami and Green Dot; the readiness check asks Gmail only when a posting's site has no verified account. Offline acceptance 27/27. Next: simplifier, tests, builder live run, verifier, PR. AC-4 will be reported unverified.
- 2026-11-26 Simplifier: one behaviour-free change in run.js (b455f06). Builder live run 3 (Alkami, Green Dot): 5 pass, 0 fail, 3 skipped (AC-4, AC-7, AC-8).
- 2026-11-26 Verify round 1: FAIL (INCOMPLETE): 12 of 14 PASS; AC-4 and AC-7 UNVERIFIED. AC-4 needs a working Gmail token and a posting at a company with no account (the owner chose to finish without). AC-7's typed "submit" can only be run by the owner (agents never pass --submit); its rules (flag, ledger, 3 per run) pass offline. Evidence check, run 05:11 UTC with WORKDAY_LIVE_RUN set to the verifier's run record: every cited test re-ran and passed; "2 problem(s) found": AC-4 and AC-7 not PASS. No second round: neither gap can be closed by code. Finished at the owner's word ("Yes, finish it"); status set to done.
- 2026-11-26 PR #40 opened (https://github.com/nanecitaha/JopApplyAutomation/pull/40) with the evidence pack. A separate reviewer reviews it; the owner merges.
- 2026-11-26 Gmail reconnected by the owner; the app's Gmail reader signs in again. Owner, chat: "Yes, both" (fix the review findings, and re-check AC-4 with Highmark). Highmark Health is back in postings.json.
- 2026-11-26 Review fixes: round 1. (1) Re-copied the engine into the extension (`node filler/workday/sync-engine.mjs`) and restored both copies-match checks. (2) Restored the deleted checks that use nothing fake: 9 `policy:` cases, `shows:`, `preferred:`, Pennant I-9, Workday addresses, Apply Manually address (new files `agent-policy.test.js`, `workday-plain.test.js`), a saved range (repair-actions), what counts as holding the answer (verify), and the 3 doc-text checks (server fewer-stops file, those only). (3) A filler asking you to type submit writes state `confirm`; the live command never times it out or stops it. Nits: ledger row at the Submit click, Submit seen before the summary filter, status file owner-only, stale CLAUDE.md line removed. (4) AC-6's "window open" proof: the verifier runs the live command and the evidence check together, as the owner can before merging. Next live run must be the verifier's: it makes Highmark's account (AC-4).
- 2026-11-27 Verify round 2: FAIL. AC-4 now PASS (Highmark's account made and verified from Gmail, one account). AC-6 FAIL on Highmark only: the filler stopped on My Experience, "School or University" (Workday's school search showed "No Items."; the field agent could not settle it). Alkami and Green Dot reached Review; Submit never clicked. AC-7 still UNVERIFIED (owner-only). Evidence check: 2 problems (AC-6, AC-7); every cited test re-ran and passed. The school field is Smart Filler behaviour, outside this item.
- 2026-11-27 Owner: "Fix it in this PR". Engine: a list search also tries the saved answer's distinctive words (searchCore) before the whole list; extension copy re-synced; plain test for searchCore. Next: smart-filler tests, live run, verifier round 3.
- 2026-11-27 Live runs 4-7 (no --submit): Alkami and Green Dot reach Review every time. Highmark now stops before the school field: "Still on the sign-in form after signing in." Workday's click layer (`click_filter`) takes the Sign In click and does not pass it on (on Alkami it does). Tried and ruled out: declining Highmark's cookie banner (change reverted), and a fresh browser profile (the old one is set aside in `data/live-profiles/`, not deleted). The school-search fix (fc5ddf8) is committed, but no live run has reached the school field yet. Stopped here for the owner.
- 2026-11-27 Review fixes: round 2 (owner decisions relayed by the home session): Highmark accepted as a known failure (spec concern K, bug intent pushed on `docs/20261127-workday-highmark-signin-school`); AC-6 test reads `windowOpen` (owner-approved); submit question moved to `src/confirm.js`, early input thrown away, 5 offline tests pass; nits: ledger keeps the site's confirmation, comment reworded, made-up school name in examples, "No Items." is not a choice and says "the site's list has no match"; plan names JOB_APPLY_HOME. Live run 05:26: Highmark signed in (your session) and stopped at the school field (no match in its list); Green Dot one-off page.goto error.
- 2026-11-27 Verify round 3: FAIL. 12 PASS; AC-6 FAIL (Highmark only, owner-accepted known failure, concern K); AC-7 UNVERIFIED (owner's own --submit run). AC-4 PASS against the 03:02 record only (later runs skip it: every site has an account). Evidence check: 2 problems against the 03:02 record (AC-6, AC-7), 3 against the 05:37 record (plus AC-4). Fixed after it: the no-match reason no longer quotes a value. No further automatic review round (owner: round 2 of 2); the owner decides.
- 2026-11-27 Merged origin/main (PR #41) into the branch (607becf): engine conflict resolved to main's behaviour plus this branch's changes, extension copy identical; fewer-stops server file keeps its doc checks only. Owner-approved test change: 11 stand-in-AI Workday cases deleted from PR #41's server acceptance file ("Delete those test cases").

