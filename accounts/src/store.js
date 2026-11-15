import { openDb as openShared } from '../../finder/src/db.js';
import { cliPerson, uidOf } from '../../finder/src/shared/scoped.js';

const now = () => new Date().toISOString();

// The shared database, opened the same way the finder opens it (db/schema.sql and db/users.sql), for one person: the
// one named by --user or JOB_APPLY_USER (the server sets it for the filler it starts), else the admin. Their sign-in
// accounts and answers are theirs only.
export async function openDb(path, user = process.env.JOB_APPLY_USER) {
  return cliPerson(await openShared(path), user);
}

// An account belongs to the host it was made on: each company's Workday is its own site with its own accounts.
export function siteKeyOf(url) {
  return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
}

export function findAccount(db, siteKey, email) {
  return db.prepare('SELECT * FROM accounts WHERE user_id = ? AND site_key = ? AND email = ?').get(uidOf(db), siteKey, email) ?? null;
}

// A null password keeps the one already saved: a later failed try must not lose the password of an account that exists.
export function saveAccount(db, { siteKey, site = null, company = null, email, password = null, status, reason = null, signupUrl = null }) {
  const stamp = now();
  const verified = status === 'verified' ? stamp : null;
  db.prepare(`INSERT INTO accounts (user_id, site_key, site, company, email, password, status, reason, signup_url, created_at, updated_at, verified_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT (user_id, site_key, email) DO UPDATE SET site = COALESCE(excluded.site, site), company = COALESCE(excluded.company, company),
                password = COALESCE(excluded.password, password), status = excluded.status, reason = excluded.reason,
                signup_url = COALESCE(excluded.signup_url, signup_url), updated_at = excluded.updated_at,
                verified_at = COALESCE(excluded.verified_at, verified_at)`)
    .run(uidOf(db), siteKey, site, company, email, password, status, reason, signupUrl, stamp, stamp, verified);
  return findAccount(db, siteKey, email);
}

export function listAccounts(db) {
  return db.prepare('SELECT * FROM accounts WHERE user_id = ? ORDER BY updated_at DESC').all(uidOf(db));
}

// Name and phone for sign-up forms that ask for them come from the answer bank, never typed in by hand here.
export function profileFromBank(db) {
  const answer = (id) => db.prepare('SELECT answer FROM answer_bank WHERE user_id = ? AND id = ?').get(uidOf(db), id)?.answer || '';
  return { firstName: answer('first_name'), lastName: answer('last_name'), phone: answer('phone') };
}
