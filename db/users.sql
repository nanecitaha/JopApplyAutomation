-- The people who use this Job Apply, and everything recorded about their use of it. See docs/multi-user.md.
-- Run after schema.sql. Safe to run every time. Times are ISO-8601 UTC text; money is US dollars.

-- One row per person. key_hash is the SHA-256 of their key: the key itself is only ever shown to them.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,                       -- a GUID
  name TEXT NOT NULL,                        -- locked: only the admin changes it
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'removed')),
  password_hash TEXT NOT NULL,               -- scrypt
  totp_secret TEXT,                          -- null until the code is set up at first sign-in
  totp_last_step INTEGER,                    -- the last code step used, so each code works once
  key_hash TEXT UNIQUE,                      -- null until approved
  key_created_at TEXT,
  key_salt TEXT,                             -- the Smart Filler key is HMAC(gateway secret, id + salt); never stored
  ext_key_hash TEXT,                         -- admins only: their Smart Filler key's fingerprint (key_hash stays the server's own key)
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT REFERENCES users (id),
  decision_note TEXT,
  last_seen_at TEXT,
  last_seen_ip TEXT,
  failed_sign_ins INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  ai_token_limit INTEGER,                    -- null: no limit
  ai_cost_limit_usd REAL,                    -- null: no limit
  ai_tokens_used INTEGER NOT NULL DEFAULT 0, -- running totals, kept equal to ai_usage
  ai_cost_usd REAL NOT NULL DEFAULT 0,
  price_per_usd REAL NOT NULL DEFAULT 1,     -- what the owner charges per dollar of AI cost
  folder TEXT NOT NULL                       -- data/users/<id> (the admin's: the app folder itself)
);

-- Every sign-in attempt, failed ones too, and the session a good one starts. session_id is a fingerprint, never the
-- cookie itself.
CREATE TABLE IF NOT EXISTS user_sign_ins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT REFERENCES users (id),        -- null when the name was unknown
  name_tried TEXT,
  at TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  via TEXT NOT NULL CHECK (via IN ('dashboard', 'extension', 'admin')),
  result TEXT NOT NULL CHECK (result IN ('ok', 'wrong_password', 'wrong_code', 'locked', 'blocked_ip', 'not_approved')),
  session_id TEXT,
  last_active_at TEXT,
  ended_at TEXT,
  end_reason TEXT CHECK (end_reason IN ('signed_out', 'idle', 'expired', 'password_reset', 'removed', 'key_changed'))
);
CREATE INDEX IF NOT EXISTS user_sign_ins_user ON user_sign_ins (user_id, at);

-- Who did what. detail is short JSON; it never holds passwords, keys, codes or file contents.
CREATE TABLE IF NOT EXISTS user_activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  at TEXT NOT NULL,
  action TEXT NOT NULL,                      -- search.start, job.queue, resume.tailor, application.finish, file.upload, ...
  target TEXT,
  detail TEXT,
  ip TEXT,
  via TEXT
);
CREATE INDEX IF NOT EXISTS user_activity_user ON user_activity (user_id, at);

-- Each extension that used a person's key. device is a random id the extension makes once.
CREATE TABLE IF NOT EXISTS user_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  device TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  last_ip TEXT,
  extension_version TEXT,
  browser TEXT,
  system TEXT,
  signed_in_at TEXT,                         -- Smart Filler's one-time sign-in on this Chrome (null: not yet, or a new key since)
  removed_at TEXT,                           -- the person or the admin removed this Chrome
  UNIQUE (user_id, device)
);

-- Files a person uploaded. path is inside their folder.
CREATE TABLE IF NOT EXISTS user_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  kind TEXT NOT NULL CHECK (kind IN ('template', 'resume_pdf', 'experience', 'answer_style', 'answer_bank', 'cover_letter')),
  file_name TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  path TEXT NOT NULL,
  uploaded_at TEXT NOT NULL,
  replaced_at TEXT                           -- set when a newer upload of the same kind took its place
);
CREATE INDEX IF NOT EXISTS user_files_user ON user_files (user_id, kind);

-- Each person's own state for a posting in jobs (which is shared).
CREATE TABLE IF NOT EXISTS user_jobs (
  user_id TEXT NOT NULL REFERENCES users (id),
  url TEXT NOT NULL REFERENCES jobs (url),
  status TEXT NOT NULL DEFAULT 'New',
  manual_only INTEGER NOT NULL DEFAULT 0,
  queue_position REAL,                       -- the apply order: lowest first, inside each group. See db/queue.sql.
  source TEXT,
  search_url TEXT,
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  note TEXT,
  PRIMARY KEY (user_id, url)
);
CREATE INDEX IF NOT EXISTS user_jobs_queue ON user_jobs (user_id, status, manual_only);
CREATE INDEX IF NOT EXISTS user_jobs_order ON user_jobs (user_id, queue_position);

