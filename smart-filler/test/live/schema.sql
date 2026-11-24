-- Live-suite-only table (not part of db/schema.sql). One row per posting the live tests have submitted.
CREATE TABLE IF NOT EXISTS live_submissions (
  url TEXT PRIMARY KEY,
  company TEXT,
  email TEXT,
  confirmation TEXT,
  submitted_at TEXT NOT NULL
);
