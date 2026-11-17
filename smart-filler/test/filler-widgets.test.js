// The extension's form filler (filler/content.js) on local fake widgets (docs/no-stop-filler.md, step 4): a button
// that opens a list, a long list that draws only what's in view, ARIA radio cards, boxes and lists made of divs, a
// widget that ignores scripted clicks, and a search box whose results don't repeat the answer word for word.
// Headless Chrome on page.setContent: no site and no server is reached. Real input (the extension's debugger
// connection) is stood in for by Playwright's own mouse and keyboard, which pages can't tell from a person's either.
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
  sendMessage: async (msg) => (msg && msg.type === 'trustedInput' ? window.__trusted(msg) : {}) },
  storage: { local: { get: async () => ({}) } } } });`;

let browser;
before(async () => { browser = await chromium.launch({ headless: true, channel: 'chrome' }); });
after(async () => { await browser?.close(); });

async function open(body) {
  const page = await browser.newPage();
  const real = [];
  await page.exposeFunction('__trusted', async (msg) => {
    real.push(msg.keys?.length ? msg.keys.join(' ') : 'click');
    if (Number.isFinite(msg.x)) await page.mouse.click(msg.x, msg.y);
    for (const k of msg.keys || []) await page.keyboard.press(k === ' ' ? 'Space' : k);
    return { ok: true };
  });
  await page.setContent(`<!doctype html><html><body>${body}</body></html>`);
  for (const content of [STUB, MATCH, CONTENT]) await page.addScriptTag({ content });
  const ask = (type, extra = {}) => page.evaluate((msg) => new Promise((done) => window.__jaf({ ...msg, target: 'content' }, {}, done)), { type, ...extra });
  const items = async () => (await ask('fill', { threshold: 0.6 })).items;
  const fillAi = async (question, answer, extra = {}) => {
    const it = (await items()).find((i) => i.question === question);
    assert.ok(it, `no field "${question}" in ${JSON.stringify((await items()).map((i) => [i.question, i.kind]))}`);
    return { it, res: await ask('fillAi', { fid: it.fid, answer, ...extra }) };
  };
  return { page, ask, items, fillAi, real };
}

// A button that opens a list in a portal at the end of the page (Radix / Headless UI style).
const BUTTON_SELECT = `
  <label id="lc">Country of residence</label>
  <button type="button" id="b" aria-haspopup="listbox" aria-labelledby="lc" aria-expanded="false">Select...</button>
  <script>
    const b = document.getElementById('b');
    b.addEventListener('click', () => {
      if (document.getElementById('lst')) { document.getElementById('lst').remove(); b.setAttribute('aria-expanded', 'false'); return; }
      const ul = document.createElement('ul'); ul.id = 'lst'; ul.setAttribute('role', 'listbox'); b.setAttribute('aria-controls', 'lst');
      for (const c of ['United States', 'Canada', 'Mexico']) {
        const li = document.createElement('li'); li.setAttribute('role', 'option'); li.textContent = c;
        li.addEventListener('click', () => { b.textContent = c; ul.remove(); b.setAttribute('aria-expanded', 'false'); });
        ul.appendChild(li);
      }
      setTimeout(() => { document.body.appendChild(ul); b.setAttribute('aria-expanded', 'true'); }, 150); // drawn late
    });
  </script>`;

test('a button that opens a list is a dropdown: opened, read and chosen', async () => {
  const { page, ask, fillAi } = await open(BUTTON_SELECT);
  try {
    const { it, res } = await fillAi('Country of residence', 'Canada');
    assert.equal(it.kind, 'combo');
    assert.equal(res.ok, true);
    assert.equal(await page.textContent('#b'), 'Canada');
    assert.deepEqual((await ask('readOptions', { fid: it.fid })).options, ['United States', 'Canada', 'Mexico']);
  } finally { await page.close(); }
});

// A list of 200 that draws only the 8 rows in view, like react-window.
const LONG_LIST = `
  <label id="ls">Which city?</label>
  <div id="c" role="combobox" tabindex="0" aria-labelledby="ls" aria-expanded="false" aria-controls="box">Select...</div>
  <div id="box" role="listbox" style="display:none;height:160px;overflow-y:auto;position:relative"><div id="pad" style="height:4000px;position:relative"></div></div>
  <script>
    const c = document.getElementById('c'), box = document.getElementById('box'), pad = document.getElementById('pad');
    const draw = () => {
      const first = Math.floor(box.scrollTop / 20);
      pad.innerHTML = '';
      for (let i = first; i < Math.min(first + 8, 200); i++) {
        const o = document.createElement('div'); o.setAttribute('role', 'option'); o.textContent = 'City ' + (i + 1);
        o.style.cssText = 'position:absolute;height:20px;top:' + (i * 20) + 'px';
        o.addEventListener('click', () => { c.textContent = o.textContent; box.style.display = 'none'; c.setAttribute('aria-expanded', 'false'); });
        pad.appendChild(o);
      }
    };
    box.addEventListener('scroll', draw);
    c.addEventListener('click', () => { box.style.display = 'block'; c.setAttribute('aria-expanded', 'true'); draw(); });
  </script>`;

test('a long list is read to the end and an option far down is chosen', async () => {
  const { page, ask, fillAi } = await open(LONG_LIST);
  try {
    const it = (await (async () => (await ask('fill', { threshold: 0.6 })).items)()).find((i) => i.question === 'Which city?');
    const { options } = await ask('readOptions', { fid: it.fid });
    assert.equal(options.length, 200);
    assert.equal(options[199], 'City 200');
    const { res } = await fillAi('Which city?', 'City 150');
    assert.equal(res.ok, true);
    assert.equal(await page.textContent('#c'), 'City 150');
  } finally { await page.close(); }
});

const ARIA = `
  <div role="radiogroup" aria-label="Work preference">
    <div role="radio" aria-checked="false" tabindex="0">Remote</div><div role="radio" aria-checked="false" tabindex="-1">Hybrid</div>
  </div>
  <div role="checkbox" aria-checked="false" tabindex="0" id="terms">I agree to the terms</div>
  <p id="lt">Languages you speak</p>
  <div role="listbox" aria-multiselectable="true" aria-labelledby="lt">
    <div role="option" aria-selected="false">English</div><div role="option" aria-selected="false">Spanish</div><div role="option" aria-selected="false">Turkish</div>
  </div>
  <script>
    for (const r of document.querySelectorAll('[role=radio]')) r.addEventListener('click', () => {
      for (const x of document.querySelectorAll('[role=radio]')) x.setAttribute('aria-checked', String(x === r));
    });
    const t = document.getElementById('terms');
    t.addEventListener('click', () => t.setAttribute('aria-checked', String(t.getAttribute('aria-checked') !== 'true')));
    for (const o of document.querySelectorAll('[role=option]')) o.addEventListener('click', () => o.setAttribute('aria-selected', String(o.getAttribute('aria-selected') !== 'true')));
  </script>`;

test('radios, a box and a list made of divs are fields, and filling them sets their ARIA state', async () => {
  const { page, items, fillAi } = await open(ARIA);
  try {
    const kinds = Object.fromEntries((await items()).map((i) => [i.question, [i.kind, i.options]]));
    assert.deepEqual(kinds['Work preference'], ['buttons', ['Remote', 'Hybrid']]);
    assert.deepEqual(kinds['I agree to the terms'], ['check1', ['I agree to the terms']]);
    assert.deepEqual(kinds['Languages you speak'], ['checkbox', ['English', 'Spanish', 'Turkish']]);
    assert.equal((await fillAi('Work preference', 'Hybrid')).res.ok, true);
    assert.equal((await fillAi('I agree to the terms', 'Yes')).res.ok, true);
    assert.equal((await fillAi('Languages you speak', 'English; Turkish')).res.ok, true);
    const state = await page.evaluate(() => [...document.querySelectorAll('[aria-checked], [aria-selected]')].map((e) => `${e.textContent}:${e.getAttribute('aria-checked') ?? e.getAttribute('aria-selected')}`));
    assert.deepEqual(state, ['Remote:false', 'Hybrid:true', 'I agree to the terms:true', 'English:true', 'Spanish:false', 'Turkish:true']);
  } finally { await page.close(); }
});

test('a widget that ignores scripted clicks gets a real one', async () => {
  const { page, fillAi, real } = await open(`
    <div role="radiogroup" aria-label="Shift"><div role="radio" aria-checked="false">Day</div><div role="radio" aria-checked="false">Night</div></div>
    <script>
      for (const r of document.querySelectorAll('[role=radio]')) r.addEventListener('click', (e) => {
        if (!e.isTrusted) return; // only a person's click counts
        for (const x of document.querySelectorAll('[role=radio]')) x.setAttribute('aria-checked', String(x === r));
      });
    </script>`);
  try {
    assert.equal((await fillAi('Shift', 'Night')).res.ok, true);
    assert.equal(await page.getAttribute('text=Night', 'aria-checked'), 'true');
    assert.ok(real.includes('click'), JSON.stringify(real));
  } finally { await page.close(); }
});

test('a react-select style dropdown (typed, filtered, value shown beside the box) still works as before', async () => {
  const { page, fillAi } = await open(`
    <label for="rs">Are you legally authorized to work in the US?</label>
    <div class="select__control"><div class="select__value-container"><div class="select__placeholder">Select...</div>
      <input id="rs" role="combobox" aria-autocomplete="list" aria-expanded="false"></div></div>
    <script>
      const input = document.getElementById('rs'), vc = input.parentElement;
      const OPTS = ['Yes', 'No'];
      const menu = () => document.querySelector('.select__menu');
      const show = () => {
        menu()?.remove();
        const m = document.createElement('div'); m.className = 'select__menu'; m.setAttribute('role', 'listbox');
        for (const o of OPTS.filter((o) => o.toLowerCase().startsWith(input.value.toLowerCase()))) {
          const d = document.createElement('div'); d.className = 'select__option'; d.setAttribute('role', 'option'); d.textContent = o;
          d.addEventListener('click', () => { vc.querySelector('.select__placeholder, .select__single-value').outerHTML = '<div class="select__single-value">' + o + '</div>'; input.value = ''; menu()?.remove(); });
          m.appendChild(d);
        }
        document.body.appendChild(m);
      };
      input.addEventListener('mousedown', show); input.addEventListener('input', show);
      input.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') show(); });
    </script>`);
  try {
    const { it, res } = await fillAi('Are you legally authorized to work in the US?', 'Yes');
    assert.equal(it.kind, 'combo');
    assert.equal(res.ok, true);
    assert.equal(await page.textContent('.select__single-value'), 'Yes');
  } finally { await page.close(); }
});

test('a search box tries broader searches and takes the closest result', async () => {
  const { page, fillAi } = await open(`
    <label for="loc">Current location</label>
    <input id="loc" role="combobox" aria-autocomplete="list" aria-controls="res" aria-expanded="false">
    <ul id="res" role="listbox"></ul>
    <script>
      const PLACES = ['Irvine, California, United States', 'Irving, Texas, United States', 'Austin, Texas, United States'];
      const loc = document.getElementById('loc'), res = document.getElementById('res');
      loc.addEventListener('input', () => setTimeout(() => {
        const q = loc.value.toLowerCase();
        res.innerHTML = '';
        if (!q) return;
        for (const p of PLACES.filter((p) => p.toLowerCase().includes(q))) {
          const li = document.createElement('li'); li.setAttribute('role', 'option'); li.textContent = p;
          li.addEventListener('click', () => { loc.value = p; res.innerHTML = ''; });
          res.appendChild(li);
        }
      }, 200));
    </script>`);
  try {
    const { res } = await fillAi('Current location', 'Irvine, CA', { searchBox: true });
    assert.equal(res.ok, true);
    assert.equal(await page.inputValue('#loc'), 'Irvine, California, United States');
  } finally { await page.close(); }
});
