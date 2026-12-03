# Verification: 20261128-repair-uses-other-box-dates
**Result:** INCOMPLETE (1 unverified)
**Build:** none (no build step) · **Tests:** smart-filler `npm test` ℹ tests 214, ℹ pass 214, ℹ fail 0; match-tests: All 105 checks passed. · **Lint:** syntax-check.sh exit 0, no errors

| Criterion | Status | Evidence | Notes |
|---|---|---|---|
| AC-1 Missing school From: no AI call, skipped naming experience.json | PASS | test:smart-filler/test/acceptance-20261128-repair-uses-other-box-dates.test.js::test_ac1_school_from_missing_in_experience_gets_no_ai_call_and_is_skipped_naming_experience_json | Real engine and a real browser on a form with job and school boxes. The bank holds From=01/2019. The AI stand-in is never called for the school field. |
| AC-2 Job From that did not stick is repaired from its own value | PASS | test:smart-filler/test/acceptance-20261128-repair-uses-other-box-dates.test.js::test_ac2_job_from_that_did_not_stick_is_repaired_from_its_own_experience_value | The repair still runs, and `original` is the box's own experience.json value. |
| AC-3 Field outside boxes still uses bank original | PASS | test:smart-filler/test/acceptance-20261128-repair-uses-other-box-dates.test.js::test_ac3_field_outside_boxes_still_takes_its_original_from_the_bank | Behaviour outside boxes is unchanged. |
| AC-4 Needs-human message does not say "changes your saved answer" | PASS | test:smart-filler/test/acceptance-20261128-repair-uses-other-box-dates.test.js::test_ac4_needs_human_message_for_missing_school_date_does_not_say_changes_your_saved_answer | |
| Real-world: Summit Racing live Workday run stops with "not in experience.json" | UNVERIFIED | | `npm run test:workday-live` refused to start: the Gmail token fails (HTTP 400). It needs the owner to run `node accounts/src/cli.js gmail-setup`. No site was opened. |

**Notes for the owner:** The four acceptance tests pass, and so does the whole smart-filler suite (214 of 214). The two engine copies (`smart-filler/src/engine.js` and `filler/workday/engine/engine.js`) are byte-identical (checked with diff). The tests run on a generic mock form, not a Workday page, as the project rules require. The change is small: it only narrows what the AI repair is shown for job and school box fields, and `vetRepair` is untouched. The spec flags this as touching the AI repair path, so please confirm that. The live Workday check on the real Summit Racing posting has not run. Re-do the Gmail setup, then run `cd smart-filler && npm run test:workday-live` (never with `--submit`) before merging.
