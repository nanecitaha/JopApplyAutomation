// The live Workday tests' ledger: every posting they have submitted, so none is sent twice. It is its own small
// database next to Job Apply's (data/workday-live-ledger.db), so the app's own database schema is untouched.
import { mkdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCHEMA = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'schema.sql'), 'utf8');

export const ledgerPath = (config) => join(dirname(config.dbPath), 'workday-live-ledger.db');

export function openLedger(path) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  return db;
}

export function hasSubmitted(db, url) {
  return Boolean(db.prepare('SELECT 1 FROM live_submissions WHERE url = ?').get(url));
}

// A posting is in the ledger once: a second record keeps the first one's date and confirmation.
export function recordSubmission(db, { url, company = null, email = null, confirmation = null, submittedAt = new Date().toISOString() }) {
  db.prepare(`INSERT INTO live_submissions (url, company, email, confirmation, submitted_at) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT (url) DO NOTHING`).run(url, company, email, confirmation, submittedAt);
}

export function listSubmissions(db) {
  return db.prepare('SELECT url, company, email, confirmation, submitted_at FROM live_submissions ORDER BY submitted_at').all();
}

// The site's own words once the outcome is known (the row was written at the Submit click).
export function confirmSubmission(db, url, confirmation) {
  db.prepare('UPDATE live_submissions SET confirmation = ? WHERE url = ?').run(confirmation, url);
}
