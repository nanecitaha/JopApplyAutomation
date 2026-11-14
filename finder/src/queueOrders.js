// Saved queue orders. The apply order lives in jobs.queue_position; these tables keep copies of it, so the queue can be
// re-sorted (by date, site, company...) and the hand-made custom order brought back later. Every change made here saves
// the order it replaces first, as a backup, so nothing is lost.
import { placeByDate, QUEUE_STATUSES } from './queue.js';

const STEP = 1024;
const KEEP_BACKUPS = 20;
const fail = (status, message) => Object.assign(new Error(message), { status });
const inQueue = `closed_at IS NULL AND status IN (${QUEUE_STATUSES.map((s) => `'${s}'`).join(', ')})`;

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

// Copies the current apply order (the jobs now in the queue) under a name. Returns its id.
function snapshot(db, name, kind, now) {
  const id = Number(db.prepare('INSERT INTO queue_orders (name, kind, created_at) VALUES (?, ?, ?)').run(name, kind, now.toISOString()).lastInsertRowid);
  db.prepare(`INSERT INTO queue_order_items (order_id, url, position) SELECT ?, url, queue_position FROM jobs WHERE ${inQueue} AND queue_position IS NOT NULL`).run(id);
  if (kind === 'backup') {
    const old = db.prepare("SELECT id FROM queue_orders WHERE kind = 'backup' ORDER BY id DESC LIMIT -1 OFFSET ?").all(KEEP_BACKUPS);
    for (const { id: gone } of old) removeOrder(db, gone);
  }
  return id;
}

function removeOrder(db, id) {
  db.prepare('DELETE FROM queue_order_items WHERE order_id = ?').run(id);
  return Number(db.prepare('DELETE FROM queue_orders WHERE id = ?').run(id).changes);
}

export function saveQueueOrder(db, { name } = {}, now = new Date()) {
  const label = String(name ?? '').trim() || `Order of ${now.toLocaleString()}`;
  if (label.length > 100) throw fail(400, 'Keep the name under 100 characters.');
  const id = transaction(db, () => snapshot(db, label, 'saved', now));
  return { id, name: label };
}

export function listQueueOrders(db) {
  return db.prepare(`SELECT o.id, o.name, o.kind, o.created_at AS createdAt, COUNT(i.url) AS jobs
    FROM queue_orders o LEFT JOIN queue_order_items i ON i.order_id = o.id GROUP BY o.id ORDER BY o.id DESC`).all().map((r) => ({ ...r }));
}

export function deleteQueueOrder(db, id) {
  if (!transaction(db, () => removeOrder(db, Number(id)))) throw fail(404, 'No saved order with that id.');
  return { ok: true };
}

// Puts the queue back in a saved order. Jobs that joined the queue since are placed by their posting date, like any
// new job; jobs that left it (applied, closed) stay as they are.
export function restoreQueueOrder(db, id, now = new Date()) {
  const order = db.prepare('SELECT id, name, kind FROM queue_orders WHERE id = ?').get(Number(id));
  if (!order) throw fail(404, 'No saved order with that id.');
  return transaction(db, () => {
    const backupId = snapshot(db, order.kind === 'backup' ? 'Before restoring a backup' : `Before restoring: ${order.name}`, 'backup', now);
    const restored = Number(db.prepare(`UPDATE jobs SET queue_position = (SELECT position FROM queue_order_items i WHERE i.order_id = ? AND i.url = jobs.url)
      WHERE ${inQueue} AND url IN (SELECT url FROM queue_order_items WHERE order_id = ?)`).run(order.id, order.id).changes);
    const newer = db.prepare(`SELECT url FROM jobs WHERE ${inQueue} AND url NOT IN (SELECT url FROM queue_order_items WHERE order_id = ?)
      ORDER BY julianday(posted_at) IS NULL, julianday(posted_at) DESC, rowid`).all(order.id).map((r) => r.url);
    if (newer.length) db.prepare(`UPDATE jobs SET queue_position = NULL WHERE url IN (${newer.map(() => '?')})`).run(...newer);
    for (const url of newer) placeByDate(db, url);
    return { restored, placedByDate: newer.length, backupId };
  });
}

// Applies a sort to the queue itself. `selection` is the dashboard's current list: { from, params, orderBy }, where
// `from` is "FROM jobs j ... WHERE ...". Inside each group (ReadyToApply, then New) the queued jobs it matches go first,
// in that sort; the rest follow in the order they had. The order before is saved as a backup first.
export function applySortToQueue(db, { from, params, orderBy, label }, now = new Date()) {
  return transaction(db, () => {
    const backupId = snapshot(db, `Before sorting by ${label}`, 'backup', now);
    let moved = 0;
    const set = db.prepare('UPDATE jobs SET queue_position = ? WHERE url = ?');
    for (const status of QUEUE_STATUSES) {
      const first = db.prepare(`SELECT j.url ${from} AND j.status = ? AND j.closed_at IS NULL ORDER BY ${orderBy}`).all(...params, status).map((r) => r.url);
      const picked = new Set(first);
      const rest = db.prepare('SELECT url FROM jobs WHERE closed_at IS NULL AND status = ? ORDER BY queue_position IS NULL, queue_position, rowid').all(status)
        .map((r) => r.url).filter((u) => !picked.has(u));
      [...first, ...rest].forEach((url, i) => set.run(STEP * (i + 1), url));
      moved += first.length;
    }
    return { moved, backupId };
  });
}
