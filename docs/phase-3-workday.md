# Phase 3: Workday in Smart Filler

Status: built and tested on branch `phase-3` (off local `dev`), nothing pushed. Part of [multi-user.md](multi-user.md); follows
[phase-2-extension.md](phase-2-extension.md). The owner said on 2026-11-15 to build it and make it work for people.

## What changes

- **Everyone can apply to Workday jobs.** Until now the page-by-page filler (`smart-filler/`) ran only on the VPS, in
  the VPS's Chrome, for admins. Now the same filler runs inside Smart Filler, in the person's own Chrome tab, with
  their own Workday sign-in.
- **Same filler, not a second one.** The engine (`engine.js`, `page.js`, `recovery.js`, `audit.js`, `answers.js`) is
  copied from `smart-filler/src/` into `filler/workday/engine/` by `node filler/workday/sync-engine.mjs`, the way the
  crawler code is copied from `finder/src/`. A test fails when a copy differs from its source. A fix to the VPS filler
  is a fix to everyone's.
- **What the engine needs from a browser** is a small piece of Playwright's page (click, fill, press, type, evaluate,
  tick, choose, upload, go to, reload). `filler/workday/cdp-page.js` gives it that over Chrome's own debugger API
  (`chrome.debugger`), so clicks and keys are real ones, as they are under Playwright. Workday's dropdowns ignore
  made-up events, which is why the one-page filler's way of filling isn't used here.
- **The VPS stays as it is for admins.** An admin's Smart Filler has a choice in Settings: **Workday: in this Chrome**
  or **on the server**. The VPS's own Chrome (a copy loaded from the repo, no `connection.json`) keeps **on the server**
  by default; every downloaded copy fills in its own Chrome.

## How a Workday job is filled in Smart Filler

1. The panel opens the job in the tab (Fill button, Next job, or a batch), as for any job.
2. On a Workday address, the panel attaches Chrome's debugger to that tab. Chrome shows its own bar, "Smart Filler
   started debugging this browser", while the fill runs. The bar goes away when the fill ends. Pressing Cancel on it
   stops the fill. The download page explains this bar.
3. The engine runs in the panel: it reads each page, answers from the person's answer bank (the same matching as
   everywhere), asks the AI through the website for what the bank can't answer, fills, checks, and presses Next.
4. **Resume**: on the job posting, the server makes the tailored resume (`/tech-stack`, `/tailor`, as the one-page
   filler does; its Other Skills line holds up to 10 job keywords not already on the person's resume), else the fixed resume from Settings. It is uploaded as `First_Last_Resume.pdf`. The cover letter comes
   from `/cover-letter` when one is set up.
5. **Work experience and education**: from the person's `experience.json` (made by Getting started, or uploaded on
   their Account page), served by the new `GET /experience` (through `/ext/`). Without one, those pages are left
   for the person, as on the VPS.
6. **It stops at Review.** The person checks it and presses Submit. In an Auto batch it submits only when nothing on
   Review blocks it and the server says yes to `/applications/<id>/submitting`, the same rule as on the VPS.
7. **The record**: when the fill ends, the panel sends the run's report and its AI timeline to the new
   `POST /smart-fill/record`, which writes `filler_fields` and `ai_calls` for that person (same code as the VPS's
   runs, `filler_record.py`).

## Accounts: the person's own

- Smart Filler never makes a Workday account, never types or keeps a password, and never reads email.
- On a sign-in or Create Account page, the panel says: "Sign in or create your account on this site in this tab. Smart
  Filler goes on by itself once you're in." It waits up to 10 minutes for the password page to be gone, then goes on.
  Chrome's own password manager can fill the sign-in, as it does anywhere.
- The VPS's account creator and its saved passwords stay for admins' server runs only.

## Safety

- Only a tab on a `myworkdayjobs.com` or `myworkdaysite.com` address is attached, and only for the fill.
- One fill per Chrome at a time. Stop, Skip, closing the tab, or Cancel on Chrome's bar ends it, and the debugger is
  let go.
