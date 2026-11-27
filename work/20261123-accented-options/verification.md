# Verification: 20261123-accented-options
**Result:** PASS
**Build:** none (no build step) · **Tests:** smart-filler 196/196 pass, finder 155/155 pass, match checks "All 105 checks passed." · **Lint:** syntax-check.sh clean (no output, exit 0)

| Criterion | Status | Evidence | Notes |
|---|---|---|---|
| AC-1 Both School cases select Universidad de Malaga / Málaga | PASS | test:smart-filler/test/acceptance-20261123-accented-options.test.js::test_ac1_saved_malaga_with_accent_on_plain_list_picks_universidad_de_malaga; test:smart-filler/test/acceptance-20261123-accented-options.test.js::test_ac1_saved_malaga_without_accent_on_accented_list_picks_universidad_de_malaga | Runs the extension's own fill code in headless Chrome on a local page; checks the option actually selected. |
| AC-2 Quick check prints Malaga, Montréal, São Paulo | PASS | test:smart-filler/test/acceptance-20261123-accented-options.test.js::test_ac2_quick_check_prints_malaga_montreal_and_sao_paulo | Runs the intent's script verbatim and compares all four output lines. |
| AC-3 normalize folds Boğaziçi and Sí | PASS | test:smart-filler/test/acceptance-20261123-accented-options.test.js::test_ac3_normalize_folds_turkish_and_spanish_accents | Exact string equality on both values. |
| AC-4 Old-style saved alias still matches | PASS | test:smart-filler/test/acceptance-20261123-accented-options.test.js::test_ac4_alias_saved_by_old_normalize_still_matches_its_question | Three realistic old-form aliases (e.g. "universidad de m laga"); each must still be an exact match. |
| AC-5 Match checks and smart-filler suite pass | PASS | test:smart-filler/test/acceptance-20261123-accented-options.test.js::test_ac5_match_tests_still_pass | match-tests.js prints "All 105 checks passed."; I also ran the full smart-filler suite (196 pass, 0 fail) and finder (155 pass, 0 fail). |

**Notes for the owner:** All five criteria hold. One gap: CLAUDE.md requires the live Workday run (`npm run test:workday-live`) for changes the Workday engine uses, and it has not reached Review. I did not re-run it, as instructed. Per the builder's record, Alkami and Green Dot were already applied to earlier today by another session, and Highmark's browser profile was in use. The change was therefore not exercised against a real Workday page. The risk is low, because the owner's saved School answer has no accents, but you may want to re-run the live command once those postings are free. Nothing was submitted.
