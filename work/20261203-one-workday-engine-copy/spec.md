---
id: 20261203-one-workday-engine-copy
risk: medium
areas:
  - smart-filler/src/        # six engine files removed; cli.js imports change
  - smart-filler/test/       # import paths only, plus the copy checks (see Flagged concerns)
  - smart-filler/probe/probe.mjs
  - accounts/src/            # signup.js and passwords.js removed; cli.js import changes
  - accounts/test/           # import paths only
  - filler/workday/          # the one real copy; sync-engine.mjs removed; new package.json
  - gateway/gateway.py       # drop sync-engine.mjs from the zip skip list
  - server/test_server.py
  - server/test_acceptance_20261124_injection_skip_invent_answers.py
  - server/test_scoped_sql.py
  - server/ai.py             # comments only
  - filler/lib/match.js      # comment only
  - docs/phase-3-workday.md
  - docs/site-accounts.md
  - docs/no-stop-filler.md
  - docs/workday-field-agent.md
---

# Spec: Keep one copy of the Workday filler code

## Summary
Today the Workday filler and the account creator are kept twice: once for the server's filler and once inside the
Chrome extension, with a script that copies one onto the other. After this change there is only one copy, inside the
extension's folder (the extension can't read files outside its folder, but the server's Node code can read files
anywhere). The copy script goes away. Nothing the owner sees changes.

## Requirements
1. These eight files exist once, in the extension's folder, at the paths the extension already uses:
   `filler/workday/engine/` (`engine.js`, `page.js`, `recovery.js`, `audit.js`, `answers.js`, `agent.js`) and
   `filler/workday/accounts/` (`signup.js`, `passwords.js`).
2. The same files are removed from `smart-filler/src/` and `accounts/src/`. No stub or re-export file is left behind.
3. Everything that imported the old files imports the new ones directly: `smart-filler/src/cli.js`,
   `accounts/src/cli.js`, `smart-filler/probe/probe.mjs`, and the tests.
4. `filler/workday/sync-engine.mjs` is deleted, and its name is removed from the gateway's zip skip list.
5. The moved files keep their content. The only edits allowed are relative paths that break because the file moved:
   - `answers.js`: its three Node-only paths (`finder/src/shared/accessKey.js`, `finder/src/shared/scoped.js`,
     `filler/lib/match.js`);
   - `signup.js`: its Node-only import of `accounts/src/diagnose.js`;
   - the comments in these files that describe the copy.
6. Node loads the moved files as modules without a warning: add `filler/workday/package.json` containing only
   `{ "type": "module" }`. (Today Node prints `MODULE_TYPELESS_PACKAGE_JSON` when it loads them from `filler/`.)
   The gateway's zip already leaves every `package.json` out of the extension download.
7. Server-side checks that read these files by path read the new path: the AI-check list comparison
   (`server/test_server.py`, `server/test_acceptance_20261124_injection_skip_invent_answers.py`) and the SQL scan
   (`server/test_scoped_sql.py` adds `filler/workday` to its folders, so `answers.js` is still scanned).
8. Docs and code comments that describe the copy, or tell someone to run `sync-engine.mjs`, are updated to say there
   is one copy in `filler/workday/`.

## Design
Plain language: the extension keeps its files where they are. The server's filler and the account tool stop keeping
their own copies and read the extension's files instead. The script that copied them is deleted.

Technical approach:
- `git mv` each `smart-filler/src/<file>` over `filler/workday/engine/<file>` (and the two `accounts/src` files over
  `filler/workday/accounts/`), so history follows the file. The copies are identical today (checked 2026-12-03 with
  `cmp`), so nothing is lost.
- Imports between the moved files are already relative to their own folder (`./recovery.js`, `./passwords.js`) and
  keep working.
- New import paths, from where each importer lives:
  - `smart-filler/src/cli.js`: `../../filler/workday/engine/<file>.js` and `../../filler/workday/accounts/signup.js`
  - `accounts/src/cli.js`: `../../filler/workday/accounts/signup.js`
  - `smart-filler/test/*.js`, `smart-filler/probe/probe.mjs`: `../../filler/workday/engine/<file>.js`
  - `accounts/test/*.js`: `../../filler/workday/accounts/<file>.js`
  - `smart-filler/test/live/*.js`: only comments name the old paths; update them.
- `answers.js` keeps its existing guard (`NODE`: Node, and not the extension). Inside it the Node-only paths become
  `../../../finder/src/shared/…` and `../../lib/match.js`. In Chrome the guard is false, so these lines never run, as
  today. `signup.js`'s `./diagnose.js` becomes `../../../accounts/src/diagnose.js`; it only runs when a recording
  folder is given, which only the Node tool does.
- The moved files import nothing from npm, so it does not matter that `filler/` has its own `node_modules`.
- The copy checks in `smart-filler/test/workday-plain.test.js` and
  `smart-filler/test/acceptance-20261127-workday-click-submit-applied.test.js` compare two copies that no longer
  exist. They become "one copy" checks: the old files are gone, the script is gone, and the facts they checked
  (`codeAsked`, `NO_EMAIL`, `afterSubmit`, the old Submit message being absent) are checked on the one copy.