- The engine's limits are unchanged: 40 AI calls per job, the app's spending limit, no answers for private ID fields.
- The panel must stay open while a fill runs (as for a batch today). Closing it stops the fill, and Workday keeps
  the draft.

## New paths

| Where | Path | Who | What |
|---|---|---|---|
| server | `GET /experience` | everyone, through `/ext/` | the person's `experience.json`, or `{"experience": null}` |
| server | `POST /smart-fill/record` | everyone, through `/ext/` | a finished in-Chrome run's report and AI timeline, written to `filler_fields` and `ai_calls` |

No database change: both tables exist already.

## Tests

On test data, local mock pages and test ports only; never the live app or the real database.

1. `filler/workday/test/cdp-page.test.js`: the engine through `cdp-page.js` against the mock Workday site
   (`smart-filler/mock/mock-workday.js`) in headless Chrome, with `chrome.debugger` played by a real CDP session to the
   same page: fills every step to Review, uploads the resume, picks dropdowns and boxes, and never submits. Also the
   sign-in wait (goes on once the person is in, and stops after the wait ends) and the copy check.
2. `server/test_server.py`: `/experience` gives only the person's own file; `/smart-fill/record` writes rows for
   that person only and refuses another person's application id.
3. `gateway/test_gateway.py`: both paths pass `/ext/` for a person.
4. The existing smart-filler tests still pass with the browser-safe `answers.js`.

## Built

- `filler/workday/cdp-page.js` (the page over the debugger protocol), `filler/workday/run.js` (one fill: resume,
  cover letter, experience, AI, sign-in wait, record), `filler/workday/engine/` (the copy), `sync-engine.mjs`.
- `smart-filler/src/answers.js` loads its Node-only parts only under Node, and `serverApi` takes the extension's
  headers. Nothing else in the engine changed.
- Panel: the Page-by-page filler adapter fills in this Chrome (`applyWorkdayHere`) or on the server
  (`applyWithSmartFiller`), by Settings → **Workday applications**. In a batch, after Review it waits for the page's
  confirmation or the Applied / Needs me later / Skip buttons, as with the server's window.
- Manifest: version 3.1.0, permission `debugger`. The download page has two new questions (the debugging bar, Workday
  accounts). `sync-engine.mjs` is left out of the zip.
- Server: `GET /experience`, `POST /smart-fill/record` (`filler_record.record_report`, shared with the server's runs).
  Gateway: both on the `/ext/` list.

### Tests

- `smart-filler/test/extension-workday.test.js`: the engine's copy through `cdp-page.js` on the mock Workday site in
  headless Chrome: filled to Review with nothing submitted, an Auto batch that the website doesn't approve sends
  nothing, the sign-in wait (goes on after the person signs in; stops when nobody does), Workday addresses, the copy.
- `smart-filler/test/extension-panel-workday.test.js`: the real side panel (`panel.html` and its scripts, the engine
  loaded as browser modules) fills the mock job in another tab through a stand-in `chrome.debugger` backed by a real CDP
  session: tailored resume uploaded, debugger attached to that tab only and let go, run recorded.
- `server/test_server.py` (`FillerRecordAndActivity`), `gateway/test_gateway.py` (`SmartFillerCalls`).
- On this VPS Playwright's own browser isn't installed, so the smart-filler tests that launch it fail on `dev` too; the
  new tests use the installed Chrome (`channel: 'chrome'`).

## Going live (needs the owner's go)

1. Check nothing is running (applications in progress or submitting, a smart-filler, crawl or accounts process).
2. Back up `data\jobs.db`.
3. In the live folder: `git merge --ff-only phase-3` on `dev`.
4. Restart the app (scheduled task "Job Apply (start)") and the gateway (`Restart-WebAppPool JobApply`).
5. The new version number makes every Smart Filler show "A new version is ready". People download it and replace
   their folder's files. Chrome asks once to allow the new "debugger" permission (on Reload).
