import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ROOT } from './config.js';

const now = () => new Date().toISOString();

// The shared database. The schema comes from db/schema.sql, like the finder and the server.
export async function openDb(path) {
  const { DatabaseSync } = await import('node:sqlite');
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000');
  db.exec(readFileSync(join(ROOT, 'db', 'schema.sql'), 'utf8'));
  return db;
}

// An account belongs to the host it was made on: each company's Workday is its own site with its own accounts.
export function siteKeyOf(url) {
  return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
}

export function findAccount(db, siteKey, email) {
  return db.prepare('SELECT * FROM accounts WHERE site_key = ? AND email = ?').get(siteKey, email) ?? null;
}

// A null password keeps the one already saved: a later failed try must not lose the password of an account that exists.
export function saveAccount(db, { siteKey, site = null, company = null, email, password = null, status, reason = null, signupUrl = null }) {
  const stamp = now();
  const verified = status === 'verified' ? stamp : null;
  db.prepare(`INSERT INTO accounts (site_key, site, company, email, password, status, reason, signup_url, created_at, updated_at, verified_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT (site_key, email) DO UPDATE SET site = COALESCE(excluded.site, site), company = COALESCE(excluded.company, company),
                password = COALESCE(excluded.password, password), status = excluded.status, reason = excluded.reason,
                signup_url = COALESCE(excluded.signup_url, signup_url), updated_at = excluded.updated_at,
                verified_at = COALESCE(excluded.verified_at, verified_at)`)
    .run(siteKey, site, company, email, password, status, reason, signupUrl, stamp, stamp, verified);
  return findAccount(db, siteKey, email);
}

export function listAccounts(db) {
  return db.prepare('SELECT * FROM accounts ORDER BY updated_at DESC').all();
}

// Name and phone for sign-up forms that ask for them come from the answer bank, never typed in by hand here.
export function profileFromBank(db) {
  const answer = (id) => db.prepare('SELECT answer FROM answer_bank WHERE id = ?').get(id)?.answer || '';
  return { firstName: answer('first_name'), lastName: answer('last_name'), phone: answer('phone') };
}
