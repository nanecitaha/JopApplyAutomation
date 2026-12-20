# Getting started questions, resume and cover letter, and messages to the admin

Status: built (approved 2026-11-15). Builds on docs/multi-user.md.

## What changes for a new person

1. The admin approves them (as today).
2. At their first sign-in they land on **Getting started** (`/gateway/start`), not the dashboard. Until it is done they
   can't reach the dashboard, make a key for the extension, or use AI. They can still sign out and message the admin.
3. **Questions, one at a time.** Each page shows one question, its choices if it has any, a progress line ("12 of 64")
   and Back / Next. Answers are saved as they go, so they can stop and come back.
4. **Resume and cover letter.** After the last question: upload a resume (Word .docx, required: the app tailors it per job with an Other Skills line of up to 10 job keywords not already on it),
   optionally a PDF copy, and optionally a cover letter (.docx). With no cover letter, the app writes one from their resume
   and answers, shows it, and they can keep it or upload their own instead.
5. **Done.** The dashboard opens. Their answers are in their own answer bank, so the filler uses them like the admin's.

The admin skips all of this. A person who was approved before this ships is sent through it at their next sign-in.

## Where the questions come from

The admin's answer bank has 552 entries: 326 with named ids (email, gender, over_18, how_heard, ...) and 226 learned
from sites, many of them the same question in other words ("Are you a veteran...", "Veteran status", ...).

**Building the list** (admin, once, and again whenever they want): a button on the Admin page, **Build the questions**.
- It reads the admin's whole bank and their own explanations (`answer-style.md` and the dashboard's standard answers).
- The AI (claude-haiku-5-5, on the admin) groups entries that ask the same thing into one question, and leaves out:
  - the locked name (set by the admin at approval);
  - questions about one company ("Why do you want to work at Acme?");
  - work-history fields that come from the resume (employer, dates, role description);
  - empty labels like "Select" or "Type your response".
- Each question keeps every bank id it stands for, so one answer fills all of them in the person's bank.
- From the admin's explanations it adds a last question: "Anything the AI should know about how to answer for you?"
- The admin then sees the list on the Admin page and can edit the wording, reorder, remove or add questions before anyone
  gets them. Nothing is asked until the admin publishes the list.

Answers are never copied from the admin: each person starts blank. Choices (yes/no, the EEO lists) come from the admin's
entry, and the EEO ones always offer "I don't wish to answer".

## Messages to the admin

- Anyone signed in (also during Getting started) has a **Messages** page (`/gateway/messages`): their whole conversation
  with the admin, oldest first, and a box to write a new one with a type: Question, Issue, Billing, Feature request, Other.
- The admin's **Messages** page (`/gateway/admin/messages`): everyone's conversations, newest first, unread marked, filter by
  type and by open / done; reply in the conversation and mark it done.
- The nav shows an unread count for both sides. No email: the dashboard is where messages are seen (as decided before).

## New tables (in `db/users.sql`, all per person except the question list)

**`onboarding_questions`** (the published list, shared): `id` · `position` · `question` · `kind` (`text` | `choice` |
`multi` | `yes_no` | `long`) · `options` (JSON) · `bank_ids` (JSON: the admin bank ids it stands for) · `required` ·
`help` · `published_at`.

**`onboarding`** (one row per person): `user_id` · `started_at` · `questions_done_at` · `resume_file_id` ·
`cover_letter_file_id` · `cover_letter_source` (`uploaded` | `generated`) · `completed_at`.

**`onboarding_answers`**: `user_id` · `question_id` · `answer` · `at`. Also written into their `answer_bank` under each
of the question's bank ids.

**`messages`**: `id` · `user_id` (whose conversation) · `sender_id` · `from_admin` (0/1) · `type` (`question` | `issue` |
`billing` | `feature` | `other`) · `body` · `at` · `read_at` (by the other side) · `status` (`open` | `done`, on the
person's first message of a thread).

## The app panel on the dashboard

"Server: running / Dashboard: running", the setup checks and **Close app** are for the admin only: `GET /api/app` becomes
admin only, and the panel stays hidden for everyone else.

## Costs

- Building the question list: the admin's AI, a few cents, once.
- Writing a cover letter: one AI call, charged to that person's wallet (decided). With $0 in their wallet the page says
  so and offers two ways on: upload their own cover letter, or message the admin for credit.

Decided by the owner: the AI groups the questions and the admin reviews them before publishing; every question is required
(the EEO ones offer "I don't wish to answer").

## Test plan (test data, other ports, never the live app or database)

1. **Gate:** a new person can't reach the dashboard, `/api/*`, or make a key before finishing; the admin can; after
   finishing they can. A person approved before the change is sent to Getting started.
2. **Questions:** building the list from a test bank merges same-meaning entries (fake AI reply), drops the name, a
   company-specific question and work-history fields; each answer lands in every mapped bank id of that person only;
   Back / Next and stopping halfway keep answers; the admin's edits and order are what people see.
3. **Uploads:** resume .docx required and checked; PDF and cover letter optional; no cover letter → one generated (fake
   AI), saved as their cover letter .docx, recorded with source `generated`, and charged to their wallet; with an empty
   wallet nothing is generated and the page offers upload or a message to the admin; uploading one later replaces it.
4. **Messages:** a person sees only their own conversation; the admin sees all, replies, marks done; unread counts on
   both sides; types are checked; a long message is cut, HTML is escaped.
5. **App panel:** `GET /api/app` is 403 for a non-admin; the panel is hidden for them.
6. **Safety check** (`test_scoped_sql`) knows the new per-person tables.
7. Existing gateway, server and dashboard tests still pass (the 6 known Windows-only dashboard failures aside).
8. By hand after deploy: sign up a test person on the live site, go through Getting started, send a message, see it on
   the Admin page, then remove the test person.
