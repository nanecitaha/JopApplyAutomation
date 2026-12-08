# Verification: 20261208-autosave-overwrites-bank
**Result:** PASS
**Build:** none (no build step) · **Tests:** acceptance file 4 pass, 0 fail; match-tests "All 105 checks passed." · **Lint:** syntax-check.sh exit 0 (no linter)

| Criterion | Status | Evidence | Notes |
|---|---|---|---|
| AC-1 Submit sends nothing that overwrites state "CA" | PASS | test:filler/test/acceptance-20261208-autosave-overwrites-bank.test.js::test_ac1_submit_does_not_overwrite_saved_state | Real content.js and match.js in a real browser; bank state="CA", options include "Cà Mau". Submit and Save send no State item other than "CA". |
| AC-2 State fill not reported as filled | PASS | test:filler/test/acceptance-20261208-autosave-overwrites-bank.test.js::test_ac2_fill_not_reported_as_plain_filled | Fill status is not "filled". |
| AC-3 Hand-picked "California" is saved | PASS | test:filler/test/acceptance-20261208-autosave-overwrites-bank.test.js::test_ac3_hand_picked_value_is_saved | Exactly one State item, answer "California". |
| AC-4 match-tests passes | PASS | test:filler/test/acceptance-20261208-autosave-overwrites-bank.test.js::test_ac4_match_checks_still_pass | Runs match-tests.js; 105 checks passed (79 or more required). |

**Notes for the owner:** Only Chrome's extension APIs are faked in the tests. The filler code itself is real. No Workday code is touched, so no live Workday run was needed. The plan notes a side effect: on a "to verify" card, the "Different question" button is the wrong choice for this case. Pick the right option in the field instead.
