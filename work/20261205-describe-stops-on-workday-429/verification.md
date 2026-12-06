# Verification: 20261205-describe-stops-on-workday-429
**Result:** PASS
**Build:** none (no build step) · **Tests:** finder: ℹ pass 158 ℹ fail 0 · **Lint:** no linter; syntax-check.sh exit 0

| Criterion | Status | Evidence | Notes |
|---|---|---|---|
| AC-1 Greenhouse job behind a 429 Workday job is described | PASS | test:finder/test/acceptance-20261205-describe-stops-on-workday-429.test.js::test_ac1_greenhouse_job_behind_workday_429_is_still_described | Uses the real Premier and Skylight URLs; Skylight description is saved, and the 429 is still recorded on the Premier job. |
| AC-2 No second request to the 429 host | PASS | test:finder/test/acceptance-20261205-describe-stops-on-workday-429.test.js::test_ac2_no_second_request_to_host_that_answered_429 | Exactly one request goes to the Workday host even with a second Premier job in line. |
| AC-3 stoppedEarly true, skipped jobs counted in remaining | PASS | test:finder/test/acceptance-20261205-describe-stops-on-workday-429.test.js::test_ac3_outcome_reports_rate_limit_and_counts_skipped_jobs_on_that_host | stoppedEarly true, remaining 1, and formatDescribe still says it stopped early. |
| AC-4 finder npm test passes | PASS | test:finder/test/acceptance-20261205-describe-stops-on-workday-429.test.js | Whole finder suite: pass 158, fail 0. |

**Notes for the owner:** The network is faked, as the spec says. The real check is to run Describe on the dashboard after merge and see Skylight get its description. The diff against main also lists other work items' files, because the branch is not rebased; only finder/src/describe.js changed for this item.