-- Each run of a search. new_jobs: new to that person; new_postings: new to the whole database.
CREATE TABLE IF NOT EXISTS search_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  search_id INTEGER REFERENCES saved_searches (id),
  sites TEXT,
  query TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  seconds REAL,
  jobs_found INTEGER NOT NULL DEFAULT 0,
  new_jobs INTEGER NOT NULL DEFAULT 0,
  new_postings INTEGER NOT NULL DEFAULT 0,
  status TEXT CHECK (status IN ('ok', 'failed', 'stopped')),
  error TEXT,
  via TEXT,                                  -- vps | extension (null: before Smart Filler crawled)
  device TEXT,                               -- the Chrome (user_devices.device) of an extension run
  crawl_id INTEGER                           -- an extension run: the first run of its crawl (up to 4 back to back)
);
CREATE INDEX IF NOT EXISTS search_runs_user ON search_runs (user_id, started_at);

-- Which job boards each person's Smart Filler reads (docs/phase-2-extension.md). Boards themselves are shared.
CREATE TABLE IF NOT EXISTS user_boards (
  user_id TEXT NOT NULL REFERENCES users (id),
  ats TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT '',
  slug TEXT NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY (user_id, ats, region, slug)
);

-- What the website asked a person's Smart Filler to run (Search now, Find jobs). The extension asks for these.
CREATE TABLE IF NOT EXISTS extension_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  kind TEXT NOT NULL,                        -- crawl | searches | findJobs | discover
  detail TEXT,                               -- JSON: the search ids or URL
  asked_at TEXT NOT NULL,
  taken_at TEXT,
  device TEXT
);
CREATE INDEX IF NOT EXISTS extension_requests_user ON extension_requests (user_id, taken_at);

-- One row per person per month.
CREATE TABLE IF NOT EXISTS billing (
  user_id TEXT NOT NULL REFERENCES users (id),
  month TEXT NOT NULL,                       -- 2026-11
  ai_calls INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,          -- at Anthropic's price
  charge_usd REAL NOT NULL DEFAULT 0,        -- what the owner charges
  paid INTEGER NOT NULL DEFAULT 0,
  paid_at TEXT,
  note TEXT,
  PRIMARY KEY (user_id, month)
);

