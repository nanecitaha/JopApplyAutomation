// The live suite's record: every account it has made (from accounts.db) and every application it has submitted.
// Passwords are never returned or printed.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCHEMA = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'schema.sql'), 'utf8');

export function ensureLedger(db) {
  db.exec(SCHEMA);
  return db;
}

export function hasSubmitted(db, url) {
  ensureLedger(db);
  return Boolean(db.prepare('SELECT 1 FROM live_submissions WHERE url = ?').get(url));
}

export function recordSubmission(db, { url, company = null, email, confirmation, submittedAt = new Date().toISOString() }) {
  ensureLedger(db);
  db.prepare(`INSERT INTO live_submissions (url, company, email, confirmation, submitted_at) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT (url) DO NOTHING`).run(url, company, email, confirmation, submittedAt);
}

// Accounts as rows without the password column.
export function listAll(db) {
  return db.prepare(`SELECT site_key, site, company, email, status, created_at FROM accounts ORDER BY created_at`).all();
}

export function listSubmissions(db) {
  ensureLedger(db);
  return db.prepare('SELECT url, company, email, confirmation, submitted_at FROM live_submissions ORDER BY submitted_at').all();
}
