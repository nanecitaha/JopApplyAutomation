# Verification: 20261203-double-batch-start
**Result:** PASS
**Build:** none (no build step) · **Tests:** acceptance file ℹ pass 3 ℹ fail 0; match-tests All 105 checks passed. · **Lint:** syntax-check.sh passed (exit 0)

| Criterion | Status | Evidence | Notes |
|---|---|---|---|
| AC-1 two calls 50 ms apart start one batch, no null crash | PASS | test:filler/test/acceptance-20261203-double-batch-start.test.js::test_ac1_two_clicks_start_one_batch_and_no_null_crash | Runs the real panel code; asserts one /batch/start, no unhandled errors, no "Cannot set properties of null" message. |
| AC-2 failed start lets a later start run | PASS | test:filler/test/acceptance-20261203-double-batch-start.test.js::test_ac2_failed_start_lets_a_later_start_run | ok:false first, button re-enabled, second call reaches server and runs the batch. |
| AC-3 single click behaves as before | PASS | test:filler/test/acceptance-20261203-double-batch-start.test.js::test_ac3_single_click_batch_unchanged | Exact message list compared with the pre-change capture; one /batch/start. |

**Notes for the owner:** The fix is a "starting" guard in filler/panel/panel.js that also disables the Start button until the start finishes or fails. Only the filler/panel part changed for this item, and the Workday live test was not needed. Not run: the other parts' suites (finder, accounts, smart-filler, server). The branch diff against main also lists unrelated Workday signup files; those are not part of this item. The CLAUDE.md figure for match-tests (79 checks) is out of date, since it now shows 105.
