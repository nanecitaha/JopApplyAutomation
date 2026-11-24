# Verification: 20261123-yes-option-adds-claim
**Result:** PASS
**Build:** none (no build step) · **Tests:** match-tests `All 105 checks passed.`; smart-filler `ℹ tests 288 ℹ pass 288 ℹ fail 0`; finder `ℹ pass 152 ℹ fail 0` · **Lint:** no linter; `.claude/scripts/syntax-check.sh` ran clean

| Criterion | Status | Evidence | Notes |
|---|---|---|---|
| AC-1 Sponsorship option and "Yes, no restriction." never chosen | PASS | test:smart-filler/test/acceptance-20261123-yes-option-adds-claim.test.js::test_ac1_datadog_real_options_saved_yes_and_yes_sponsorship_never_picks_yes_no_restriction | Runs the real content script in headless Chrome on a local page; select and radio variants and the "left unchosen" status checks are in the same file (23/23 pass). |
| AC-2 Quick check prints undefined | PASS | test:smart-filler/test/acceptance-20261123-yes-option-adds-claim.test.js::test_ac2_the_quick_check_prints_undefined_instead_of_the_sponsorship_option | I also ran the intent's node -e command: it prints `undefined`. |
| AC-3 Plain Yes options still picked | PASS | test:smart-filler/test/acceptance-20261123-yes-option-adds-claim.test.js::test_ac3_saved_yes_still_picks_a_plain_yes_option | "Yes", "Yes, I agree", "Y" picked. |
| AC-4 -1 for crowded real lists; saved No still picks the single No option | PASS | test:smart-filler/test/acceptance-20261123-yes-option-adds-claim.test.js::test_ac4_saved_no_still_picks_the_one_no_option_in_each_real_list; test:smart-filler/test/acceptance-20261123-yes-option-adds-claim.test.js::test_ac4_gitlab_real_question_saved_sponsorship_yes_is_left_for_the_ai_or_the_person | Uses real option lists from Datadog, GitLab, Coinbase, Airbnb, Dropbox, Brex, Databricks (fixture file). Per-list -1 tests also pass. |
| AC-5 match-tests passes with new count; smart-filler fail 0 | PASS | test:smart-filler/test/acceptance-20261123-yes-option-adds-claim.test.js::test_ac5_match_tests_pass_and_count_the_new_checks | match-tests prints `All 105 checks passed.` (79 before + 26). Full smart-filler suite: 288 pass, 0 fail. |

**Notes for the owner:** The fix is 5 added lines in `bestOption` (`filler/lib/match.js`). A saved "Yes" now picks nothing when two or more "Yes, ..." options exist and none is a plain "Yes". The field then goes to the AI or to you. The fix did not break the other smart-filler tests (the "same question" callers), and the finder suite also passes. I did not run the server tests or the accounts tests. Expect a few more fields handed to the AI or to you on forms like Datadog and GitLab. That is intended.
