# Several people on one Job Apply

Status: design, approved in chat on 2026-11-15. Phase 1 is being built on `feature/multi-user`.

## What it is

One Job Apply on the VPS serves several people. Each person signs in, uploads their own files, and applies from the
extension in Chrome on their own computer. Only the owner (admin) signs in to the VPS itself.

- **One database** (`data/jobs.db`) with every table. Each person's rows carry their `user_id`, a GUID.
- **One server and one dashboard** serve everyone. The person is known from:
  - the gateway, which signs people in and tells the app who it is, using a secret only the gateway and the app know;
  - the extension's key, whose fingerprint is in `users`.
- **Each person's files** live in `data/users/<guid>/`: resume template, resume PDF, experience, answer style, the
  resumes made for them.
- **Everyone uses the owner's Anthropic key.** Every AI call is recorded for the person it was for, with tokens and
  cost, and checked against their limits first. The owner charges people from the `billing` table. The model stays
  claude-haiku-5-5.
- **Collected about each person:** sign-ins (also failed ones), IP address, browser, activity, devices, AI use, and
  everything the filler saw and did. The Request access page says so. Passwords, keys, codes and file contents are
  never recorded.

## Who can do what

| | Person | Admin (owner) |
|---|---|---|
| Request access | yes | |
| Approve, reject, remove people; set limits; mark bills paid | | yes |
| See and change their own jobs, searches, queue, answers, files | yes | yes (their own) |
| See everyone's usage, sign-ins, activity, billing | | yes |
| Change their own name | no (locked) | yes |
| Copy their key, make a new one | yes | yes |

## Keeping people apart

SQLite has no per-row permissions, so the app enforces it:

1. **Every per-person table has `user_id TEXT NOT NULL`** and its keys include it (two people can save the same search
   URL, answer bank entry id, setting).
2. **One small layer per language** (`server/scoped.py`, `finder/src/shared/scoped.js`) is the only way the app reads
   and writes per-person tables. Every call takes the user id and adds it.
3. **A test reads every SQL string in the code** and fails when one names a per-person table without `user_id`.
4. **A two-person test** signs in two test users, fills both with data, and checks that every API and dashboard answer
   shows only that person's rows, and that one person's ids can't reach the other's rows.
5. **The gateway's secret** is the only way to say "this request is for user X". The app refuses a user header without
   it. The extension's key names its own owner only.

## The tables

26 in all: 10 new, 13 changed, 3 unchanged. Times are ISO-8601 UTC text, as today. Money is US dollars.

### New

**`users`**: one row per person.
`id` (GUID, key) · `name` (locked) · `email` (unique) · `role` (`admin` | `user`) · `status` (`pending` | `approved` |
`rejected` | `removed`) · `password_hash` (scrypt) · `totp_secret` · `totp_last_step` (both unused: sign-in is email and password) · `key_hash`
(SHA-256 of the key) · `key_created_at` · `created_at` · `decided_at` · `decided_by` · `decision_note` · `last_seen_at` ·
`last_seen_ip` · `failed_sign_ins` · `locked_until` · `ai_token_limit` (null = none) · `ai_cost_limit_usd` (null = none) ·
`ai_tokens_used` · `ai_cost_usd` (running totals, kept equal to `ai_usage`) · `price_per_usd` (what the owner charges per
dollar of AI cost; default 1) · `folder` (`data/users/<guid>`)

**`user_sign_ins`**: every sign-in attempt and the session it starts.
`id` · `user_id` (null when the name was unknown) · `name_tried` · `at` · `ip` · `user_agent` · `via` (`dashboard` |
`extension` | `admin`) · `result` (`ok` | `wrong_password` | `wrong_code` | `locked` | `blocked_ip` | `not_approved`) ·
`session_id` (fingerprint, never the cookie) · `last_active_at` · `ended_at` · `end_reason` (`signed_out` | `idle` |
`expired` | `password_reset` | `removed` | `key_changed`)

**`user_activity`**: who did what.
`id` · `user_id` · `at` · `action` (for example `search.start`, `job.queue`, `job.skip`, `resume.tailor`,
`application.start`, `application.finish`, `file.upload`, `answer.change`, `key.new`, `admin.approve`) · `target` (job
URL, search id, file kind, user id) · `detail` (JSON, short) · `ip` · `via`

**`user_devices`**: each extension that used the key.
`id` · `user_id` · `device` (a random id the extension makes once) · `first_seen_at` · `last_seen_at` · `last_ip` ·
`extension_version` · `browser` · `system`

