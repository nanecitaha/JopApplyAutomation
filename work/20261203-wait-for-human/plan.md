---
id: 20261203-wait-for-human
---

# Plan: Wait for human response (Workday Smart Filler)

## Approach
Plain language: the engine gets one optional "ask a person" hook. Every place where a Workday job would end as
Needs you goes through one helper. With no hook (the switch off, the server's own window, every existing test) the
helper ends the job exactly as today. With the hook, it asks; on "continue" the engine reads the page again and goes
round its page loop once more; on anything else it ends the job as today, with the same reason. In Chrome, `run.js`
builds the hook: it brings the tab and window to the front and shows a "wait" question in the panel's existing ask
box, with a countdown and the two buttons. The panel gets the switch, the minutes box and the pause box on the Run
screen.

Technical:
- **Engine (`smart-filler/src/engine.js`, `fillRun`).** New option `waitForHuman` (default `null`). A local
  `halt(status, reason)` helper replaces every `return result('needs_human', …)` in `fillRun` (20 sites, plus the
  sign-in one at 2119 whose status may be `needs_human`, plus "Too many pages"). Each site becomes
  `{ const out = await halt('needs_human', X); if (out) return out; continue pages; }` with the page loop labelled
  `pages:`. `halt`:
  - status not `needs_human`, or no hook: `return result(status, reason)` (unchanged behaviour);
  - otherwise records `{ reason, startedAt }`, emits audit `wait.started`, calls the hook, records `endedAt` and
    `outcome`, emits `wait.ended`;
  - outcome `continued`: resets the per-run retry counters (`stuck`, `signIns`, `reloads`, `ctx.entryClicks`), gives
    the loop a fresh page budget (`limit = turn + 1 + maxPages + 6`, so "Too many pages" can wait too), re-reads the
    page with `settle(page, state)`, returns `null` (the site then `continue`s the loop);
  - any other outcome, or a hook that throws: `return result('needs_human', note ? reason + ' ' + note : reason)`.
  The loop condition moves into the body: `for (let turn = 0; ; turn++) { if (turn >= limit) { …halt('Too many pages.')… } … }`.
  Every result (stopped or not) carries `waits: [{ reason, startedAt, endedAt, outcome }]` (empty when none). The
  page history, audit and `ctx` are kept across a wait, not restarted. Review/Submit checks are untouched: a continue
  only re-enters the same loop, so every check after it is the one that runs today.
- `node filler/workday/sync-engine.mjs` copies it to `filler/workday/engine/engine.js`.
- **`filler/workday/run.js`.** New options `waitMinutes = 0` (0 = off) and `focus = null`. When `waitMinutes > 0` and
  `ask` is given, passes `waitForHuman` to `fillApplication`:
  1. `deadline = Date.now() + waitMinutes*60000` (a fresh full countdown each call, AC-5);
  2. `focus?.()` brings the tab and its window to the front (the panel passes
     `chrome.tabs.update(tabId,{active:true})` + `chrome.windows.update(windowId,{focused:true})`);
  3. `ask({ kind: 'wait', text: reason, deadline, signal })`;
  4. polls every second, like `waitForVerification`: `stop.stopped` or `page.isClosed()` → abort the ask, outcome
     `closed`; answer `{ done: true }` → `continued`; answer `null` before the deadline → `skipped`; deadline
     reached → `timed_out` with note `(nobody answered in N minutes)`.
  `say()` logs each wait's end. The record sent to `/smart-fill/record` carries `waits` in `report` (the server
  ignores keys it doesn't read; no server change). `SIGN_IN_WAIT_MS` and `waitForVerification` are untouched (AC-13).
- **`filler/panel/panel.js`.**
  - `askInPanel` gets kind `wait`: text "Needs you: <reason>", no input box, a countdown line (mm:ss, ticking every
    second), buttons "I fixed it, continue" (→ `{ done: true }`) and "Skip now" (→ `null`), and the ask's own
    deadline as its time limit instead of the fixed 10 minutes. Other kinds keep 10 minutes.
  - Run screen: "Wait for me" check box (`#waitForMe`), minutes box (`#waitMinutes`, 1–30, default 5), and
    "Pause between Auto jobs (seconds)" (`#autoDelay`, moved from Settings, 5–60). Saved on change in
    `chrome.storage.local` under `runPrefs`, restored on open. A note beside the switch (`#waitNote`) shows while
    `workdayWhere` is `server`: "Waiting works only when Workday fills in this Chrome."
  - `applyWorkdayHere` passes `waitMinutes` (0 when the box is off) and `focus`.
  - `batchLoop`: `JAFLimits.tripReason(jobWatch, Date.now(), JAFLimits.limitsFor(waitOn ? minutes : 0))`.
  - `autoDelay` taken off Settings (`saveSettings`, `loadSettings`, `WEBSITE_SETTINGS`); the Run box value wins over
    the website's value on this Chrome (see concern below).
- **`filler/lib/limits.js`.** `limitsFor(waitMinutes)`, `clampPause(seconds)`, `clampWaitMinutes(minutes)`.
- **Docs.** `docs/no-stop-filler.md` (line 7 and the step 6 timers) and `README.md` (Needs you list, Smart Filler
  section).

## Interface
- `fillApplication(page, { …, waitForHuman })` (engine, both copies). `waitForHuman(reason: string) ->
  Promise<{ outcome: 'continued' | 'skipped' | 'timed_out' | 'closed', note?: string }>`. Called only where the run
  would end as `needs_human`. Result: `{ …, waits: [{ reason, startedAt, endedAt, outcome }] }` on every return.
  Audit events `wait.started { reason }` and `wait.ended { reason, outcome }`.
- `fillWorkday({ …, waitMinutes = 0, focus = null })` (`filler/workday/run.js`). `ask` is called with
  `{ kind: 'wait', text, deadline, signal }`. `SIGN_IN_WAIT_MS` stays `600000`.
- `JAFLimits.limitsFor(waitMinutes) -> { quietMs, totalMs }`: `{ 90000 + m*60000, 480000 + m*60000 }`; 0, missing or
  not a number → the plain `LIMITS`.
- `JAFLimits.clampPause(seconds) -> integer 5..60` (3 → 5, 90 → 60, 1 → 5, not a number → 15).
- `JAFLimits.clampWaitMinutes(minutes) -> integer 1..30` (not a number → 5).
- Panel elements on `#run`: `#waitForMe` (checkbox), `#waitMinutes` (number), `#waitNote`, `#autoDelay` (number);
  `#autoDelay` is no longer inside `#settings`. Ask box kind `wait` shows `#askCountdown`, `#askOk` "I fixed it,
  continue", `#askSkip` "Skip now".

## Size budget
- Files to change: 10 (engine.js + its copy, run.js, panel.js, panel.html, panel.css, limits.js, README.md,
  docs/no-stop-filler.md, plus the acceptance test).
- Lines added/removed: ~220 code and docs (engine ~60 incl. the 20 rewritten return lines, run.js ~40, panel ~80,
  limits ~15, docs ~25), plus the copy and the tests.
- New libraries: none.

## Steps (in order)
1. `filler/lib/limits.js`: `limitsFor`, `clampPause`, `clampWaitMinutes`.
2. `smart-filler/src/engine.js`: `waitForHuman` option, `halt` helper, labelled loop, `waits` in the result; then
   `node filler/workday/sync-engine.mjs`.
3. `filler/workday/run.js`: the hook, focus, waits in the report.
4. `filler/panel/panel.html`, `panel.css`, `panel.js`: Run-screen boxes, `runPrefs`, ask kind `wait` with
   countdown, `autoDelay` moved, `limitsFor` in `batchLoop`.
5. `README.md`, `docs/no-stop-filler.md`.
6. Tests, syntax check, `npm run test:workday-live` (switch off: unchanged), verifier, PR.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | test reads `panel.html`/`panel.js`: the boxes exist in `#run` with their defaults and are saved/restored in `runPrefs`; owner checklist in verification.md |
| AC-2 | engine test on a generic local page that stops, no hook: `needs_human` at once, `waits` empty; `npm run test:workday-live` passes (switch off) |
| AC-3 | engine test: the hook is called with the stop's reason and the run doesn't end before it answers; run.js test with a fake transport/ask: `ask` gets kind `wait`, the reason and a deadline `minutes` ahead, `focus` is called; owner checklist |
| AC-4 | engine test: the hook fixes the page (fills the field) and answers `continued`; the run goes on to Review (`ready`) |
| AC-5 | engine test: page still broken, hook answers `continued` then `skipped`: called twice; run.js test: second deadline is a full `minutes` from the second call |
| AC-6 | engine test: `skipped` → `needs_human` with the same reason; `timed_out` with note → reason ends with "(nobody answered in N minutes)" |
| AC-7 | engine test: `closed` ends the run; run.js: `stop.stopped` during a wait → outcome `closed`, status `stopped` |
| AC-8 | engine test: after `continued` on a page whose required field is still empty, a submit run does not submit |
| AC-9 | engine test: `waits` lists reason, startedAt, endedAt, outcome; audit has `wait.started`/`wait.ended` |
| AC-10 | `clampPause` unit test; panel.html test: `#autoDelay` in `#run`, not in `#settings`, min 5 max 60 |
| AC-11 | `limitsFor` unit test |
| AC-12 | test greps README.md and docs/no-stop-filler.md |
| AC-13 | `SIGN_IN_WAIT_MS === 600000`; ask kinds other than `wait` keep the 10-minute timer (source check) |

Tests go in `smart-filler/test/acceptance-20261203-wait-for-human.test.js`. The engine tests use a plain generic
HTML page served locally (owner allowed non-Workday cases, concern 6), never Workday markup.

## Risks
- Riskiest step: rewriting the ~22 `needs_human` returns. A site inside the inner Next-retry loop must `continue
  pages`, not the inner loop; a missed site would just end as today (no harm), a wrong one could loop. Mitigation:
  with no hook, `halt` returns `result(...)` so behaviour is identical; the live run checks that.
- An endless loop on continue: impossible without a person, because each continue needs a button press, and each
  wait times out.
- What could break: the panel's Settings screen for a linked copy (it hid `autoDelay`'s label; the line goes).
- The website's own "Pause between Auto jobs" box (`finder/`, range 1–600) still exists and still sends `autoDelay`.
  `finder/` is not in the spec's areas, so it isn't changed. The Run box saves on this Chrome and wins over the
  website's value here. **Flagged for the owner** at plan approval: leave the website box (recommended, no extra
  scope), or remove/limit it in a follow-up.

