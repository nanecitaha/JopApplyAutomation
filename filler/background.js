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

// Real input for a form widget that ignores scripted clicks and keys (content.js trusted(), docs/no-stop-filler.md
// step 4): a mouse click at the page's coordinates, or keys to the focused element, sent through the debugger
// connection, which the page can't tell from a person's. Attached only for this, then detached.
const KEYS = { ' ': { key: ' ', code: 'Space', keyCode: 32, text: ' ' }, Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 }, ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 }, Tab: { key: 'Tab', code: 'Tab', keyCode: 9 } };
async function trustedInput(msg, sender) {
  const tabId = sender && sender.tab && sender.tab.id;
  if (!tabId) return { ok: false };
  const target = { tabId };
  let attached = false;
  try { await chrome.debugger.attach(target, '1.3'); attached = true; } catch (e) { /* already attached by Smart Filler (Workday): send anyway */ }
  const send = (method, params) => chrome.debugger.sendCommand(target, method, params);
  const pause = ms => new Promise(r => setTimeout(r, ms));
  try {
    if (Number.isFinite(msg.x) && Number.isFinite(msg.y)) {
      const at = { x: msg.x, y: msg.y, button: 'left', clickCount: 1 };
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: msg.x, y: msg.y });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at });
      await pause(40);
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at });
    }
    if (typeof msg.text === 'string' && msg.text) await send('Input.insertText', { text: msg.text.slice(0, 200) });
    for (const name of (msg.keys || []).slice(0, 60)) {
      const k = KEYS[name];
      if (!k) continue;
      await send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, ...(k.text ? { text: k.text } : {}) });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode });
      await pause(60);
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, detail: String(e && e.message || e) };
  } finally {
    if (attached) await chrome.debugger.detach(target).catch(() => {});
  }
}

// ---------- the field agent (docs/no-stop-filler.md, step 5) ----------
// content.js asks for one action at a time; this adds a picture of the field's area (top frame only: a frame's
// coordinates aren't the tab's) and counts the actions: 40 per application (the panel resets the count per job).
const AGENT_PER_APPLICATION = 40;
const agentUsed = new Map(); // tabId -> actions used on this application
async function agentReset(msg) { if (msg.tabId) agentUsed.delete(msg.tabId); else agentUsed.clear(); return { ok: true }; }

const toBase64 = buf => { let s = ''; const b = new Uint8Array(buf); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
async function fieldPicture(windowId, rect, dpr) {
  const shot = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
  const scale = dpr || 1;
  const blob = await (await fetch(shot)).blob();
  const full = await createImageBitmap(blob);
  const sx = Math.max(0, Math.floor(rect.x * scale)), sy = Math.max(0, Math.floor(rect.y * scale));
  const sw = Math.min(full.width - sx, Math.ceil(rect.width * scale)), sh = Math.min(full.height - sy, Math.ceil(rect.height * scale));
  if (sw < 4 || sh < 4) return '';
  const k = Math.min(1, 900 / sw);
  const canvas = new OffscreenCanvas(Math.round(sw * k), Math.round(sh * k));
  canvas.getContext('2d').drawImage(full, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  const out = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  return 'data:image/jpeg;base64,' + toBase64(await out.arrayBuffer());
}
async function digest(text) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return toBase64(h).slice(0, 16);
}
async function agentStep(msg, sender) {
  const tabId = sender && sender.tab && sender.tab.id;
  const used = agentUsed.get(tabId) || 0;
  if (used >= AGENT_PER_APPLICATION) return { ok: true, step: { action: 'stop', reason: `This application has used its ${AGENT_PER_APPLICATION} field-agent actions.` } };
  agentUsed.set(tabId, used + 1);
  let image = '';
  if (msg.rect && sender.frameId === 0) image = await fieldPicture(sender.tab.windowId, msg.rect, msg.dpr).catch(() => '');
  const res = await fetch(await serverBase() + '/ai/field-step', { method: 'POST', headers: await serverHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ ...msg.packet, image }) });
  if (!res.ok) return { ok: false, message: `The server returned HTTP ${res.status}.` };
  const data = await res.json();
  return { ...data, look: image ? await digest(image) : '' };
}
async function recipe(kind, msg) {
  const res = await fetch(await serverBase() + '/recipes/' + kind, { method: 'POST', headers: await serverHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ site: msg.site, signature: msg.signature, steps: msg.steps, question: msg.question }) });
  return res.ok ? res.json() : { ok: false };
}

const handlers = { saveItems: m => saveItems(m.items), addAlias, addNotAlias, putEntry, deleteEntry, importBank,
  getBank: () => load(), syncBank, resetBank: async () => { await store(M.seedBank()); return { ok: true }; }, trustedInput,
  agentStep, agentReset, recipeFind: m => recipe('find', m), recipeSave: m => recipe('save', m), recipeForget: m => recipe('forget', m), ...crawlHandlers };

chrome.runtime.onMessage.addListener((msg, sender, send) => {
  const h = msg && !msg.target && handlers[msg.type];
  if (!h) return false;
  serial(() => h(msg, sender)).then(send, err => send({ error: String(err && err.message || err) }));
  return true;
});
