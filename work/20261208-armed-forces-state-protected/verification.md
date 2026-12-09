# Verification: 20261208-armed-forces-state-protected
**Result:** FAIL (1 failing)
**Build:** none (no build step) · **Tests:** acceptance file 8 pass, 0 fail; full smart-filler npm test (builder-reported, not re-run by me) 249 pass, 3 fail; live Workday run (builder-reported) pass 6, fail 2 · **Lint:** syntax-check ran, no errors

| Criterion | Status | Evidence | Notes |
|---|---|---|---|
| AC-1 State list is ordinary and not protected, in both recovery.js copies | PASS | test:smart-filler/test/acceptance-20261208-armed-forces-state-protected.test.js::test_ac1_state_list_is_ordinary; test:smart-filler/test/acceptance-20261208-armed-forces-state-protected.test.js::test_ac1_recorded_workday_state_list_is_ordinary | Each test runs against both copies; the copies are byte-identical (diff). |
| AC-2 Veteran / Armed Forces question stays protected and identity | PASS | test:smart-filler/test/acceptance-20261208-armed-forces-state-protected.test.js::test_ac2_armed_forces_veteran_question_stays_identity | Both copies. |
| AC-3 "Veteran status" with protected-veteran options stays protected | PASS | test:smart-filler/test/acceptance-20261208-armed-forces-state-protected.test.js::test_ac3_veteran_status_stays_protected | Both copies. |
| AC-4 npm test and test:workday-live both print fail 0 | FAIL | | Live run printed pass 6, fail 2, and the full npm test printed fail 3 (builder-reported; I did not re-run either, the live one on purpose). |

**Notes for the owner:**
- AC-4 is not met as written. The fix itself is proven by AC-1 to AC-3.
- npm test: 1 of the 3 failures is the postings.json count test. That file and test are the same as on main, so it was already failing. The other 2 were a missing Python setup in this workspace and passed after the link.
- Live run, no --submit: Acxiom and Flexera reached Review. Highmark failed because the job is closed and its account was already marked needs_human. Summit stopped on My Experience From/To dates. None of these touch State. State was never asked on any posting, so the real-world check (State shows California at Review) was NOT done.
- This changes an AI safety check (protected questions), so you must approve it. A veteran question whose only "armed forces" words are in military-mail state options is no longer caught from the options alone.
- server/ai.py has the same option-reading logic and is not changed.
