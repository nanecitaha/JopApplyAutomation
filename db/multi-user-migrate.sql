-- Turns a one-person database into the several-people shape (docs/multi-user.md). Every existing row becomes the
-- admin's. Never runs by itself: it runs only from the migration command, with the owner's go, after a backup, inside
-- one transaction (all or nothing), with foreign keys off. Before it: schema.sql and users.sql, and the admin's row in
-- users. The command puts that id in temp.migration_admin first.
--
-- Each changed table is rebuilt (a new table, the rows copied, the old one dropped), because SQLite can't add a
-- NOT NULL column without a default or change a key in place, and a default would let a row with no owner in later.

-- The command checks first that it hasn't run already and that the admin exists (server/multi_user_migrate.py).

-- jobs: each posting stays; its state moves to user_jobs as the admin's.
INSERT INTO user_jobs (user_id, url, status, manual_only, queue_position, source, search_url, added_at, updated_at)
  SELECT (SELECT id FROM temp.migration_admin), url, status, manual_only, queue_position, source, search_url, first_seen, last_seen FROM jobs;
DROP INDEX IF EXISTS jobs_queue;
DROP INDEX IF EXISTS jobs_queue_order;
CREATE TABLE jobs_new (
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
INSERT INTO jobs_new SELECT url, ats, board, posting_id, company, title, location, region, workplace, apply_url, posted_at, first_seen, last_seen, closed_at, apply_checked_at FROM jobs;
DROP TABLE jobs;
ALTER TABLE jobs_new RENAME TO jobs;

CREATE TABLE saved_searches_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  label TEXT NOT NULL,
  url TEXT NOT NULL,
  max_jobs INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  last_run_at TEXT,
  UNIQUE (user_id, url)
);
INSERT INTO saved_searches_new SELECT id, (SELECT id FROM temp.migration_admin), label, url, max_jobs, created_at, last_run_at FROM saved_searches;
DROP TABLE saved_searches;
ALTER TABLE saved_searches_new RENAME TO saved_searches;

CREATE TABLE settings_new (
  user_id TEXT NOT NULL REFERENCES users (id),
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);
INSERT INTO settings_new SELECT (SELECT id FROM temp.migration_admin), key, value FROM settings;
DROP TABLE settings;
ALTER TABLE settings_new RENAME TO settings;

CREATE TABLE application_runs_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  mode TEXT NOT NULL,
  requested INTEGER NOT NULL,
  planned INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  end_reason TEXT
);
INSERT INTO application_runs_new SELECT id, (SELECT id FROM temp.migration_admin), mode, requested, planned, started_at, ended_at, end_reason FROM application_runs;
DROP TABLE application_runs;
ALTER TABLE application_runs_new RENAME TO application_runs;

DROP INDEX IF EXISTS applications_job;
CREATE TABLE applications_new (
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
  submitted_at TEXT
);
INSERT INTO applications_new SELECT id, (SELECT id FROM temp.migration_admin), run_id, job_url, apply_url, company, title, mode, status, reason, resume_source, started_at, ended_at, submitted_at FROM applications;
DROP TABLE applications;
ALTER TABLE applications_new RENAME TO applications;
CREATE INDEX applications_job ON applications (user_id, job_url);

DROP INDEX IF EXISTS answers_application;
CREATE TABLE application_answers_new (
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
INSERT INTO application_answers_new SELECT id, (SELECT id FROM temp.migration_admin), application_id, question, kind, options, answer, source, entry_id, required, note, review, corrected_answer, created_at FROM application_answers;
DROP TABLE application_answers;
ALTER TABLE application_answers_new RENAME TO application_answers;
CREATE INDEX answers_application ON application_answers (user_id, application_id);

CREATE TABLE answer_bank_new (
  user_id TEXT NOT NULL REFERENCES users (id),
  id TEXT NOT NULL,
  q TEXT NOT NULL,
  answer TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id)
);
INSERT INTO answer_bank_new SELECT (SELECT id FROM temp.migration_admin), id, q, answer, data, updated_at FROM answer_bank;
DROP TABLE answer_bank;
ALTER TABLE answer_bank_new RENAME TO answer_bank;

CREATE TABLE resumes_new (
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
  context_key TEXT
);
INSERT INTO resumes_new SELECT id, (SELECT id FROM temp.migration_admin), job_url, company, role, tech_stack, folder_path, source, job_description, created_at, context_key FROM resumes;
DROP TABLE resumes;
ALTER TABLE resumes_new RENAME TO resumes;

CREATE TABLE ai_usage_new (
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
INSERT INTO ai_usage_new (id, user_id, purpose, model, input_tokens, output_tokens, cost_usd, job_url, created_at)
  SELECT id, (SELECT id FROM temp.migration_admin), purpose, model, input_tokens, output_tokens, cost_usd, job_url, created_at FROM ai_usage;
DROP TABLE ai_usage;
ALTER TABLE ai_usage_new RENAME TO ai_usage;
CREATE INDEX ai_usage_user ON ai_usage (user_id, created_at);

CREATE TABLE ai_answers_new (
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
INSERT INTO ai_answers_new SELECT (SELECT id FROM temp.migration_admin), job_url, question_key, context_key, status, answer, reason, created_at FROM ai_answers;
DROP TABLE ai_answers;
ALTER TABLE ai_answers_new RENAME TO ai_answers;

CREATE TABLE accounts_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  site_key TEXT NOT NULL,
  site TEXT,
  company TEXT,
  email TEXT NOT NULL,
  password TEXT,
  status TEXT NOT NULL,
  reason TEXT,
  signup_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  verified_at TEXT,
  UNIQUE (user_id, site_key, email)
);
INSERT INTO accounts_new SELECT id, (SELECT id FROM temp.migration_admin), site_key, site, company, email, password, status, reason, signup_url, created_at, updated_at, verified_at FROM accounts;
DROP TABLE accounts;
ALTER TABLE accounts_new RENAME TO accounts;

CREATE TABLE queue_orders_new (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'saved',
  created_at TEXT NOT NULL
);
INSERT INTO queue_orders_new SELECT id, (SELECT id FROM temp.migration_admin), name, kind, created_at FROM queue_orders;
DROP TABLE queue_orders;
ALTER TABLE queue_orders_new RENAME TO queue_orders;
-- queue_order_items stays as it is: each row belongs to its order, and the order to one person.
