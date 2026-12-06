# Verification: 20261205-greenhouse-wide-window-12-jobs
**Result:** PASS
**Build:** none (no build step) · **Tests:** finder ℹ pass 166 ℹ fail 0; match-tests All 105 checks passed. · **Lint:** syntax-check.sh OK

| Criterion | Status | Evidence | Notes |
|---|---|---|---|
| AC-1 Wide layout collects all 60, reason end | PASS | test:finder/test/acceptance-20261205-greenhouse-wide-window-12-jobs.test.js::ac1_wide_layout_collects_all_jobs | Mock with hidden wrapper, auto list and taller details pane; 1280x720 and 1920x1080 both get 60 with reason end. |
| AC-2 Small layout still collects 60 | PASS | test:finder/test/acceptance-20261205-greenhouse-wide-window-12-jobs.test.js::ac2_small_layout_still_collects_all_jobs | 800x600, overflow auto. |
| AC-3 Load more button still works | PASS | test:finder/test/acceptance-20261205-greenhouse-wide-window-12-jobs.test.js::ac3_load_more_button_still_works | Button layout at two sizes collects 60. |
| AC-4 Extension copy gives same result | PASS | test:finder/test/acceptance-20261205-greenhouse-wide-window-12-jobs.test.js::ac4_extension_copy_matches | Extension scrollStep gives the same 60 URLs as the finder's. The two page.js files are byte-identical. |

**Notes for the owner:** The real cause differed from the intent's guess: the details pane (taller) was being scrolled instead of the results list, and the plan says so. I did not re-run the real-site check (needs your signed-in profile). The builder's output in work/20261205-greenhouse-wide-window-12-jobs/evidence/real-world-check.txt shows 12 jobs before, 278 at 1280x720 and 275 at 1920x1080 after. This is the builder's own run, not mine. The smart-filler and Workday live tests were not run, as the change touches only finder/ and filler/crawl. Untracked probe/repro scripts in finder/ are not part of the change.
