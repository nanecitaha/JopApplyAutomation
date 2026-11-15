// Saved queue orders. Each person's apply order lives in user_jobs.queue_position; these tables keep copies of it, so
// the queue can be re-sorted (by date, site, company...) and the hand-made custom order brought back later. Every change
// made here saves the order it replaces first, as a backup, so nothing is lost. Orders are the person's own: one never
// sees, restores or deletes another's.
import { placeByDate, QUEUE_STATUSES } from './queue.js';
import { uidOf } from './shared/scoped.js';

const STEP = 1024;
const KEEP_BACKUPS = 20;
const fail = (status, message) => Object.assign(new Error(message), { status });
// Queued jobs (u: user_jobs, j: jobs). Every command using it says u.user_id = ? itself, just before it.
const IN_QUEUE = `j.closed_at IS NULL AND u.status IN (${QUEUE_STATUSES.map((s) => `'${s}'`).join(', ')})`;

function transaction(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// Copies the person's current apply order (the jobs now in their queue) under a name. Returns its id.
function snapshot(db, name, kind, now) {
  const id = Number(db.prepare('INSERT INTO queue_orders (user_id, name, kind, created_at) VALUES (?, ?, ?, ?)').run(uidOf(db), name, kind, now.toISOString()).lastInsertRowid);
  db.prepare(`INSERT INTO queue_order_items (order_id, url, position) SELECT ?, u.url, u.queue_position FROM user_jobs u JOIN jobs j ON j.url = u.url
    WHERE u.user_id = ? AND ${IN_QUEUE} AND u.queue_position IS NOT NULL`).run(id, uidOf(db));
  if (kind === 'backup') {
    const old = db.prepare("SELECT id FROM queue_orders WHERE user_id = ? AND kind = 'backup' ORDER BY id DESC LIMIT -1 OFFSET ?").all(uidOf(db), KEEP_BACKUPS);
    for (const { id: gone } of old) removeOrder(db, gone);
  }
  return id;
}

// Removes one of this person's orders. Another person's id removes nothing.
function removeOrder(db, id) {
  if (!db.prepare('SELECT 1 FROM queue_orders WHERE user_id = ? AND id = ?').get(uidOf(db), id)) return 0;
  db.prepare('DELETE FROM queue_order_items WHERE order_id = ?').run(id);
  return Number(db.prepare('DELETE FROM queue_orders WHERE user_id = ? AND id = ?').run(uidOf(db), id).changes);
}

export function saveQueueOrder(db, { name } = {}, now = new Date()) {
  const label = String(name ?? '').trim() || `Order of ${now.toLocaleString()}`;
  if (label.length > 100) throw fail(400, 'Keep the name under 100 characters.');
  const id = transaction(db, () => snapshot(db, label, 'saved', now));
  return { id, name: label };
}

export function listQueueOrders(db) {
  return db.prepare(`SELECT o.id, o.name, o.kind, o.created_at AS createdAt, COUNT(i.url) AS jobs
    FROM queue_orders o LEFT JOIN queue_order_items i ON i.order_id = o.id WHERE o.user_id = ? GROUP BY o.id ORDER BY o.id DESC`).all(uidOf(db)).map((r) => ({ ...r }));
}

export function deleteQueueOrder(db, id) {
  if (!transaction(db, () => removeOrder(db, Number(id)))) throw fail(404, 'No saved order with that id.');
  return { ok: true };
}

// Puts the person's queue back in a saved order. Jobs that joined it since are placed by their posting date, like any
// new job; jobs that left it (applied, closed) stay as they are.
export function restoreQueueOrder(db, id, now = new Date()) {
  const order = db.prepare('SELECT id, name, kind FROM queue_orders WHERE user_id = ? AND id = ?').get(uidOf(db), Number(id));
  if (!order) throw fail(404, 'No saved order with that id.');
  return transaction(db, () => {
    const backupId = snapshot(db, order.kind === 'backup' ? 'Before restoring a backup' : `Before restoring: ${order.name}`, 'backup', now);
    const restored = Number(db.prepare(`UPDATE user_jobs SET queue_position = (SELECT position FROM queue_order_items i WHERE i.order_id = ? AND i.url = user_jobs.url)
      WHERE user_id = ? AND url IN (SELECT u.url FROM user_jobs u JOIN jobs j ON j.url = u.url WHERE u.user_id = ? AND ${IN_QUEUE})
        AND url IN (SELECT url FROM queue_order_items WHERE order_id = ?)`).run(order.id, uidOf(db), uidOf(db), order.id).changes);
    const newer = db.prepare(`SELECT u.url FROM user_jobs u JOIN jobs j ON j.url = u.url WHERE u.user_id = ? AND ${IN_QUEUE}
      AND u.url NOT IN (SELECT url FROM queue_order_items WHERE order_id = ?)
      ORDER BY julianday(j.posted_at) IS NULL, julianday(j.posted_at) DESC, j.rowid`).all(uidOf(db), order.id).map((r) => r.url);
    const clear = db.prepare('UPDATE user_jobs SET queue_position = NULL WHERE user_id = ? AND url = ?');
    for (const url of newer) clear.run(uidOf(db), url);
    for (const url of newer) placeByDate(db, url);
    return { restored, placedByDate: newer.length, backupId };
  });
}

// Applies a sort to the person's queue itself. `selection` is the dashboard's current list (jobSelection): { from,
// params, orderBy }, where `from` is "FROM user_jobs u JOIN jobs j ... WHERE u.user_id = ? ...". Inside each group
// (ReadyToApply, then New) the queued jobs it matches go first, in that sort; the rest follow in the order they had.
// The order before is saved as a backup first.
export function applySortToQueue(db, { from, params, orderBy, label }, now = new Date()) {
  return transaction(db, () => {
    const backupId = snapshot(db, `Before sorting by ${label}`, 'backup', now);
    let moved = 0;
    const set = db.prepare('UPDATE user_jobs SET queue_position = ? WHERE user_id = ? AND url = ?');
    for (const status of QUEUE_STATUSES) {
      const first = db.prepare(`SELECT j.url ${from} AND u.status = ? AND j.closed_at IS NULL ORDER BY ${orderBy}`).all(...params, status).map((r) => r.url);
      const picked = new Set(first);
      const rest = db.prepare(`SELECT u.url FROM user_jobs u JOIN jobs j ON j.url = u.url WHERE u.user_id = ? AND j.closed_at IS NULL AND u.status = ?
        ORDER BY u.queue_position IS NULL, u.queue_position, u.rowid`).all(uidOf(db), status).map((r) => r.url).filter((u) => !picked.has(u));
      [...first, ...rest].forEach((url, i) => set.run(STEP * (i + 1), uidOf(db), url));
      moved += first.length;
    }
    return { moved, backupId };
  });
}
