# Verification: 20261208-ca-picks-ca-mau
**Result:** INCOMPLETE (1 unverified)
**Build:** none (no build step) · **Tests:** match-tests.js `All 105 checks passed.`; 4 acceptance tests, each `# pass 1 # fail 0` · **Lint:** `.claude/scripts/syntax-check.sh` exit 0

| Criterion | Status | Evidence | Notes |
|---|---|---|---|
| AC-1 "CA" picks California among states and Cà Mau / Cao Bằng | PASS | test:filler/test/acceptance-20261208-ca-picks-ca-mau.test.js::test_ac1_ca_picks_california_not_ca_mau | Calls the real JAFMatch.bestOption with the spec's exact list. A second test uses a longer mixed US/Vietnam list. |
| AC-2 "CA" with only Cà Mau / Cao Bằng returns -1 | PASS | test:filler/test/acceptance-20261208-ca-picks-ca-mau.test.js::test_ac2_ca_with_only_vietnamese_provinces_picks_nothing | Asserts -1 exactly. |
| AC-3 "NY" picks New York | PASS | test:filler/test/acceptance-20261208-ca-picks-ca-mau.test.js::test_ac3_ny_picks_new_york | Real matcher; Nevada and New Jersey are distractors. |
| AC-4 match-tests still pass | PASS | test:filler/test/acceptance-20261208-ca-picks-ca-mau.test.js::test_ac4_match_tests_still_pass | Runs match-tests.js, requires at least 79 checks. I also ran it directly: `All 105 checks passed.` |
| Real-world check: AtriCure Greenhouse State list filled with bank answer "CA" | UNVERIFIED | | Needs a real Greenhouse form fill in the extension. Not done here. The tests use hand-made lists. |

**Notes for the owner:**
- The fix is confined to `filler/lib/match.js`: it adds a US state/territory code map, and one- or two-letter answers no longer match on accent-stripped first words.
- smart-filler shares this matcher. I did not rerun its full suite (slow). The builder reported 241 pass and 3 fail. Two failures were because this worktree has no server/venv, and they pass with the main venv on PATH. The third is the postings-list count test, in a file this branch does not change. I did not check those claims.
- I did not rerun the live Workday run. I read the builder's log at /private/tmp/claude-501/s/918488265275/scratchpad/wd-live.log. It ends with "live exit 1" and a failed-vs-ready assertion. The builder says Acxiom reached Review, Flexera timed out, Highmark was closed and Summit stopped on work-experience dates. None of these is a State problem. No acceptance criterion depends on this run, and I cite none of it.
- Workday's address step still reads the bank answer, so the owner needs to correct that answer (out of scope in the spec).
