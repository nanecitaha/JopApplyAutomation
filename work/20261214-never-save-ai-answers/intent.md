---
id: 20261214-never-save-ai-answers
title: Never save AI answers to the answer bank
type: feature        # feature | bugfix | chore
status: ready        # draft → ready (the spec PR sets this) → done (the build PR sets this) | parked
originator: owner
created: 2026-12-14
---

# Intent: Never save AI answers to the answer bank

## Problem
When the AI answers a choice question, the server saves that answer into the answer bank by itself, marked as the
AI's (`auto`). The bank holds 151 of these today (out of 718: 146 `ai`, 2 `ai_generic`, 3 `default`). The dashboard's
"AI answers to review" list then asks the owner to approve them into the bank. The owner noticed this when a new
setup AI asked them to approve 24 such answers. In the owner's words: "we should not save ai answers", "Never, even
on Approve" (chat, 2026-12-14).

## Proposed outcome
- The AI never writes to the answer bank, from any filler (extension, Smart Filler, Workday).
- The dashboard's "AI answers to review" list, with its Approve, Correct and Reject buttons, is removed.
- The 151 entries the AI saved by itself are deleted from the bank (owner's explicit OK, chat 2026-12-14), and so
  are the 268 entries made by approving AI answers on the review list (`reviewed_…`; owner: "Delete them too", chat
  2026-12-14). The owner's other entries are untouched.
- AI answers are still logged with source `ai` in each application's answers, so the owner can see what was sent.
- The owner can still click a job and edit any answer, AI ones included. What they save there is their own answer,
  even if it keeps the AI's words (owner's choice, 2026-12-14).
- The AI still answers tier 3 questions as before, and Auto Submit still sends them. Nothing is saved.

## Affected users and systems
- Server: the "learning" step in `server/server.py` (`ai.learned_entries`, added in bc2ad03, "No-stop filler step 3").
- Dashboard (`finder/`): the review list (`reviewAnswer`, `/api/review`, the panel in `ui.html`).
- The answer bank in the database: the 151 `auto` entries and 268 `reviewed_` entries.
- Workday and Smart Filler runs use the same server answer code.

## Constraints
- Rules this overrides, to be rewritten in the same PR (owner's words in chat override them):
  - CLAUDE.md, *Answers by tier*: "the answer waits on the review list" and "is never saved to the answer bank
    without the owner's approval". New: never saved to the answer bank.
  - README.md:119: "Under 'AI answers to review', approve or correct AI answers. Only then do they go into the
    answer bank." README.md:140, 152, 153, 155 and 242 mention the review list or "never saved to the bank unapproved".
  - docs/no-stop-filler.md: "Learning: answers go into the answer bank automatically" (line 100) and lines 198 and 200
    (`auto` entries, the audit).
- Otherwise the tier rules, the AI safety checks and Auto Submit don't change. This touches how AI answers are
  handled, so the spec flags it as a concern.
- The live Workday test runs before the PR (`npm run test:workday-live`).

## Out of scope
- The per-job AI answer cache (`ai_answers`, used only to reanswer the same question on the same job).
- The owner's other bank entries (neither `auto` nor `reviewed_`).
- How the AI picks or writes answers.

## Open questions
None.