## Options considered and rejected
- Waiting at each of the 20 return sites separately: more code, easy to miss one. One helper instead.
- Wrapping `fillRun` and restarting it on continue: would lose page history and audit (the spec says keep them) and
  re-open the URL.
- A new panel box for the wait: the existing ask box already does ask-and-wait; reused with a countdown.
- Server window route: out of scope (owner, 2026-12-03).

## Rollback
Turn "Wait for me" off (the default): behaviour is as today. Or revert the PR on GitHub.

## Divergences
- **Owner-approved test change** (owner in chat, 2026-12-03: "Yes, finish it", after the Orchestrate session relayed "do what ever is needed"; this replaces the owner's earlier "No, stop here"). The locked file `smart-filler/test/acceptance-20261203-wait-for-human.test.js` had a fake Review page (a heading and a Submit button only) that the engine never recognises, even with the switch off (reproduced: "No application form and no Apply button on the page."). The test-writer added plain "Step 1 of 2" / "Step 2 of 2" lines to the fake pages (no Workday markup); no assertion changed. The engine was not changed for it.
- Size: budget ~220 lines of code and docs; actual 172 added / 52 removed outside tests, the engine copy and work/ (`git diff --shortstat`: 12 files, 836+/78- in all, mostly the 430-line test and the engine copy).
- The Run-screen pause box saves on this Chrome (`autoDelayHere`) and wins over the website's value; the website's own pause box (`finder/`, 1–600) is unchanged (owner approved the plan with this flagged).

## Progress
- 2026-12-03 Plan committed
- 2026-12-03 Owner approved the plan in chat ("Approve"); website pause box left as is (follow-up)
- 2026-12-03 Acceptance tests committed (24 tests, all failing before the build)
- 2026-12-03 Built: limits helpers, engine wait hook (+ copy), run.js wait, panel Run-screen boxes and countdown, docs. New tests: 22 of 24 pass.
- 2026-12-03 Blocked: test_ac4_continue_after_the_person_fixes_it_carries_on_to_review and test_ac4_continue_in_auto_goes_through_the_usual_submit fail because their test Review page (heading + Submit, no step bar, no fields) is not recognised by the engine even with the switch off (reproduced: "No application form and no Apply button on the page."). Asked the owner to let the test-writer fix that page; owner said "No, stop here". Build stopped; no verify, no PR.
- 2026-12-03 Resumed: owner said "Yes, finish it"; test-writer fixed the fake Review page (24/24 pass)
- 2026-12-03 Tests: smart-filler `npm test` ℹ tests 238 ℹ pass 238 ℹ fail 0; match-tests "All 105 checks passed."; syntax-check clean
- 2026-12-03 Live run 1 (old postings, before PR #53): ℹ pass 3 ℹ fail 2 ℹ skipped 6, same as main's run an hour earlier (Alkami already applied; Highmark sign-in bug, on hold)
- 2026-12-03 Merged origin/main (PR #53 new postings). Live run 2 (2026-12-03T23-54-34-700Z): ℹ tests 11 ℹ pass 3 ℹ fail 3 ℹ skipped 5. Flexera filled to Review (ready). Acxiom: account sign-up refused ("Please check the box to continue", account creator). Highmark: "Still on the sign-in form after signing in" (on-hold bug). Neither path touches this change.
- 2026-12-03 Verify round 1: FAIL (INCOMPLETE: every AC passes; the live Workday run is not green for reasons outside this change; owner to decide)
- 2026-12-03 Simplifier: no changes. Closed out (status: done); PR opened
