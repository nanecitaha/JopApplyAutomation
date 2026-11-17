-- The one database everyone shares (docs/multi-user.md). Node (the finder and dashboard) and Python (the server) both
-- read this file, then db/users.sql. Every table holding a person's own rows has user_id NOT NULL, and every read and
-- write of it names the person (server/store.py, finder/src/shared/scoped.js). Safe to run every time.
--
-- An older one-person database is never changed here: both sides stop and say to run server/multi_user_migrate.py.

-- Shared by everyone: the job sites, the postings and what they say.
CREATE TABLE IF NOT EXISTS boards (
  ats TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT '',
  slug TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  last_polled TEXT,
  last_status TEXT,
  job_count INTEGER,
  PRIMARY KEY (ats, region, slug)
);
-- One row per posting. Each person's own state for it (status, queue place) is in user_jobs.
CREATE TABLE IF NOT EXISTS jobs (
  url TEXT PRIMARY KEY,
  ats TEXT NOT NULL,
  board TEXT NOT NULL,
  posting_id TEXT,
  company TEXT,
  title TEXT NOT NULL,
  location TEXT,
  region TEXT NOT NULL DEFAULT 'unknown',
  workplace TEXT NOT NULL DEFAULT 'unknown',
  apply_url TEXT,
  posted_at TEXT,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  closed_at TEXT,
  apply_checked_at TEXT
);
CREATE TABLE IF NOT EXISTS job_details (
  url TEXT PRIMARY KEY,
  description TEXT,
  description_file TEXT,
  described_at TEXT,
  describe_error TEXT,
  updated_at TEXT,
  tech_stack TEXT,
  salary TEXT,
  employment_type TEXT
);
CREATE TABLE IF NOT EXISTS company_names (
  ats TEXT NOT NULL,
  board TEXT NOT NULL,
  name TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (ats, board)
);

-- Each person's own.
CREATE TABLE IF NOT EXISTS saved_searches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  label TEXT NOT NULL,
  url TEXT NOT NULL,
  max_jobs INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  last_run_at TEXT,
  UNIQUE (user_id, url)
);

-- Settings shown on the dashboard. value is JSON.
CREATE TABLE IF NOT EXISTS settings (
  user_id TEXT NOT NULL REFERENCES users (id),
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);

-- One row per Start press in the filler panel.
CREATE TABLE IF NOT EXISTS application_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  mode TEXT NOT NULL,
  requested INTEGER NOT NULL,
  planned INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  end_reason TEXT
);
-- One row per job attempted. status: in_progress, submitting, applied, needs_human, unconfirmed, skipped, closed, abandoned.
CREATE TABLE IF NOT EXISTS applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  run_id INTEGER,
  job_url TEXT NOT NULL,
  apply_url TEXT,
  company TEXT,
  title TEXT,
  mode TEXT,
  status TEXT NOT NULL,
  reason TEXT,
  resume_source TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  submitted_at TEXT  -- when Submit was clicked or the application was marked sent; counts toward the daily limits
);
CREATE INDEX IF NOT EXISTS applications_job ON applications (user_id, job_url);
-- Every field of every application. source: bank_exact, bank_fuzzy, bank_topic, ai, site, manual, none.
-- review: pending, approved or corrected (AI answers wait for you on the dashboard).
CREATE TABLE IF NOT EXISTS application_answers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  application_id INTEGER NOT NULL,
  question TEXT NOT NULL,
  kind TEXT,
  options TEXT,
  answer TEXT,
  source TEXT NOT NULL,
  entry_id TEXT,
  required INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  review TEXT,
  corrected_answer TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS answers_application ON application_answers (user_id, application_id);
-- The answer bank. data holds the filler's full entry as JSON. Name entries are locked (users.name).
CREATE TABLE IF NOT EXISTS answer_bank (
  user_id TEXT NOT NULL REFERENCES users (id),
  id TEXT NOT NULL,
  q TEXT NOT NULL,
  answer TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id)
);
-- Each resume made for a job. source: tailored or backup.
CREATE TABLE IF NOT EXISTS resumes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  job_url TEXT,
  company TEXT,
  role TEXT,
  tech_stack TEXT,
  folder_path TEXT,
  source TEXT NOT NULL,
  job_description TEXT,
  created_at TEXT NOT NULL,
  context_key TEXT  -- what the resume was made from; a retry with the same key reuses this resume
);
-- One row per AI call, for the person it was for, so spending can be shown, capped and charged.
CREATE TABLE IF NOT EXISTS ai_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  purpose TEXT NOT NULL,
  kind TEXT,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL,
  job_url TEXT,
  application_id INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_usage_user ON ai_usage (user_id, created_at);
-- AI answers to a job's form questions, saved as soon as they're made. Retrying the job the same day with the same
-- resume, answers and model reuses them instead of paying again; any change to those makes a new answer.
CREATE TABLE IF NOT EXISTS ai_answers (
  user_id TEXT NOT NULL REFERENCES users (id),
  job_url TEXT NOT NULL,
  question_key TEXT NOT NULL,
  context_key TEXT NOT NULL,
  status TEXT NOT NULL,
  answer TEXT NOT NULL DEFAULT '',
  reason TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, job_url, question_key, context_key)
);
-- Field recipes (docs/no-stop-filler.md, step 5): the steps the field agent took to fill a field nothing else could,
-- by site and the field's shape (signature), replayed the next time without the AI. Answers in them are stored as
-- "{answer}", never as the person's words. steps: JSON list of {action, where, path, role, text, key}.
CREATE TABLE IF NOT EXISTS field_recipes (
  user_id TEXT NOT NULL REFERENCES users (id),
  site TEXT NOT NULL,
  signature TEXT NOT NULL,
  question TEXT,
  steps TEXT NOT NULL,
  uses INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, site, signature)
);
-- Sign-in accounts on application sites (Workday and the like), made by accounts/. Each site gets its own random
-- password. It is kept here in plain text for now (the owner's choice); encrypting it is planned.
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  site_key TEXT NOT NULL,           -- the host the account belongs to, like acme.wd5.myworkdayjobs.com
  site TEXT,                        -- the platform, like workday
  company TEXT,
  email TEXT NOT NULL,
  password TEXT,                    -- null until a sign-up form was sent with it
  status TEXT NOT NULL,             -- created, verified, exists, not_needed (guest apply), closed, needs_human, failed
  reason TEXT,
  signup_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  verified_at TEXT,
  UNIQUE (user_id, site_key, email)
);

-- Saved queue orders: a copy of a person's apply order to go back to later. "saved" ones are made by the person; a
-- "backup" is made by itself just before a sort is applied to the queue or an order restored. The items belong to
-- their order, and the order to one person.
CREATE TABLE IF NOT EXISTS queue_orders (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'saved', -- saved | backup
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS queue_order_items (
  order_id INTEGER NOT NULL,
  url TEXT NOT NULL,
  position REAL NOT NULL,
  PRIMARY KEY (order_id, url)
);