-- Every field the filler saw, one row per try.
CREATE TABLE IF NOT EXISTS filler_fields (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  application_id INTEGER REFERENCES applications (id),
  job_url TEXT,
  page TEXT,                                 -- the step, like "My Information"
  entry TEXT,                                -- the section box, like "Work Experience 2"
  position INTEGER,
  question TEXT NOT NULL,                    -- as the site wrote it
  kind TEXT,
  required INTEGER NOT NULL DEFAULT 0,
  options TEXT,                              -- JSON, the first 60
  shown_before TEXT,
  answer TEXT,                               -- what was put in (an upload: its file name only)
  source TEXT,                               -- bank, ai, ai-repair, experience, site, manual, accept
  shown_after TEXT,
  status TEXT CHECK (status IN ('filled', 'failed', 'refused', 'skipped', 'left', 'unknown')),
  reason TEXT,                               -- the filler's words
  site_error TEXT,                           -- the site's own message
  attempt INTEGER NOT NULL DEFAULT 1,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS filler_fields_application ON filler_fields (user_id, application_id);

-- Every request to the AI and what it answered, and what the filler did with it.
CREATE TABLE IF NOT EXISTS ai_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  application_id INTEGER REFERENCES applications (id),
  field_id INTEGER REFERENCES filler_fields (id),
  usage_id INTEGER REFERENCES ai_usage (id),
  kind TEXT NOT NULL,                        -- answer, repair, pick, navigation, diagnosis, tailor, cover_letter, tech_stack, job_check
  request TEXT,                              -- JSON: question, options, saved answer, error, earlier tries
  response TEXT,                             -- JSON: the answer or action, and the AI's reason
  verdict TEXT CHECK (verdict IN ('accepted', 'refused', 'unused')),
  verdict_reason TEXT,
  kept INTEGER,                              -- 1: the page kept it
  model TEXT,
  seconds REAL,
  error TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_calls_application ON ai_calls (user_id, application_id);

-- Prepaid AI credit, in dollars. The admin adds credit or takes it back; a person's wallet is everything added minus what
-- their AI use was charged (billing.charge_usd, cost x their price). Their AI stops at $0. The admin's own use is not
-- limited by it.
CREATE TABLE IF NOT EXISTS wallet_credits (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  amount_usd REAL NOT NULL,                  -- + added, - taken back
  at TEXT NOT NULL,
  by_user TEXT REFERENCES users (id),
  note TEXT
);
CREATE INDEX IF NOT EXISTS wallet_credits_user ON wallet_credits (user_id);

-- Getting started (docs/onboarding-and-messages.md). The question list is shared and made by the admin (built by the AI
-- from the admin's answer bank, then edited); nothing is asked until it is published.
CREATE TABLE IF NOT EXISTS onboarding_questions (
  id INTEGER PRIMARY KEY,
  position INTEGER NOT NULL,
  question TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'text',         -- text | long | choice | multi | yes_no
  options TEXT NOT NULL DEFAULT '[]',        -- JSON list, for choice and multi
  bank_ids TEXT NOT NULL DEFAULT '[]',       -- JSON list: the answer bank ids one answer fills
  required INTEGER NOT NULL DEFAULT 1,
  help TEXT,
  published_at TEXT                          -- null: a draft only the admin sees
);

-- One row per person going through Getting started.
CREATE TABLE IF NOT EXISTS onboarding (
  user_id TEXT PRIMARY KEY REFERENCES users (id),
  started_at TEXT NOT NULL,
  questions_done_at TEXT,
  cover_letter_source TEXT,                  -- uploaded | generated
  completed_at TEXT
);

-- What the AI read from a person's resume in Getting started, waiting for them to check: answers to questions the
-- resume can answer (question_id), and extra questions about their own skills (question_id null). Nothing reaches
-- their answers or answer bank until they confirm it.
CREATE TABLE IF NOT EXISTS onboarding_drafts (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  question_id INTEGER,                       -- an onboarding_questions id, or null for an extra question
  question TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'text',         -- text | yes_no | choice
  options TEXT NOT NULL DEFAULT '[]',
  answer TEXT NOT NULL,
  evidence TEXT,                             -- the words in the resume it came from
  status TEXT NOT NULL DEFAULT 'draft',      -- draft | confirmed | dropped
  made_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS onboarding_drafts_user ON onboarding_drafts (user_id, status);

-- The last step of Getting started: what the AI set up from the resume and answers (standard answers, job titles,
-- saved searches, work history) and what follows from the answers (skip boxes, home location, resume file name),
-- waiting for the person to check. data is JSON. Nothing is applied until they confirm.
CREATE TABLE IF NOT EXISTS onboarding_setup (
  user_id TEXT PRIMARY KEY REFERENCES users (id),
  data TEXT NOT NULL,
  note TEXT,                                 -- why the AI part is missing (no credit), shown to them
  made_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',      -- draft | applied
  decided_at TEXT
);

-- A person's resume read into fields (server/resume_builder.py) while they check and edit them, before their resume
-- template is built from them in the admin's template's style. data is JSON.
CREATE TABLE IF NOT EXISTS onboarding_resume (
  user_id TEXT PRIMARY KEY REFERENCES users (id),
  data TEXT NOT NULL,
  source TEXT,                               -- pdf | docx: what it was read from
  status TEXT NOT NULL DEFAULT 'draft',      -- draft (editing) | built (preview shown) | used (it is their template)
  made_at TEXT NOT NULL,
  built_at TEXT
);

CREATE TABLE IF NOT EXISTS onboarding_answers (
  user_id TEXT NOT NULL REFERENCES users (id),
  question_id INTEGER NOT NULL,
  answer TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (user_id, question_id)
);

-- Each person's conversation with the admin. user_id is whose conversation it is; from_admin says who wrote it.
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  sender_id TEXT NOT NULL REFERENCES users (id),
  from_admin INTEGER NOT NULL DEFAULT 0,
  type TEXT NOT NULL DEFAULT 'other',        -- question | issue | billing | feature | other
  body TEXT NOT NULL,
  at TEXT NOT NULL,
  read_at TEXT,                              -- when the other side saw it
  status TEXT NOT NULL DEFAULT 'open'        -- open | done (the admin marks a conversation done)
);
CREATE INDEX IF NOT EXISTS messages_user ON messages (user_id, id);