## Acceptance criteria
- AC-1: When I list the repo's files, each of the eight files appears exactly once, under `filler/workday/engine/` or
  `filler/workday/accounts/`, and `filler/workday/sync-engine.mjs` does not exist. Check:
  `git ls-files | grep -E '/(engine|page|recovery|audit|answers|agent|signup|passwords)\.js$'` lists only those eight
  (plus unrelated files such as `filler/crawl/page.js`), and `git grep -n sync-engine -- ':!work/'` finds nothing.
- AC-2: The move changes no behaviour. `git diff origin/main -M -- filler/workday/engine filler/workday/accounts
  smart-filler/src accounts/src` shows the eight files as renames whose only changed lines are the import paths and
  comments listed in Requirement 5 (and the import lines in the two `cli.js` files).
- AC-3: The tests that ran before still pass: `cd smart-filler && npm test` ends `ℹ fail 0`;
  `cd accounts && npm test` ends `ℹ pass 29 ℹ fail 0`; `node filler/test-harness/match-tests.js` prints
  `All 79 checks passed.`; `python3 -m unittest gateway.test_gateway` ends `OK`; each `server/test_*.py`, run on its
  own, has no failure beyond the four known on main (3 in `test_server.Answers`, 1 in `test_multi_user_migrate`).
- AC-4: The server's filler and the account tool still start. `node smart-filler/src/cli.js` with no arguments prints
  its `Usage:` line, and `node accounts/src/cli.js` with no arguments behaves as it does on main; neither prints an
  error or a `MODULE_TYPELESS_PACKAGE_JSON` warning.
- AC-5: Smart Filler still loads its Workday filler. Loading `filler/workday/run.js` with `globalThis.SFExtension`
  set (as `workday-plain.test.js` does) works, and the extension zip the gateway builds contains
  `workday/engine/*.js` and `workday/accounts/*.js` and no `package.json` or `sync-engine.mjs`. Every static
  `import` in the eight files points inside `filler/workday/`.
- AC-6: A real Workday posting still fills to Review: `cd smart-filler && npm run test:workday-live` (never
  `--submit`) ends `ℹ fail 0`.
- AC-7: No doc or comment tells anyone to run `sync-engine.mjs` or describes a second copy: `docs/phase-3-workday.md`,
  `docs/site-accounts.md`, `docs/no-stop-filler.md`, `docs/workday-field-agent.md`, `server/ai.py`,
  `filler/lib/match.js` and the moved files name `filler/workday/` as the one place.

## Real-world check
- Real input to test with: the real Workday postings in `smart-filler/test/live/postings.json`, through the server's
  filler (`npm run test:workday-live`, stops at Review).
- End-to-end check: the live run above covers the server's filler and the account creator. AC-5 covers the
  extension loading its files.
- Live check after merge (optional): the owner reloads Smart Filler in Chrome and fills one Workday posting to
  Review from the side panel, to see the extension's side on a real page. Agents can't drive the owner's extension.

## Policies applied
None. There are no policy skills in `.claude/skills/`. The CLAUDE.md rules applied: live Workday test without
`--submit`, no mock Workday tests, locked tests (see Flagged concerns), extension stays plain JavaScript with no
build step.

## Flagged concerns
1. **Locked tests are edited.** About 25 test files import the old paths, and three tests compare two copies that
   will no longer exist (`workday-plain.test.js`: two tests; `acceptance-20261127-workday-click-submit-applied`:
   `test_ac4`, `test_ac5`). The rule says change the code, never a locked test. This spec allows changing only
   import paths and file paths in them, and turning the copy-comparison tests into one-copy checks that keep every
   other fact they check. No assertion is loosened or removed. *Is that OK?*
2. **The AI-check word list moves with `engine.js`.** The list itself doesn't change; the test that keeps the three
   lists identical (server, `filler/lib/match.js`, the engine) just reads the engine from its new path. This touches
   a test of an AI safety check, so it's flagged under the rule "don't change the AI safety checks without asking".
   *Is that OK?*
3. **Node-only lines stay inside the extension's files.** `answers.js` and `signup.js` already carry a few
   Node-only lines today (in the copy too), switched off in Chrome. This spec keeps that as it is rather than
   restructuring the files. *Is that OK, or should those lines move out of the extension's files in a later item?*
4. **Build order.** Don't start the build until `20261203-wait-for-human` is merged: both change `engine.js` and
   `filler/workday/engine/`.

## Risk
Medium. About 40 files change, but nearly all by one import line, and the eight moved files keep their content.
It touches the Workday filler and the account creator, so a mistake would stop Workday filling; the live Workday test
and the existing tests would catch that. It touches no data, sign-in or money. One `git revert` undoes it.

## Out of scope
- Any change to how Workday is filled, to answers, AI checks or the account creator.
- `finder`'s copy script `sync-finder.mjs` and the files it copies.
- Moving the Node-only lines out of `answers.js` and `signup.js` (Flagged concern 3).