**`user_files`**: uploads.
`id` · `user_id` · `kind` (`template` | `resume_pdf` | `experience` | `answer_style` | `answer_bank`) · `file_name` ·
`size` · `sha256` · `path` (inside the person's folder) · `uploaded_at` · `replaced_at`

**`user_jobs`**: each person's own state for a shared posting. Moved here from `jobs`.
`user_id` · `url` (key with `user_id`) · `status` · `manual_only` · `queue_position` · `source` · `search_url` ·
`added_at` · `updated_at` · `note`

**`search_runs`**: each run of a search.
`id` · `user_id` · `search_id` (null for a one-off) · `sites` · `query` (the search URL or words) · `started_at` ·
`ended_at` · `seconds` · `jobs_found` · `new_jobs` (new to that person) · `new_postings` (new to the database) · `status`
(`ok` | `failed` | `stopped`) · `error`

**`billing`**: one row per person per month.

**`wallet_credits`**: prepaid AI credit, one row per change: `user_id` · `amount_usd` (+ added, - taken back) · `at` ·
`by_user` · `note`. A wallet is everything added minus everything charged (`billing.charge_usd`). Everyone but the admin
needs credit left for AI; at $0 the server refuses AI calls and batches until the admin adds more.
`user_id` · `month` (`2026-11`; key with `user_id`) · `ai_calls` · `input_tokens` · `output_tokens` · `cached_tokens` ·
`cost_usd` (Anthropic's price) · `charge_usd` (what the owner charges) · `paid` (0/1) · `paid_at` · `note`

**`filler_fields`**: every field the filler saw, one row per try.
`id` · `user_id` · `application_id` · `job_url` · `page` (step name) · `entry` (section box, like "Work Experience 2") ·
`position` · `question` (as the site wrote it) · `kind` · `required` · `options` (JSON, first 60) · `shown_before` ·
`answer` (what was put in) · `source` (`bank` | `ai` | `ai-repair` | `experience` | `site` | `manual` | `accept`) ·
`shown_after` · `status` (`filled` | `failed` | `refused` | `skipped` | `left` | `unknown`) · `reason` (the filler's words)
· `site_error` (the site's own message) · `attempt` · `at`

**`ai_calls`**: every request to the AI and its answer.
`id` · `user_id` · `application_id` (null outside applications) · `field_id` (→ `filler_fields`, null when none) ·
`usage_id` (→ `ai_usage`) · `kind` (`answer` | `repair` | `pick` | `navigation` | `diagnosis` | `tailor` |
`cover_letter` | `tech_stack` | `job_check`) · `request` (JSON: question, options, saved answer, error, history) ·
`response` (JSON: answer or action, the AI's reason) · `verdict` (`accepted` | `refused` | `unused`) · `verdict_reason`
· `kept` (0/1: the page kept it) · `model` · `seconds` · `error` · `at`

### Changed

| Table | Change |
|---|---|
| `jobs` | stays shared, one row per posting. `status`, `manual_only`, `queue_position`, `source` and `search_url` move to `user_jobs` |
| `saved_searches` | `user_id`; `url` unique per person |
| `settings` | `user_id`; key is (`user_id`, `key`). Settings for the whole app use the admin's id |
| `application_runs` | `user_id` |
| `applications` | `user_id` |
| `application_answers` | `user_id` |
| `answer_bank` | `user_id`; key is (`user_id`, `id`). Name entries are locked |
| `resumes` | `user_id`; `folder_path` inside the person's folder |
| `ai_usage` | `user_id`, `kind`, `cached_tokens`, `application_id` |
| `ai_answers` | `user_id` in the key |
| `accounts` | `user_id`; unique (`user_id`, `site_key`, `email`) |
| `queue_orders` | `user_id` |
| `queue_order_items` | reached through its order, which belongs to one person |

### Unchanged (shared)

`job_details`, `company_names`, `boards`.

## The locked name

The answer bank entries for first, last, full and preferred name come from `users.name` and can't be changed by the
person: the server refuses those edits from anyone but the admin, and the dashboard and extension show them read-only.
The filler always fills the key owner's own name.

## The owner's data

Today's data becomes the admin's: every existing row gets the admin's GUID, job state moves to `user_jobs`, and the
admin's files stay where they are (`private/`, `data/resumes`). This is a migration of the live database, so it runs
only with the owner's explicit go, after a backup, and after everything else is tested on copies.
`db/multi-user-migrate.sql` is written for it and never runs by itself.

## Phases

Each phase is its own branch off `dev` with its own test plan.

1. **People and data.** The tables; the scoped layers; the app serving several people; Request access, Admin and
   Account pages; uploads; the locked name; AI limits and billing; `filler_fields` and `ai_calls` filled by the VPS
   filler; the migration (run last, with the owner's go).
2. **The extension from anywhere.** The gateway carries the extension's requests over HTTPS with its key, and every
   crawl for a person runs in their own Chrome, not on the VPS. Design: [phase-2-extension.md](phase-2-extension.md).
   The domain (weapplywise.com), IIS HTTPS and ports 443/80 are in place.
3. **Workday in the extension.** The page-by-page filler moves into the extension. Design and what was built:
   [phase-3-workday.md](phase-3-workday.md).

## Phase 1 test plan

Only test data and other ports (5975, 5082 and up). Never the live app on 5070/4173 or `data/jobs.db`.

1. **Schema:** a fresh database gets all 26 tables; running the schema twice changes nothing.
2. **Migration** on a copy of a backup (never the live file): every row gets the admin's id, row counts match, job
   state matches `user_jobs` one for one, `PRAGMA integrity_check` is ok, running it twice changes nothing.
3. **Static check:** every SQL string naming a per-person table includes `user_id`.
4. **Two-person test:** two test users, each with jobs, searches, queue, answers, files, applications; every endpoint of
   the server and dashboard answers only with that person's rows; ids of the other person's rows give 404.
5. **Sign-in and approval:** request, pending can't sign in, approve, reject, remove
   (key and sessions stop at once); every attempt lands in `user_sign_ins`.
6. **Locked name:** a person can't change it by API, dashboard or bank import; the admin can.
7. **AI limits and billing:** a call over the limit is refused before it is made; `ai_usage`, `users` totals and
   `billing` agree; a test stands in for the AI (no real calls).
8. **Filler record:** a mock Workday run fills `filler_fields` and `ai_calls`; no password, key or code appears in any
   table or log.
9. **The existing tests** for the parts changed (server, dashboard, filler, accounts, launcher) still pass, with the
   same known failures as `dev`.
