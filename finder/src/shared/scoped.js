// Whose request this is (docs/multi-user.md, "Keeping people apart"). The dashboard, the finder and the accounts
// tool all read one database; every read and write of a person's own rows takes the person from the database handle
// it was given: forUser(db, id) makes that handle, uidOf(handle) reads it back, and throws when there is no person, so
// a missing person stops the request instead of reaching everyone's rows. Postings, boards and descriptions are shared
// and work with either handle. server/test_scoped_sql.py checks that every such command says user_id.

const fail = (status, message) => Object.assign(new Error(message), { status });

export function forUser(db, uid) {
  if (!uid) throw fail(401, 'No signed-in person.');
  const raw = db.raw ?? db;
  return { prepare: (sql) => raw.prepare(sql), exec: (sql) => raw.exec(sql), close: () => raw.close(), uid: String(uid), dataDir: raw.dataDir, raw };
}

export function uidOf(db) {
  if (!db?.uid) throw fail(401, 'No signed-in person.');
  return db.uid;
}

// The approved people, for work done for everyone at once (a board poll adds its new postings to each person's list).
export function everyone(db) {
  return (db.raw ?? db).prepare("SELECT id FROM users WHERE status = 'approved' ORDER BY created_at").all().map((r) => r.id);
}

// The approved admins. What the VPS itself does on job sites (Discover, Describe, a crawl's leftover Apply links) is for
// them only: everyone else's searches run in their own Smart Filler (docs/phase-2-extension.md).
export function admins(db) {
  return (db.raw ?? db).prepare("SELECT id FROM users WHERE status = 'approved' AND role = 'admin' ORDER BY created_at").all().map((r) => r.id);
}

// The admin: the person the command-line tools work for when none is named.
export function adminId(db) {
  return (db.raw ?? db).prepare("SELECT id FROM users WHERE role = 'admin' AND status = 'approved' ORDER BY created_at LIMIT 1").get()?.id ?? null;
}

// The person a command-line run is for: --user (or JOB_APPLY_USER, set by the dashboard for what its buttons start),
// else the admin.
export function cliPerson(db, given = process.env.JOB_APPLY_USER) {
  const raw = db.raw ?? db;
  const id = given ? raw.prepare("SELECT id FROM users WHERE (id = ? OR email = ?) AND status = 'approved'").get(given, given)?.id : adminId(raw);
  if (!id) throw new Error(given ? `No approved person ${given}.` : 'No admin yet: run server/multi_user_migrate.py first.');
  return forUser(raw, id);
}
