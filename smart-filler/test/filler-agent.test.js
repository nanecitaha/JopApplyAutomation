// The field agent in the extension's form filler (filler/content.js, docs/no-stop-filler.md step 5), on local fake
// widgets with no roles a known pattern could use. The AI is stood in for by a script that picks actions from the
// element list it's given, and the server's recipe store by a Map. Headless Chrome on page.setContent: no site, no
// server and no AI is reached.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const file = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const MATCH = file('../../filler/lib/match.js');
const CONTENT = file('../../filler/content.js');
const STUB = `Object.defineProperty(window, 'chrome', { configurable: true, value: { runtime: {
  onMessage: { addListener: (fn) => { window.__jaf = fn; } },
  sendMessage: async (msg) => window.__ext(msg) },
  storage: { local: { get: async () => ({}) } } } });`;

let browser;
before(async () => { browser = await chromium.launch({ headless: true, channel: 'chrome' }); });
after(async () => { await browser?.close(); });

// brain(packet, n) -> one step, like /ai/field-step. Every packet the agent sent is kept.
async function open(body, brain, recipes = new Map()) {
  const page = await browser.newPage();
  const packets = [];
  await page.exposeFunction('__ext', async (msg) => {
    if (msg.type === 'agentStep') { packets.push(msg.packet); return { ok: true, step: { text: '', key: '', ref: '', reason: '', ...brain(msg.packet, packets.length) } }; }
    if (msg.type === 'recipeFind') return { ok: true, recipe: recipes.get(`${msg.site}|${msg.signature}`) || null };
    if (msg.type === 'recipeSave') { recipes.set(`${msg.site}|${msg.signature}`, msg.steps); return { ok: true }; }
    if (msg.type === 'recipeForget') { recipes.delete(`${msg.site}|${msg.signature}`); return { ok: true }; }
    if (msg.type === 'trustedInput') { if (Number.isFinite(msg.x)) await page.mouse.click(msg.x, msg.y); if (msg.text) await page.keyboard.insertText(msg.text); return { ok: true }; }
    return {};
  });
  await page.setContent(`<!doctype html><html><body>${body}</body></html>`);
  for (const content of [STUB, MATCH, CONTENT]) await page.addScriptTag({ content });
  const ask = (type, extra = {}) => page.evaluate((msg) => new Promise((done) => window.__jaf({ ...msg, target: 'content' }, {}, done)), { type, ...extra });
  return { page, ask, packets, recipes };
}
const ref = (packet, text, where) => packet.tree.find((e) => e.text === text && (!where || true))?.ref;
// The stand-in AI: choose the answer if it's listed, else open the widget.
const chooser = (opener) => (p) => {
  const pick = ref(p, p.answer);
  if (pick) return { action: 'click', ref: pick };
  const open = ref(p, opener);
  return open ? { action: 'click', ref: open } : { action: 'stop' };
};

// A dropdown made of plain divs: no role, no input, no class a pattern knows. Choosing clears the error.
const DIV_SELECT = `
  <div class="q"><div class="lbl">Favorite tool</div><div class="trigger" tabindex="0">Pick one</div><div class="err">This field is required</div></div>
  <button type="submit">Submit application</button>
  <script>
    const t = document.querySelector('.trigger');
    t.addEventListener('click', () => {
      if (document.querySelector('.pop')) return;
      const pop = document.createElement('div'); pop.className = 'pop';
      for (const o of ['Hammer', 'Circular saw', 'Drill']) {
        const d = document.createElement('div'); d.className = 'item'; d.tabIndex = 0; d.textContent = o;
        d.addEventListener('click', () => { t.textContent = o; pop.remove(); document.querySelector('.err')?.remove(); });
        pop.appendChild(d);
      }
      document.body.appendChild(pop);
    });
  </script>`;

