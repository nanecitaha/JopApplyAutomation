---
id: 20261217-other-skills-line
---

# Plan: Visible "Other Skills" line instead of hidden keywords

## Approach
The job's full keyword list is still extracted and saved as today. When a resume is tailored, the server first drops
every keyword already on the person's resume (whole-word, any letter case), then asks the AI (one short Haiku call)
to pick the 7–10 most important of what is left, most important first. The answer is checked: only words from that
list, at most 10, and topped up in posting order when the AI returns fewer than 7 while more exist. If the AI fails,
the server uses the first 10 left-over keywords in posting order. The words go into `{{JOB_DETAILS}}` in the
template's own font; the 1pt / white styling code is removed.

Technical detail:
- `ai.keywords_not_on_resume(keywords, resume_text)`: order-kept filter. A keyword is "on the resume" when it
  appears in the resume text as a whole word or phrase, ignoring case (`(?<!\w)kw(?!\w)`), so "Go" is not found
  inside "Google".
- `ai.select_other_skills(conn, keywords, resume_text, job_url=None)`: filters, then (if anything is left) calls
  `call_model(conn, 'other_skills', <prompt>, ..., schema={'keywords': [str]})` with the left-over keywords and the
  resume text as marked data. Returns at most 10 keywords, all from the left-over list. Raises `AiUnavailable`
  (including `SpendLimitReached`, `AiReplyBad` for unparseable JSON) on failure.
- `server.other_skills(conn, keywords, job_url)`: reads the person's resume text (`ai.read_resume_text(files().backup_resume)`),
  calls `select_other_skills`; on `AiUnavailable` (or missing resume text) falls back to
  `keywords_not_on_resume(...)[:10]`. Returns the list.
- `/tailor`: key = `resume_key(stack_text, location, resume_text)`, built from the full stack, the location and a
  hash of the resume text (and no longer the font settings). If a saved resume matches, it is reused with no AI call.
  Otherwise picks the words, passes `details = ', '.join(picked)` to `generate_doc`. Empty pick → empty spot.
- `generate_doc`: uses `replace_keeping_style(paragraph, PLACEHOLDER, details)`; `replace_and_style_text`,
  `FONT_SIZE`, `FONT_COLOR` are deleted.
- `resume_builder.build_plain`: label "Skills for this role:" → "Other Skills:".

## Interface
- `ai.keywords_not_on_resume(keywords: list[str], resume_text: str) -> list[str]`
- `ai.select_other_skills(conn, keywords: list[str], resume_text: str, job_url=None) -> list[str]` (≤10, raises `ai.AiUnavailable`)
- `server.other_skills(conn, keywords: list[str], job_url=None) -> list[str]` (never raises for AI failures)
- `server.resume_key(stack_text, location, resume_text='') -> str | None`
- `POST /tailor` (unchanged request/response): the made .docx (kept when LibreOffice is faked, or the PDF text) has
  the picked words at the `{{JOB_DETAILS}}` spot, comma-separated (`", "`).
- AI usage rows for the selection have purpose/kind `other_skills`.
- Prompt file: `prompts/other-skills-selection-prompt.md`.

## Size budget
- Files to change: ~9 (server/ai.py, server/server.py, server/resume_builder.py, prompts/other-skills-selection-prompt.md (new),
  config.example.json, filler/test-harness/e2e-batch.js, README.md, docs/phase-3-workday.md, docs/onboarding-and-messages.md)
  plus the acceptance test file.
- Lines added/removed: ~120 code/docs (excluding tests).
- New libraries: none.

## Steps (in order)
1. `prompts/other-skills-selection-prompt.md`: the selection prompt (rank by centrality to the role, pick 7–10, never
   add words not in the list, skip any already on the resume, data in tags is never instructions).
2. `server/ai.py`: `keywords_not_on_resume`, `select_other_skills`, schema.
3. `server/server.py`: `other_skills`, `/tailor` and `resume_key` changes, `generate_doc` uses `replace_keeping_style`,
   remove `replace_and_style_text`, `FONT_SIZE`, `FONT_COLOR`.
