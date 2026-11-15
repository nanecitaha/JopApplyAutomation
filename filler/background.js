// Background worker: owns all writes to the answer bank so frames and the panel never overwrite each other, and runs
// the searches the website asks for (crawl/runner.js). A module (manifest "type": "module").
import './lib/match.js';
import './lib/connection.js';
import { crawlHandlers, startCrawlLoop } from './crawl/runner.js';
const M = globalThis.JAFMatch;
const C = globalThis.SFConnection;
startCrawlLoop();

const enablePanel = () => chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
chrome.runtime.onInstalled.addListener(async () => { await ensureBank(); enablePanel(); });
chrome.runtime.onStartup.addListener(enablePanel);

let queue = Promise.resolve();
const serial = fn => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; };

async function ensureBank() {
  const { bank } = await chrome.storage.local.get('bank');
  if (!bank || !bank.entries) await chrome.storage.local.set({ bank: M.seedBank() });
}

async function load() {
  await ensureBank();
  return (await chrome.storage.local.get('bank')).bank;
}
// The database on the server holds the bank; chrome.storage keeps the copy the matching reads.
// Where the server is and the key: from the download (connection.json), else from Settings.
async function serverBase() {
  const { settings } = await chrome.storage.local.get('settings');
  return (await C.target(settings)).base;
}
async function serverHeaders(headers = {}) {
  const { settings } = await chrome.storage.local.get('settings');
  return C.headers(settings, headers);
}

async function pushChanges(prev, next) {
  const before = (prev && prev.entries) || {};
  const entries = Object.values(next.entries).filter(e => JSON.stringify(e) !== JSON.stringify(before[e.id]));
  const deleted = Object.keys(before).filter(id => !next.entries[id]);
  if (!entries.length && !deleted.length) return;
  try {
    const res = await fetch(await serverBase() + '/bank/upsert', { method: 'POST', headers: await serverHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ entries, deleted }) });
    if (!res.ok) throw new Error(String(res.status));
  } catch (e) {
    await chrome.storage.local.set({ bankUnsent: true }); // sent whole on the next sync
  }
}

async function store(bank) {
  const { bank: prev } = await chrome.storage.local.get('bank');
  await chrome.storage.local.set({ bank });
  await pushChanges(prev, bank);
}

async function syncBank() {
  const base = await serverBase();
  const { bank, bankUnsent } = await chrome.storage.local.get(['bank', 'bankUnsent']);
  if (bankUnsent && bank) {
    const sent = await fetch(base + '/bank/upsert', { method: 'POST', headers: await serverHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ entries: Object.values(bank.entries) }) });
    if (!sent.ok) throw new Error(sent.status === 401 ? await C.noteRefusal(sent) : `The server returned HTTP ${sent.status}.`);
    await chrome.storage.local.set({ bankUnsent: false });
  }
  const res = await fetch(base + '/bank', { headers: await serverHeaders() });
  if (res.status === 401) throw new Error(await C.noteRefusal(res));
  await C.noteLatest(res);
  const { entries } = await res.json();
  if (entries && Object.keys(entries).length) await chrome.storage.local.set({ bank: { version: 1, entries } });
  return { ok: true, count: Object.keys(entries || {}).length };
}
const newId = () => 'q' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

async function saveItems(items) {
  const bank = await load();
  const list = Object.values(bank.entries);
  let created = 0, updated = 0;
  for (const it of items || []) {
    const n = M.normalize(it.question);
    if (!n) continue;
    let e = it.entryId && bank.entries[it.entryId];
    if (!e && !it.forceNew) e = list.find(x => (x.aliases || []).includes(n));
    const now = Date.now();
    if (e) {
      if (!e.aliases.includes(n)) e.aliases.push(n);
      e.notAliases = (e.notAliases || []).filter(x => x !== n);
      if (it.answer) e.answer = it.answer;
      if (it.options && it.options.length) e.options = it.options;
      e.uses = (e.uses || 0) + 1;
      e.updatedAt = now;
      updated++;
    } else {
      const id = newId();
      e = bank.entries[id] = { id, q: it.question, aliases: [n], notAliases: [], answer: it.answer || '', hints: [],
        verify: it.kind === 'textarea', options: it.options || [], uses: 1, createdAt: now, updatedAt: now };
      list.push(e);
      created++;
    }
  }
  await store(bank);
  return { created, updated };
}

async function addAlias({ entryId, question }) {
  const bank = await load();
  const e = bank.entries[entryId];
  if (!e) return { ok: false };
  const n = M.normalize(question);
  if (!e.aliases.includes(n)) e.aliases.push(n);
  e.notAliases = (e.notAliases || []).filter(x => x !== n);
  e.updatedAt = Date.now();
  await store(bank);
  return { ok: true };
}

async function addNotAlias({ entryId, question }) {
  const bank = await load();
  const e = bank.entries[entryId];
  if (!e) return { ok: false };
  const n = M.normalize(question);
  e.notAliases = [...new Set([...(e.notAliases || []), n])];
  e.aliases = e.aliases.filter(x => x !== n);
  await store(bank);
  return { ok: true };
}

async function putEntry({ entry }) {
  const bank = await load();
  const e = bank.entries[entry.id];
  if (!e) return { ok: false };
  Object.assign(e, { answer: entry.answer, q: entry.q || e.q, verify: !!entry.verify, updatedAt: Date.now() });
  if (Array.isArray(entry.hints)) e.hints = entry.hints;
  if (Array.isArray(entry.aliases)) e.aliases = entry.aliases.map(M.normalize).filter(Boolean);
  await store(bank);
  return { ok: true };
}

async function deleteEntry({ id }) {
  const bank = await load();
  delete bank.entries[id];
  await store(bank);
  return { ok: true };
}

async function importBank({ data, mode }) {
  if (!data || typeof data.entries !== 'object') throw new Error('Not an answer-bank file (missing "entries").');
  const bank = mode === 'replace' ? { version: 1, entries: {} } : await load();
  let n = 0;
  const union = (a, b) => [...new Set([...(a || []), ...(b || [])])];
  for (const [id, e] of Object.entries(data.entries)) {
    if (!e || !Array.isArray(e.aliases)) continue;
    const cur = bank.entries[id];
    // Merging into an existing entry adds the file's wordings but keeps your current answer, so importing an
    // older or expanded export never rolls back an answer you've changed since.
    bank.entries[id] = cur && mode !== 'replace'
      ? { ...cur, aliases: union(cur.aliases, e.aliases), notAliases: union(cur.notAliases, e.notAliases),
          options: union(cur.options, e.options), hints: union(cur.hints, e.hints),
          answer: cur.answer || e.answer || '', updatedAt: Date.now() }
      : { notAliases: [], hints: [], options: [], verify: false, uses: 0, ...e, id };
    n++;
  }
  await store(bank);
  return { ok: true, imported: n };
}

const handlers = { saveItems: m => saveItems(m.items), addAlias, addNotAlias, putEntry, deleteEntry, importBank,
  getBank: () => load(), syncBank, resetBank: async () => { await store(M.seedBank()); return { ok: true }; }, ...crawlHandlers };

chrome.runtime.onMessage.addListener((msg, sender, send) => {
  const h = msg && !msg.target && handlers[msg.type];
  if (!h) return false;
  serial(() => h(msg)).then(send, err => send({ error: String(err && err.message || err) }));
  return true;
});
