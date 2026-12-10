# Verification: 20261209-short-answers-exact-only
**Result:** INCOMPLETE (1 unverified)
**Build:** none (no build step) · **Tests:** acceptance 10 pass, 0 fail; match-tests "All 105 checks passed." · **Lint:** syntax-check.sh no errors

| Criterion | Status | Evidence | Notes |
|---|---|---|---|
| AC-1 "No" does not pick Séno | PASS | test:filler/test/acceptance-20261209-short-answers-exact-only.test.js::test_ac1_no_does_not_pick_seno | real bestOption returns -1 |
| AC-2 "N" does not pick Hà Nội | PASS | test:filler/test/acceptance-20261209-short-answers-exact-only.test.js::test_ac2_n_does_not_pick_ha_noi | returns -1 |
| AC-3 Yes/No short forms | PASS | test:filler/test/acceptance-20261209-short-answers-exact-only.test.js::test_ac3_yes_no_short_forms | No=1, N=1, Y=0 |
| AC-4 CA picks California | PASS | test:filler/test/acceptance-20261209-short-answers-exact-only.test.js::test_ac4_ca_picks_california | index 3 |
| AC-5 CA with only provinces gives -1 | PASS | test:filler/test/acceptance-20261209-short-answers-exact-only.test.js::test_ac5_ca_with_only_provinces_picks_nothing | |
| AC-6 NY picks New York | PASS | test:filler/test/acceptance-20261209-short-answers-exact-only.test.js::test_ac6_ny_picks_new_york | |
| AC-7 exact match ignores case | PASS | test:filler/test/acceptance-20261209-short-answers-exact-only.test.js::test_ac7_exact_match_ignores_case | |
| AC-8 longer answers unchanged | PASS | test:filler/test/acceptance-20261209-short-answers-exact-only.test.js::test_ac8_longer_answers_unchanged | |
| AC-9 match-tests pass, N >= 79 | PASS | test:filler/test/acceptance-20261209-short-answers-exact-only.test.js::test_ac9_match_tests_all_pass | this test runs match-tests.js; I also ran it: All 105 checks passed. |
| AC-10 bestOption no longer calls legacyNormalize | PASS | test:filler/test/acceptance-20261209-short-answers-exact-only.test.js::test_ac10_best_option_does_not_call_legacy_normalize | I also read the diff: no call in bestOption |
| Real-world: Workday live run ends fail 0 | UNVERIFIED | | The saved log (evidence/workday-live.log, not re-run by me) ends "fail 2": Highmark Health posting is closed ("no longer open") and the Highmark sign-in check fails with it. Acxiom and Flexera reached Review; Summit Racing stopped for missing From/To dates. Needs a re-run with an open posting. |

**Notes for the owner:** The matcher change works on every acceptance example. Two things to know. (1) The live Workday run did not end "fail 0": the two failures are tied to one Highmark posting that is closed, which looks unrelated to this change, but I could not prove that, so the real-world check is open. Summit Racing also stopped on missing From/To dates in My Experience; the log does not show whether this change caused that. (2) The code departs from requirement 1: a short yes/no answer with no exact option can still pick one option starting with "No, ..." or "Yes, ...". The plan's Divergences explain it (10 existing match checks need it). "Séno" and "Hà Nội" are still never picked. The Greenhouse AtriCure real-list check was not separately run by me.

## Builder note: the live run's 2 failures were there before this change
The live run records in `data/smart-filler/live/` from 2026-12-09 (runs 01-19-29, 01-22-37 and 01-27-17 UTC, all
before this branch existed) show the same results for the same postings:
- Highmark Health: `closed`, "The job is no longer open." (this causes both failing checks, AC-5 and AC-6 of the live suite)
- Summit Racing Equipment: `needs_human`, "My Experience: required field(s) left for you: From; To (Actual or Expected)"

This run (2026-12-10T01-02-19-872Z) matches them exactly. Acxiom and Flexera reached Review in both. The Highmark
posting in `smart-filler/test/live/postings.json` needs replacing with an open one before the live run can end `fail 0`.
