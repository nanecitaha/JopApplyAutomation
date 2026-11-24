# Verification: 20261123-looser-ai-answers
**Result:** PASS
**Build:** none (no build step) · **Tests:** server acceptance Ran 9 OK; test_server.py Ran 146 OK; smart-filler choices+engine+acceptance: tests 102, pass 102, fail 0 · **Lint:** syntax-check.sh passed

| Criterion | Status | Evidence | Notes |
|---|---|---|---|
| AC-1 Saved "Prefer not to say" picks "Undisclosed", goes on | PASS | test:server/test_acceptance_20261123_looser_ai_answers.py::test_ac1_saved_prefer_not_to_say_picks_undisclosed; test:smart-filler/test/acceptance-20261123-looser-ai-answers.test.js::test_ac1_saved_prefer_not_to_say_picks_undisclosed_and_goes_on | Browser test uses a hand-made mock of the gender question, not the saved FedEx page. The server's AI is faked. |
| AC-2 Saved "Male" picks Male only | PASS | test:server/test_acceptance_20261123_looser_ai_answers.py::test_ac2_saved_male_never_yields_another_choice; test:smart-filler/test/acceptance-20261123-looser-ai-answers.test.js::test_ac2_saved_male_picks_male_never_another_choice | |
| AC-3 Required identity, nothing saved: stops, names question | PASS | test:server/test_acceptance_20261123_looser_ai_answers.py::test_ac3_ac4_identity_with_nothing_saved_never_asks_the_ai; test:smart-filler/test/acceptance-20261123-looser-ai-answers.test.js::test_ac3_required_identity_with_nothing_saved_stops_and_names_the_question | |
| AC-4 Optional identity, nothing saved: blank, run goes on | PASS | test:smart-filler/test/acceptance-20261123-looser-ai-answers.test.js::test_ac4_optional_identity_with_nothing_saved_is_left_blank_and_goes_on | |
| AC-5 Required ordinary question gets "AI guess" | PASS | test:server/test_acceptance_20261123_looser_ai_answers.py::test_ac5_ordinary_question_with_nothing_saved_gets_an_ai_guess; test:smart-filler/test/acceptance-20261123-looser-ai-answers.test.js::test_ac5_required_ordinary_question_with_nothing_saved_gets_an_ai_guess | |
| AC-6 Required work-auth/sponsorship still stops | PASS | test:server/test_acceptance_20261123_looser_ai_answers.py::test_ac6_ac7_strict_questions_with_nothing_saved_never_ask_the_ai; test:smart-filler/test/acceptance-20261123-looser-ai-answers.test.js::test_ac6_required_work_authorization_with_nothing_saved_still_stops | |
| AC-7 Optional salary left blank | PASS | test:smart-filler/test/acceptance-20261123-looser-ai-answers.test.js::test_ac7_optional_salary_with_nothing_saved_is_left_blank | |
| AC-8 No same-meaning choice: required stops, optional blank | PASS | test:server/test_acceptance_20261123_looser_ai_answers.py::test_ac8_no_choice_means_the_saved_answer_is_a_stop; test:smart-filler/test/acceptance-20261123-looser-ai-answers.test.js::test_ac8_no_choice_means_the_saved_answer_required_stops_optional_is_left_blank | |
| AC-9 Every field logs its source | PASS | test:server/test_acceptance_20261123_looser_ai_answers.py::test_ac9_every_answer_names_its_source; test:smart-filler/test/acceptance-20261123-looser-ai-answers.test.js::test_ac9_every_field_in_the_log_shows_where_its_answer_came_from | |
| AC-10 Nothing submitted, no real sites | PASS | test:smart-filler/test/acceptance-20261123-looser-ai-answers.test.js::test_ac10_nothing_is_submitted | Mock pages on http://test.local, Submit never pressed. |

**Notes for the owner:**
- Round 2: the earlier failure (the existing Workday guest test expected source "ai") is fixed. Generic AI answers keep source "ai" and the full engine and choices tests pass.
- Not covered: no real site was tested in this run. The live check against a real job is pending the owner naming one. The browser tests use a hand-made mock page rather than the saved FedEx Workday page, and the AI answers are faked stand-ins, so real model behaviour on identity questions is untested.
- To run the server tests in this worktree, server/venv is linked to the main checkout's venv (untracked).
- Spec concerns still open for you: this loosens the AI safety checks, and AI guesses can be sent unseen under Auto Submit.