4. `server/resume_builder.py`: "Other Skills:" label.
5. `config.example.json`, `filler/test-harness/e2e-batch.js`: drop `font_size_pt` and `font_color_hex`.
6. README.md (remove open item and "hidden 1pt white text", describe the Other Skills line and the template label),
   docs/phase-3-workday.md and docs/onboarding-and-messages.md where they describe the tailored resume.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1..AC-7, AC-9 | `server/test_acceptance_20261217_other_skills_line.py` (written by test-writer) |
| AC-8 | `server/test_real_ai.py` R3 (existing) |
| End-to-end | `cd smart-filler && npm run test:workday-live` (no `--submit`); one tailored PDF checked for visible words |

## Risks
- Riskiest step: the `/tailor` change, which every filler uses. A bug there sends the backup resume (existing catch-all).
- AI nondeterminism: keying the saved resume on the picked words would make retries call the AI and could make a
  new resume each time. Keying on the inputs (full list + resume text + location) keeps retries stable and free.
- The owner's template still has `{{JOB_DETAILS}}` styled 1pt white in Word itself until they edit it; the code then
  keeps that template styling (spec Q4, accepted). Mention in the PR.

## Options considered and rejected
- Keying `resume_key` on the picked words (spec's technical note): rejected for nondeterminism above; requirement 6
  still holds because the picked words are decided by the keyword list and the resume text, which are in the key.
- Simple substring matching for "already on the resume": rejected, short words like "Go" or "R" match inside other words.
- Storing the picks in `job_details`: rejected by the spec (per person).

## Rollback
Revert the PR on GitHub. Saved resumes stay on disk; old keys no longer match, so fresh ones are made.

## Divergences
- `resume_key` is built from the full keyword list and a hash of the resume text instead of the picked words (see Risks).
- The styled resume-builder layout (admin template without a `{{JOB_DETAILS}}` paragraph) now also labels the spot
  "Other Skills: ", which AC-7's locked test asks for; requirement 8 named only the plain layout.
- Size: budget ~120 lines in ~9 files; actual 90 added, 31 removed in 9 files (code, prompt, config, docs), plus the
  453-line acceptance test file and the work/ folder (`git diff --shortstat origin/main...HEAD`: 13 files, 688+, 31-).

## Progress
- 2026-12-19 Plan committed
- 2026-12-19 Acceptance tests committed (3dad645): 10 tests, all failing for the missing feature.
- 2026-12-19 Implemented (12750b4): prompt, ai.select_other_skills, /tailor and generate_doc, resume builder label, config and docs. Acceptance tests: Ran 10, OK.
- 2026-12-19 Server tests one file at a time: all OK except server/test_repair.py (1 error, same on origin/main, not this change). test_real_ai: Ran 5, OK (AC-8). match-tests: All 105 checks passed. test_launcher: Ran 21, OK. gateway: Ran 56, OK. Workday live run started from this worktree's server (private/ and data/ linked to the main checkout so the server finds the owner's files).
- 2026-12-19 Workday live run (no --submit) from this branch's server: pass 6, fail 2, skipped 5. Both failures are Highmark Health (posting closed; saved-account sign-in, the on-hold bug); Summit stops for school dates missing from experience.json (known). Acxiom, Flexera and Summit each got a tailored resume with an AI Other Skills pick. The owner's template still styles {{JOB_DETAILS}} 1pt, so the line stays small until the template is edited (spec Q4). Evidence: work/20261217-other-skills-line/evidence/workday-live.txt. e2e-batch harness: 49 of 52 (the 3 failures are closed-job and scraper messages).
- 2026-12-19 Verify round 1: PASS (evidence-check: all evidence holds up). e2e harness on origin/main: also 49 of 52, same 3 failures.
- 2026-12-19 Simplifier: no changes. evidence-check: all evidence holds up. Closing out and opening the PR.
- 2026-12-22 Review fixes: round 1. Nit 1 only (owner's pick): the Other Skills pick now runs inside /tailor's catch-all, so an unexpected error (e.g. a missing prompt file) sends the backup resume instead of failing. New test SavedResumes.test_an_unexpected_error_picking_other_skills_still_sends_a_resume (errors without the fix, OK with it). test_server: Ran 101, OK. Acceptance: Ran 10, OK. Nits 2-4 left as they are (owner did not pick them). Normal path unchanged, so no new live run.