test('a flagged field nothing knows is filled by the agent, saved as a recipe, and replayed with no AI next time', async () => {
  const recipes = new Map();
  const first = await open(DIV_SELECT, chooser('Pick one'), recipes);
  try {
    const { items } = await first.ask('errorFields');
    assert.deepEqual(items.map((i) => [i.question, i.error]), [['Favorite tool', 'This field is required']]);
    const r = await first.ask('agentAnswer', { key: items[0].key, answer: 'Circular saw' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(await first.page.textContent('.trigger'), 'Circular saw');
    assert.equal(first.packets.length, 2);
    // Never offered: the Submit button.
    assert.ok(first.packets.every((p) => !p.tree.some((e) => /submit/i.test(e.text))), JSON.stringify(first.packets[0].tree));
    assert.equal(recipes.size, 1);
    const [steps] = recipes.values();
    assert.deepEqual(steps.map((s) => [s.action, s.where, s.text]), [['click', 'field', 'Pick one'], ['click', 'popup', '{answer}']]);
  } finally { await first.page.close(); }
  const second = await open(DIV_SELECT, () => { throw new Error('the AI must not be asked'); }, recipes);
  try {
    const { items } = await second.ask('errorFields');
    const r = await second.ask('agentAnswer', { key: items[0].key, answer: 'Drill' });
    assert.deepEqual([r.ok, r.how], [true, 'recipe']);
    assert.equal(await second.page.textContent('.trigger'), 'Drill');
    assert.equal(second.packets.length, 0);
  } finally { await second.page.close(); }
});

test('a known field the patterns can\'t fill gets the agent when the AI is on', async () => {
  const { page, ask, packets } = await open(`
    <label for="cb">Preferred start</label><div id="cb" role="combobox" tabindex="0">Choose</div>
    <script>
      const cb = document.getElementById('cb');
      cb.addEventListener('click', () => {
        const pop = document.createElement('div'); pop.className = 'popover';
        for (const o of ['Immediately', 'In two weeks']) { const p = document.createElement('p'); p.textContent = o; p.onclick = () => { cb.textContent = o; pop.remove(); }; pop.appendChild(p); }
        document.body.appendChild(pop);
      });
    </script>`, chooser('Choose'));
  try {
    const it = (await ask('fill', { threshold: 0.6 })).items.find((i) => i.question === 'Preferred start');
    const off = await ask('fillAi', { fid: it.fid, answer: 'In two weeks' });
    assert.equal(off.ok, false);
    assert.equal(packets.length, 0, 'no agent unless the panel turns it on');
    const on = await ask('fillAi', { fid: it.fid, answer: 'In two weeks', agent: true });
    assert.equal(on.ok, true);
    assert.equal(await page.textContent('#cb'), 'In two weeks');
  } finally { await page.close(); }
});

test('the agent stops at an AI check, and after 8 actions, and when nothing changes', async () => {
  const trap = await open(DIV_SELECT, () => ({ action: 'ai_check', reason: 'AI check: "Favorite tool"' }));
  try {
    const { items } = await trap.ask('errorFields');
    assert.match((await trap.ask('agentAnswer', { key: items[0].key, answer: 'Drill' })).aiCheck, /AI check/);
  } finally { await trap.page.close(); }
  // A button that changes the page a little every time but never fills the field: the 8-action cap.
  const busy = await open(`<div class="q"><div class="lbl">Team size</div><div class="spin" tabindex="0">Tap</div><span id="n">0</span><div class="err">Required</div></div>
    <script>document.querySelector('.spin').onclick = () => { document.getElementById('n').textContent = String(+document.getElementById('n').textContent + 1); };</script>`,
  (p) => ({ action: 'click', ref: ref(p, 'Tap') }));
  try {
    const { items } = await busy.ask('errorFields');
    const r = await busy.ask('agentAnswer', { key: items[0].key, answer: '5' });
    assert.equal(r.ok, false);
    assert.equal(busy.packets.length, 8);
  } finally { await busy.page.close(); }
  // A button that does nothing: stopped after the same look three times, well before 8.
  const still = await open(`<div class="q"><div class="lbl">Team size</div><div class="spin" tabindex="0">Tap</div><div class="err">Required</div></div>`,
    (p) => ({ action: 'click', ref: ref(p, 'Tap') }));
  try {
    const { items } = await still.ask('errorFields');
    await still.ask('agentAnswer', { key: items[0].key, answer: '5' });
    assert.ok(still.packets.length <= 3, String(still.packets.length));
  } finally { await still.page.close(); }
});
