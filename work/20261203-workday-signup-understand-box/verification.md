# Verification: 20261203-workday-signup-understand-box
**Result:** INCOMPLETE (1 unverified)
**Build:** none (no build step) · **Tests:** accounts npm test: ℹ pass 38 ℹ fail 0 · **Lint:** syntax-check.sh exit 0, no output

| Criterion | Status | Evidence | Notes |
|---|---|---|---|
| AC-1 "I understand" under a data-use notice is ticked, no AI | PASS | test:accounts/test/acceptance-20261203-workday-signup-understand-box.test.js::test_ac1_i_understand_box_under_a_data_use_notice_is_ticked_without_the_ai | Passed on my run. |
| AC-2 accepting terms off: not ticked, Needs you naming the box | PASS | test:accounts/test/acceptance-20261203-workday-signup-understand-box.test.js::test_ac2_with_accepting_terms_off_the_box_stays_unticked_and_the_job_stops_naming_it | |
| AC-3 "I understand" under marketing text never ticked | PASS | test:accounts/test/acceptance-20261203-workday-signup-understand-box.test.js::test_ac3_an_i_understand_box_under_marketing_text_is_never_ticked | |
| AC-4 one retry after "check the box" refusal, exactly two clicks | PASS | test:accounts/test/acceptance-20261203-workday-signup-understand-box.test.js::test_ac4_after_a_check_the_box_refusal_a_data_use_box_is_ticked_and_create_account_clicked_once_more | |
| AC-5 marketing or personal box stays unticked, one click, Needs you | PASS | test:accounts/test/acceptance-20261203-workday-signup-understand-box.test.js::test_ac5_a_marketing_alerts_texts_or_personal_box_the_site_demands_stays_unticked_and_the_job_stops_naming_it | |
| AC-6 site that keeps refusing gets at most two clicks | PASS | test:accounts/test/acceptance-20261203-workday-signup-understand-box.test.js::test_ac6_a_site_that_keeps_refusing_gets_at_most_two_clicks_and_the_job_stops_naming_the_box | |
| AC-7 AI checkbox question unchanged | PASS | test:accounts/test/acceptance-20261203-workday-signup-understand-box.test.js::test_ac7_the_ai_checkbox_question_is_unchanged | Also `git diff main -- server/` printed nothing (0 lines). |
| AC-8 both signup.js copies identical | PASS | test:accounts/test/acceptance-20261203-workday-signup-understand-box.test.js::test_ac8_the_extension_copy_is_identical | `diff accounts/src/signup.js filler/workday/accounts/signup.js` printed nothing. |
| AC-9 existing account tests still pass | PASS | test:accounts/test/signup.test.js::a terms box is ticked only when accepting is turned on; test:accounts/test/signup.test.js::AI cannot bypass disabled consent or turn required personal facts into terms | Full accounts suite: pass 38 fail 0. |
| AC-10 live Acxiom sign-up, no "check the box" error | UNVERIFIED | | Acxiom account now exists, so the sign-up cannot be re-run live (spec concern 4). Live run 1 (data/smart-filler/live/2026-12-04T01-18-34-042Z) log shows the first pass left the box unticked, then "The site asked for the box "I understand" to be ticked. Ticked it and trying once more." and Acxiom accepted. That was before the reader fix. The fixed first-pass rule was checked on the live form read-only (evidence/live-acxiom-form-2026-12-04.md), not through a real sign-up. Run 2 skipped the sign-up check. The live tests need WORKDAY_LIVE_RUN, so they are not cited. I did not re-run the live command. |
| AC-11 README and docs describe the rule and the retry | PASS | test:accounts/test/acceptance-20261203-workday-signup-understand-box.test.js::test_ac11_readme_and_site_accounts_doc_describe_the_i_understand_rule_and_the_one_retry | README.md line 162 and docs/site-accounts.md line 16 read correctly. |

**Notes for the owner:**
- Owner-approved test change: a trailing comment naming src/cli.js was removed from smart-filler/test/live/acceptance-20261203-workday-signup-understand-box.test.js (owner said "Yes, unlock it" in chat on 2026-12-04). It broke the older 20261123 test_ac2.
- smart-filler/test/acceptance-20261123-workday-real-url-tests.test.js::test_ac3_postings_list_has_2_or_3_workday_postings fails on origin/main too (postings.json has 4 postings since PR #53). This is the builder's claim; I did not re-run it. It is not caused by this change.
- Live run 2 stopped on a non-compete question (tier 2 rule), not because of this change. Highmark sign-in is on hold.
- The full smart-filler npm test was not re-run by me. I did not use the extension-copy test named in the plan, because that file does not exist. AC-8 is covered by the acceptance test and the diff.
- The new rule has been seen working on the real Acxiom site only through the retry (run 1). The first-pass rule is proven locally and by a read-only check of the live form.
