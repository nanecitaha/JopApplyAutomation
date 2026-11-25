---
id: 20261123-workday-real-url-tests
risk: high
---

# Plan: Workday is tested against real Workday URLs

## Approach
Plain language: Workday tests stop using the pretend Workday site and the saved pages. Instead, a new live suite in
`smart-filler/test/live/` runs against 2–3 real Workday job postings listed in a committed file. Private settings
(the test-only email, the owner's own answers, a read-only Gmail token and a small accounts database) live in
`~/.jobapply-live/`, outside the repo and outside `private/` and `data/`. For each posting the suite makes or reuses a
test account, reads the verification email, fills every page, and submits only if the posting is not yet in a ledger.
Every submission is recorded, and `--list` shows the accounts and submissions. The project rule in `CLAUDE.md` and
`README.md` is rewritten at the owner's request.

Simplest route: reuse `accounts/src/signup.js` (`createAccount`), `accounts/src/gmail.js` (`waitForVerification`),
`accounts/src/store.js` (accounts table) and Smart Filler's `fillApplication` with `submit: true`. Add only the folder
switch, the ledger table and the posting check.

## Open items the owner must settle before approval
- **Postings are not chosen yet.** The spec asks the builder to pick 2–3 public `myworkdayjobs.com` postings. Before the
  first live run, the owner approves the list in `smart-filler/test/live/postings.json`. This plan does not invent URLs.
  Candidate list to be filled in once the owner approves this plan (see Steps, step 1).
- **Test email and Gmail token** are made by the owner (spec *Flagged concerns* 7). Until then only AC-1, AC-2 (no
  sites contacted when folder is missing), AC-3, AC-9, AC-10, AC-12, AC-13 can be checked.
- **Rule text** in `CLAUDE.md` (Conventions) and `README.md` is `CLAUDE.md`-protected; the owner approves the exact
  wording (Requirement 11).

## Interface
- `smart-filler/test/live/settings.js`: `liveDir() -> string` (`JOBAPPLY_LIVE_DIR` or `~/.jobapply-live`);
  `loadLiveSettings({ dir }) -> { config, gmailFile, dbPath }`; throws `LiveSettingsMissing` listing the missing files.
- `smart-filler/test/live/postings.js`: `loadPostings(file) -> [{ company, url, datePicked }]`;
  `assertAllowed(url, postings) -> void` (throws `NotListed` unless url is an exact listed URL on `*.myworkdayjobs.com`).
- `smart-filler/test/live/ledger.js`: `hasSubmitted(db, url) -> bool`;
  `recordSubmission(db, { company, url, email, confirmation, date, submitted }) -> void`;
  `listAll(db) -> rows` (never includes `password`).
- `smart-filler/test/live/run-site.js`: `runPosting(posting, settings, { submitAllowed }) -> { status: 'submitted'|'stopped-at-review'|'captcha'|'failed', message }`.
  Messages: `"CAPTCHA at <site> — not solved by design"`, `"No verification email from <site> to <email> after 5 minutes"`.
- `smart-filler/test/live/list.js` CLI: `npm run test:workday-live -- --list` prints company, site, email, date made,
  submitted yes/no. No password printed.
- `smart-filler/test/live/*.live.test.js`: the moved Workday checks, run by `node --test test/live/`.
- `accounts/src/config.js`: `loadConfig(path = CONFIG_PATH)` already accepts a path; no signature change, only the
  caller passes `~/.jobapply-live/config.json`.
- `accounts/src/store.js`: `openDb(path, user)` already accepts a path; the live suite passes `dbPath` from settings.

## Size budget
- Files to change: ~18 (listed in Steps). Several are deletions.
- Lines added: ~450 (new `test/live/` ~300, ledger and settings ~80, docs ~20, config and store ~10, tests ~40).
  Lines removed: ~1,200 (mock site, e2e mock part, saved fixtures are large files; counts are estimates).
- New libraries: none. Gmail reading uses the existing `fetch`-based reader.

## Steps (in order)
1. **Owner step (before code):** owner approves this plan; builder proposes 2–3 Workday postings in `postings.json`
   for approval. Nothing live is run until the owner approves the list.
2. `smart-filler/test/live/settings.js`, `postings.js`: folder and host checks (no network yet). Covers AC-1, AC-3, AC-10.
3. `accounts/src/config.js`: no logic change; live suite passes the path. `accounts/src/store.js`: no change; live
   suite opens the db at the settings path and creates `live_submissions` in its own schema file
   `smart-filler/test/live/schema.sql` (not `db/schema.sql`).
4. `smart-filler/test/live/ledger.js`: write, read, list without passwords. Covers AC-6, AC-7, AC-9.
5. `smart-filler/test/live/run-site.js`: for each posting, open page, sign in or `createAccount` with `readEmail` from
   `waitForVerification` (5-minute cap), fill with `fillApplication`, `submit: !alreadySubmitted`, detect CAPTCHA via
   `smart-filler/src/page.js`, write ledger. Covers AC-4, AC-5, AC-6, AC-7, AC-8. Enforces max 3 submissions per run.
6. `smart-filler/test/live/list.js` and `package.json`: add `test:workday-live` script; change `test` to
   `node --test --test-force-exit test/ test/live/` (AC-2).
7. Move checks from `engine.test.js`, `choices.test.js`, `extension-workday.test.js`,
   `extension-panel-workday.test.js`, `fixtures.test.js` into `test/live/*.live.test.js`, pointing at the postings.
   Any loosened exact count is listed under *Divergences* for owner approval. (AC-11)
8. Delete `smart-filler/mock/mock-workday.js`, the mock section of `smart-filler/e2e/server.mjs`, and the Workday files
   in `smart-filler/test/fixtures/`. Update `.gitignore` for nothing under the repo's private paths (AC-10).
9. `CLAUDE.md` and `README.md`: rewrite the rule and the healthy-output lines (AC-12). Owner approves the wording.
10. Run `.claude/scripts/syntax-check.sh`, `cd smart-filler && npm test` (offline parts), then the verifier.
    Live checks (AC-2, AC-4 to AC-8) run only once the owner has made the test email and Gmail token.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `smart-filler/test/acceptance-20261123-workday-real-url-tests.test.js`: with `JOBAPPLY_LIVE_DIR` set to an empty temp dir, `loadLiveSettings` throws naming each missing file, and no browser launches |
| AC-2 | same file: run `npm test` with settings present; check that only `postings.json` hosts and Gmail are contacted (network log in test) |
| AC-3 | same file: `assertAllowed` rejects an unlisted URL before any page opens |
| AC-4, AC-5 | live test with settings present: first run creates one account; second run signs in; `--list` shows one row per site |
| AC-6, AC-7 | live test: first run submits and waits for confirmation text; posting already in ledger ends at Review; max 3 per run |
| AC-8 | live test with CAPTCHA-marked page: result `captcha`, other postings still run |
| AC-9 | grep of test output and `--list` output for the stored password string: none |
| AC-10 | `grep -rE "private/|data/" smart-filler/test/live/` returns nothing; run with `private/` and `data/` absent |
| AC-11 | `test ! -e smart-filler/mock/mock-workday.js`; the five moved test files exist under `test/live/` |
| AC-12 | `grep` of the exact rewritten sentence in `CLAUDE.md` and `README.md` |
| AC-13 | `git diff origin/main -- server/server.py` is empty |

## Risks
- Riskiest step: step 5 (real submission and real account). A bug could submit more than intended. Mitigations: ledger
  check before `submit: true`, 3-per-run cap, host allow-list checked before a page opens.
- What could break: a live Workday page changes and the moved checks fail. Each failure is reported as a site failure,
  not a skip, so the owner sees it.
- `npm test` now needs the internet and the settings folder; without it, `npm test` fails by design (spec concern 3).

## Options considered and rejected
- Keep the mock and add live tests beside it: rejected, the owner chose "replace" (intent decision 6).
- Store the ledger in `private/`: rejected, the spec requires the settings folder, which is shared by every worktree.
- Add a new mail library for verification: rejected, `fetch`-based `gmail.js` already does it.
- Add a live-only table to `db/schema.sql`: rejected, the table is for the live suite only.

## Rollback
Revert the PR on GitHub. Real accounts and real submissions already made are not undone by a revert; the owner must
delete them on each employer's site, using `--list` to find them.

## Divergences
None yet.

## Progress
- 2026-11-24 Builder started. Branch `work/20261123-workday-real-url-tests` created from `origin/main`
  (the branch did not exist on the remote before this session).
- 2026-11-24 Plan written and committed. Gate: risk high, waiting for the owner's approval before any code or live run.
- 2026-11-24 00:01 Owner approved plan.md in chat. Postings list and test email are still open; live checks wait for them.
- 2026-11-24 08:35 Steps 2, 4, 6 partly done: settings.js, postings.js, ledger.js, list.js, schema.sql, npm scripts, CLAUDE.md and README rule (AC-1, AC-10, AC-12, AC-13 pass). Not done: run-site.js (step 5), moving the five tests and deleting mock (steps 7-8). AC-3 needs postings.json (owner). AC-9 test calls openDb with user 'live-test', which does not exist; the test needs a fix approved by the owner.
- 2026-11-24 08:37 Owner-approved test change: AC-9 test opened the store with user 'live-test', which does not exist. Owner said yes; the test now calls openDb with no user. New blocker: the shared database needs an admin set up first (server/multi_user_migrate.py), so AC-9 still fails with 'No admin yet'. Needs a decision: make the live ledger use its own database file without the user setup, or ask the owner to run the migration on the test folder.
- 2026-11-25 Resumed: stuck (no commit for 24h; spec amended on main after the last commit). Merged origin/main; took main's CLAUDE.md and README.md rule text (Amendments 1-2: the builder doesn't rewrite it).
