---
id: 20261217-other-skills-line
title: Visible "Other Skills" line instead of hidden keywords
type: feature        # feature | bugfix | chore
status: ready        # draft → ready (the spec PR sets this) → done (the build PR sets this) | parked
originator: owner
created: 2026-12-17
---

# Intent: Visible "Other Skills" line instead of hidden keywords

## Problem
The tailor puts every skill keyword from the job posting into the resume as hidden 1pt white text (the
`{{JOB_DETAILS}}` placeholder, styled by `font_size_pt: 1` and `font_color_hex: FFFFFF` in `config.example.json`).
In the owner's words: "Instead of just putting every tech stack words into resume with white tiny font, I would like
to add 7-10 most important words into skills section right after Tools & Practices as Other Skills" (chat,
2026-12-17). README.md lists this as an open item: "Redesign the tailor. It currently adds the tech stack as hidden
1pt white text."

## Proposed outcome
- For each job, the AI picks the 7–10 most important skill keywords from the posting, ranked by how central they
  are to the role.
- Keywords already on the resume are left out, so the Skills section does not repeat itself.
- The chosen words fill the `{{JOB_DETAILS}}` spot as one comma-separated line, in normal visible text (the same
  look as the rest of the Skills section). The owner's template will hold the label, as
  `Other Skills: {{JOB_DETAILS}}` right after the Tools & Practices line; the code fills only the words. The owner
  updates the template later.
- No hidden white or tiny keyword text remains. The defaults in `config.example.json` stop being 1pt white.
- Applies to every user's resume, including resumes made by the resume builder (`server/resume_builder.py`).
- When tailoring fails, the backup resume is still sent, as today.

## Affected users and systems
- Server: `/tailor` and `generate_doc` in `server/server.py`, `server/resume_builder.py`.
- AI: the keyword prompt in `prompts/` and `server/ai.py` (a ranking or selection step).
- `config.example.json` (font size and color of the placeholder text).
- Smart Filler, Workday runs and the extension, which all fetch the tailored resume through `/tech-stack` and `/tailor`.

## Constraints
- Owner approved changing the tailor in chat, 2026-12-17. This satisfies "Don't change the tailor without discussing
  it with the owner" (README.md:245, CLAUDE.md conventions).
- README.md:249 ("Redesign the tailor…") is closed by this change; update README in the same PR.
- The full keyword list saved per job (`job_details.tech_stack`) stays as it is; it is used elsewhere (dashboard, logs).

## Out of scope
- Editing the owner's resume template.
- Cover letters.
- How the filler answers form questions.

## Open questions
- If fewer than 7 new words remain after removing the ones already on the resume: show fewer, or allow repeats?
  Suggested default: show fewer.
- If no new words remain at all: leave the line empty, or something else?
