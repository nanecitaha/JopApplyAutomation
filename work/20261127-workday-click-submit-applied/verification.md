# Verification: 20261127-workday-click-submit-applied
**Result:** INCOMPLETE (1 unverified)
**Build:** none (no build step) · **Tests:** smart-filler npm test ℹ tests 198 ℹ pass 198 ℹ fail 0 · **Lint:** syntax-check.sh rc=0 (no errors)

| Criterion | Status | Evidence | Notes |
|---|---|---|---|
| AC-1 No confirmation, no error is submitted | PASS | test:smart-filler/test/acceptance-20261127-workday-click-submit-applied.test.js::test_ac1_click_without_confirmation_is_submitted; test:smart-filler/test/acceptance-20261127-workday-click-submit-applied.test.js::test_ac1_click_with_empty_page_is_submitted | Real Alkami-style page text and empty page both return submitted. Reason text is "Clicked Submit; on Workday a Submit click counts as Applied." (plan wording), not the spec's "Workday showed no error."; the test only checks it starts with "Clicked Submit;". |
| AC-2 Confirmation text is submitted/confirmed | PASS | test:smart-filler/test/acceptance-20261127-workday-click-submit-applied.test.js::test_ac2_confirmation_text_is_submitted_confirmed | Three realistic thank-you texts give "The site confirmed the application." |
| AC-3 Workday error text is needs_human | PASS | test:smart-filler/test/acceptance-20261127-workday-click-submit-applied.test.js::test_ac3_error_text_after_click_is_needs_human; test:smart-filler/test/acceptance-20261127-workday-click-submit-applied.test.js::test_ac3_captcha_or_email_code_after_click_still_submitted | Error text gives needs_human "The site did not take it: ..."; CAPTCHA/email text alone is submitted, as the owner decided (concern 5). |
| AC-4 Old message gone | PASS | test:smart-filler/test/acceptance-20261127-workday-click-submit-applied.test.js::test_ac4_old_message_gone | Greps both folders. |
| AC-5 Extension copy identical | PASS | test:smart-filler/test/acceptance-20261127-workday-click-submit-applied.test.js::test_ac5_extension_copy_identical_and_has_afterSubmit; test:smart-filler/test/workday-plain.test.js::the extension's copy of the engine matches smart-filler/src | |
| AC-6 README wording | PASS | test:smart-filler/test/acceptance-20261127-workday-click-submit-applied.test.js::test_ac6_readme_says_workday_click_counts_as_applied | Status table, Auto Submit rules and Workday paragraph checked. |
| AC-7 Owner's --submit run | UNVERIFIED | | owner's run. Agents never pass --submit. |

**Notes for the owner:** Live Workday run without --submit (2026-11-27T17-33, pass 4 fail 1 skipped 3): the failure is not caused by this change. Alkami and Green Dot are already applied (Green Dot shows "You applied for this job", so no Apply button and "no Next button found"); Highmark stops on the known on-hold school bug. The change only runs after a Submit click, which the live test never makes. I did not re-run the live test. The "no-error" reason text differs slightly from the spec's wording (see AC-1); behaviour is the same. Risk remains as flagged: a silent Workday failure or a CAPTCHA/email code after Submit now counts as Applied and is not retried.

Owner-approved test change: the owner said "Yes" in chat on 2026-11-27 to changing two locked tests (error text after the click now expects needs_human; the CAPTCHA/email-code test drops its error case), recorded in plan.md Divergences.
