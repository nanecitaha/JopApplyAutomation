// Test databases for one or more test people (docs/multi-user.md). openTestDb gives the handle the app's functions
// take: the admin test person's (forUser). It also makes a temporary view, my_jobs: each posting with that person's
// own state (status, queue place), so a test can read what the old jobs table held in one place.
import { fingerprint } from '../src/shared/accessKey.js';
import { forUser } from '../src/shared/scoped.js';
import { openDb } from '../src/db.js';

export const ADMIN = '00000000-0000-4000-8000-0000000000a1';
export const OTHER = '00000000-0000-4000-8000-0000000000b2';
export const KEY = 'test-key';
export const OTHER_KEY = 'other-key';

export function addPerson(db, id, { key = null, role = 'user', name = 'Test Person', email = `${id}@example.com` } = {}) {
  (db.raw ?? db).prepare(`INSERT OR IGNORE INTO users (id, name, email, role, status, password_hash, key_hash, created_at, folder)
    VALUES (?, ?, ?, ?, 'approved', '!', ?, ?, ?)`).run(id, name, email, role, key ? fingerprint(key) : null, '2026-01-01T00:00:00Z', role === 'admin' ? '.' : `data/users/${id}`);
  return forUser(db, id);
}

export function myJobsView(db, id) {
  const raw = db.raw ?? db;
  raw.exec('DROP VIEW IF EXISTS temp.my_jobs');
  raw.exec(`CREATE TEMP VIEW my_jobs AS SELECT j.*, u.status, u.manual_only, u.queue_position, u.source, u.search_url, u.user_id
    FROM jobs j JOIN user_jobs u ON u.url = j.url AND u.user_id = '${id}'`);
}

export async function openTestDb(path = ':memory:') {
  const raw = await openDb(path);
  const db = addPerson(raw, ADMIN, { key: KEY, role: 'admin', name: 'Test Admin', email: 'admin@example.com' });
  myJobsView(raw, ADMIN);
  return db;
}
