---
id: 20261217-other-skills-line
risk: medium
areas:
  - server/server.py
  - server/ai.py
  - server/resume_builder.py
  - prompts/
  - config.example.json
  - filler/test-harness/e2e-batch.js
  - server/test_acceptance_20261217_other_skills_line.py
  - README.md
  - docs/phase-3-workday.md
  - docs/onboarding-and-messages.md
---

# Spec: Visible "Other Skills" line instead of hidden keywords

## Summary
Today each tailored resume carries every keyword from the job posting as hidden 1pt white text. After this change,
the AI picks the 7–10 most important keywords for the job that are not already on the person's resume, and they
appear as normal, visible text in the `{{JOB_DETAILS}}` spot. The owner's template will put that spot after
"Tools & Practices" as `Other Skills: {{JOB_DETAILS}}`.

## Requirements
1. The full keyword list per job is still extracted and saved as today (`job_details.tech_stack`, `/tech-stack`).
2. When a resume is tailored, the server picks at most 10 keywords from that job's list: the most important to the
   role first, leaving out any keyword already on this person's resume. It aims for 7–10; if fewer new keywords
   exist, it uses fewer (intent's default).
3. The picked keywords replace `{{JOB_DETAILS}}` as one comma-separated line in the template's own font, size and
   colour at that spot. The server no longer forces a font size or colour on it.
4. No resume made by the server contains hidden keyword text (no 1pt and no white text from the tailor).
5. The selection is per person: one person's resume never changes another person's picked keywords.
6. A retry of the same job reuses the saved resume only if the picked keywords, the location and the person's resume
   are the same as before; a changed resume makes a fresh one.
7. If the selection step fails (AI error, spending limit, missing resume text), the server falls back to the first
   10 keywords of the job's list that are not found in the resume text, instead of sending the backup resume.
8. Resumes made by the resume builder for other users get the same behaviour; its fallback label "Skills for this
   role:" becomes "Other Skills:".

## Design
Plain language: the tailor keeps asking the AI for the job's full keyword list (no change). At tailoring time it
makes one more short AI call: "here is the job's keyword list and this person's resume text; return the 7–10 most
important keywords for this job that are not already on the resume, most important first." The answer goes into the
template in normal text.

Technical approach:
- New prompt `prompts/other-skills-selection-prompt.md`; new `ai.select_other_skills(conn, keywords, resume_text,
  job_url)` using `call_model` (Haiku, kind `other_skills`, counted against the person's spend limit). Output is
  checked: only keywords from the input list, at most 10, none already present in the resume text (case-insensitive
  match). Not stored in `job_details`.
- Resume text: `ai.read_resume_text` on the person's backup resume (per-person through `files()`).
- Fallback (requirement 7): plain text filter of the job list against the resume text, first 10.
- `/tailor` in `server/server.py`: builds `details` from the selection; `resume_key` adds the picked words and a hash
  of the resume text. `generate_doc` uses the style-keeping replace (`replace_keeping_style`) for the placeholder
  instead of `replace_and_style_text`. `font_size_pt` / `font_color_hex` are no longer read; they are removed from
  `config.example.json`.
- If the selection is empty because every keyword is already on the resume, the tailored resume is still made with
  an empty spot (see Flagged concerns, Q1). The "no tech stack" backup path stays only for when no keyword list
  could be extracted at all.

## Acceptance criteria
- AC-1: When a resume is tailored for a job whose keyword list has 20 keywords, none on the resume, the
  `{{JOB_DETAILS}}` spot in the made .docx holds 7 to 10 of those keywords, comma-separated, and none outside the list.
- AC-2: When some of the job's keywords already appear on the person's resume (any letter case), none of those
  appears in the `{{JOB_DETAILS}}` spot.
- AC-3: In the made .docx, the text at the `{{JOB_DETAILS}}` spot has the same font size and colour as the
  template's text at that spot; no run in the document is 1pt or white (`FFFFFF`) because of the tailor, even when
  the config still says `font_size_pt: 1` and `font_color_hex: FFFFFF`.
- AC-4: When the AI selection fails or the spending limit is reached, a tailored resume is still made, holding the
  first (up to) 10 job keywords not on the resume, and the backup resume is not sent.
- AC-5: Two people tailoring for the same job, with different resumes, each get keywords filtered against their own
  resume; the saved `job_details.tech_stack` for the job is unchanged by tailoring.
- AC-6: Tailoring the same job twice with the same resume reuses the saved resume; after the person's resume
  changes, tailoring the job again makes a new one.
- AC-7: A resume made by the resume builder from a template without a `{{JOB_DETAILS}}` marker shows the picked
  keywords after "Other Skills:" in visible text.
- AC-8: The full keyword list returned by `/tech-stack` for a job is the same as before this change (existing
  `test_real_ai` R3 still passes).
- AC-9: README.md no longer lists "Redesign the tailor" as an open item or describes hidden white text, and
  `config.example.json` has no `font_size_pt` or `font_color_hex`.

## Real-world check
- Real input to test with: a real job posting already in the database (`data/`, readable) and the owner's backup
  resume through the normal server path (test code reads `private/`; agents don't open it).
- End-to-end check: `npm run test:workday-live` (Workday uses `/tech-stack` and `/tailor`), never with `--submit`;
  then open one tailored PDF from that run and confirm the keywords are visible and not already on the resume.
- Live check after merge: the owner looks at the first few tailored resumes from a real batch after updating the
  template.

## Policies applied
None (no policy skills exist in `.claude/skills/`). CLAUDE.md rules applied: "Don't change the resume tailor without
discussing it" (satisfied by owner's chat approval, 2026-12-17); Workday live test rule; `private/` stays off limits.

## Flagged concerns
Owner's answers (chat, 2026-12-18: "Suggestions OK"): Q1 accept an empty spot; Q2 accept the extra Haiku call; Q3 intended; Q4 fine, ignore the config settings.

- Q1 (open question from the intent): when every keyword is already on the resume, the spot is left empty and the
  owner's "Other Skills:" label would show with nothing after it. Accept that, or hide the label too, or fall back to
  the backup resume?
- Q2: this adds one small Haiku call per tailored resume (a few tenths of a cent), counted against each person's
  spending limit. Accept, or rank without AI (just the first 10 extracted keywords not on the resume, in posting
  order)?
- Q3: the keywords become visible claims on the resume. The AI picks from the posting, not from what the person
  knows, so a listed skill may be one the person doesn't have. The owner asked for this; confirm it's intended.
- Q4: the owner's own `private/config.json` likely still says 1pt white. The code will ignore those two settings, so
  no edit to `private/` is needed; agents won't touch it.
- Tailor change approval: owner's chat, 2026-12-17 ("Let's change the logic"). Overrides nothing else.

## Risk
Medium. It changes the resume sent with every application (all fillers, including Workday and Auto Submit) and adds
an AI call, but touches no answer-bank, sign-in or money logic, and is easy to undo by reverting the PR. Saved
resumes from before stay on disk; new keys make fresh ones.

## Out of scope
- Editing the owner's resume template (owner does it later).
- Changing how the full keyword list is extracted.
- Cover letters, and how the filler answers form questions.
- The dashboard's display of the keyword list.
