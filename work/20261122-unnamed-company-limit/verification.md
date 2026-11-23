# Verification: 20261122-unnamed-company-limit
**Result:** PASS
**Build:** none (no build step) · **Tests:** acceptance file Ran 5 OK; test_server.py Ran 146, 3 failures (the known pre-existing `test_server.Answers` ones) · **Lint:** syntax-check.sh exit 0

| Criterion | Status | Evidence | Notes |
|---|---|---|---|
| AC-1 Three unnamed jobs on three boards, limit 2: batch of 3 plans 3, no notice | PASS | test:server/test_acceptance_20261122_unnamed_company_limit.py::test_ac1_a_batch_of_3_from_3_unnamed_companies_plans_3 | Uses real store.start_batch on a real DB; asserts planned 3 and notice None |
| AC-1 After one application each to alpha and beta, gamma is offered next | PASS | test:server/test_acceptance_20261122_unnamed_company_limit.py::test_ac1_after_alpha_and_beta_gamma_is_still_offered | Real applications rows with no company; next_eligible returns gamma |
| AC-2 Two applications to unnamed alpha hold back a third alpha job | PASS | test:server/test_acceptance_20261122_unnamed_company_limit.py::test_ac2_two_alpha_applications_hold_back_a_third_alpha_job | Alpha3 is skipped, gamma offered, batch plans 1 with the shortfall notice |
| AC-3 Existing per-company tests still pass | PASS | test:server/test_server.py::test_per_company_limit; test:server/test_acceptance_20261122_unnamed_company_limit.py::test_ac3_a_named_company_on_two_boards_still_shares_one_limit | The full test_server.py run shows only the 3 Answers failures listed in CLAUDE.md as failing on main. The added test shows a named company on two boards still shares one limit. |

**Notes for the owner:** This changes the per-company daily limit, which is an Auto Submit rule, so you need to agree to it. Named companies count as before. Only jobs with no company name now count under their own board (for example lever/gamma). The test_server.py failures are the 3 already listed for main. I did not re-run the other server test files. The plan's progress log says they were run singly with only the known failures. The git diff against the current main also shows launcher and first_admin changes. That is because main has moved on since this branch was made, and the branch did not add them.
