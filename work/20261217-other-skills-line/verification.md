# Verification: 20261217-other-skills-line
**Result:** PASS
**Build:** none (no build step) · **Tests:** acceptance Ran 10 OK; test_real_ai Ran 5 OK; test_server Ran 100 OK; match-tests All 105 checks passed; test_launcher OK; every server file OK except test_repair.py (1 error, same on origin/main) · **Lint:** syntax-check.sh ran, no errors

| Criterion | Status | Evidence | Notes |
|---|---|---|---|
| AC-1 20 keywords gives 7-10 in the spot | PASS | test:server/test_acceptance_20261217_other_skills_line.py::OtherSkillsLine.test_ac1_twenty_keywords_none_on_resume_gives_7_to_10_from_the_list | Reads the made .docx; words come from the list, in AI order, comma-separated; a word outside the list is dropped |
| AC-2 keywords already on resume left out | PASS | test:server/test_acceptance_20261217_other_skills_line.py::AlreadyOnResume.test_ac2_keywords_already_on_the_resume_are_left_out_any_case | Mixed-case matches excluded |
| AC-3 template font kept, no 1pt or white | PASS | test:server/test_acceptance_20261217_other_skills_line.py::VisibleText.test_ac3_spot_keeps_the_templates_font_and_nothing_is_tiny_or_white | Config still says 1pt/FFFFFF; no such run made by the tailor |
| AC-4 AI failure or spend limit: fallback, not backup | PASS | test:server/test_acceptance_20261217_other_skills_line.py::WhenTheAiFails.test_ac4_ai_unavailable_still_makes_a_tailored_resume; test:server/test_acceptance_20261217_other_skills_line.py::WhenTheAiFails.test_ac4_spending_limit_reached_still_makes_a_tailored_resume | First 10 keywords not on the resume |
| AC-5 per-person filtering, tech_stack unchanged | PASS | test:server/test_acceptance_20261217_other_skills_line.py::TwoPeople.test_ac5_each_person_is_filtered_against_their_own_resume | |
| AC-6 retry reuse / changed resume makes new | PASS | test:server/test_acceptance_20261217_other_skills_line.py::Retries.test_ac6_same_resume_reuses_changed_resume_makes_a_new_one | |
| AC-7 resume builder shows Other Skills | PASS | test:server/test_acceptance_20261217_other_skills_line.py::ResumeBuilder.test_ac7_plain_layout_shows_other_skills_label; test:server/test_acceptance_20261217_other_skills_line.py::ResumeBuilder.test_ac7_styled_layout_from_a_template_without_marker_shows_other_skills_label | |
| AC-8 /tech-stack list unchanged | PASS | test:server/test_real_ai.py::RealAi.test_r3_the_tech_stack_names_csharp_azure_and_sql | Real AI test passes |
| AC-9 README and config.example.json cleaned | PASS | test:server/test_acceptance_20261217_other_skills_line.py::Docs.test_ac9_readme_and_config_example_no_longer_describe_hidden_text | |

**Notes for the owner:** The builder's Workday live run (no --submit) gave pass 6, fail 2, skipped 5. The 2 failures are Highmark Health (closed posting and the saved-account sign-in bug) and are not caused by this change. Acxiom, Flexera and Summit each got a tailored resume with an AI Other Skills pick (see work/20261217-other-skills-line/evidence/workday-live.txt). I did not re-run it. Your own template still styles {{JOB_DETAILS}} at 1pt, so the line stays tiny until you edit the template (spec Q4, accepted). Plan divergence: the saved-resume key uses the full keyword list plus a hash of the resume text instead of the picked words. This still meets AC-6. server/test_repair.py has 1 error that also happens on main.
