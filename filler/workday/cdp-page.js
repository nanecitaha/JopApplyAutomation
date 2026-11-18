// The small piece of Playwright's page that the page-by-page filler (engine.js) uses, over the Chrome DevTools
// Protocol. In Smart Filler the protocol is chrome.debugger on the person's own tab; in tests it is a CDP session to a
// headless Chrome page. Clicks and keys go in as real input (Input.dispatch*), as they do under Playwright: Workday's
// dropdowns and date boxes ignore made-up events. See docs/phase-3-workday.md.
//
// transport: { send(method, params) -> Promise<result>, onEvent(fn(method, params)), onClose(fn) }
// files: name of a file the engine was given (what it passes to setInputFiles) -> { name, type, base64 }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class TimeoutError extends Error {
  constructor(message) { super(message); this.name = 'TimeoutError'; }
}

// Keys the engine presses, with what Chrome needs to treat them as the real key.
const KEYS = {
  Enter: { code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { code: 'Tab', keyCode: 9 },
  Escape: { code: 'Escape', keyCode: 27 },
  Delete: { code: 'Delete', keyCode: 46 },
  Backspace: { code: 'Backspace', keyCode: 8 },
  ArrowDown: { code: 'ArrowDown', keyCode: 40 },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 },
  Space: { code: 'Space', keyCode: 32, text: ' ', key: ' ' },
  Home: { code: 'Home', keyCode: 36 },
  End: { code: 'End', keyCode: 35 },
};

function charKey(ch) {
  if (/^[0-9]$/.test(ch)) return { key: ch, code: `Digit${ch}`, keyCode: ch.charCodeAt(0), text: ch };
  if (/^[a-z]$/i.test(ch)) return { key: ch, code: `Key${ch.toUpperCase()}`, keyCode: ch.toUpperCase().charCodeAt(0), text: ch };
  return { key: ch, code: '', keyCode: 0, text: ch };
}

// A page's JavaScript context goes away while it navigates; the call is tried again on the new one.
const GONE = /context was destroyed|cannot find context|inspected target navigated|execution context|frame was detached/i;

export function createCdpPage(transport, { files = {} } = {}) {
  let timeout = 5000;
  let navTimeout = 30000;
  let closed = false;
  let url = '';
  const waiters = new Set(); // { event, resolve }

  transport.onEvent((method, params = {}) => {
    if (method === 'Page.frameNavigated' && params.frame && !params.frame.parentId) url = params.frame.url + (params.frame.urlFragment || '');
    else if (method === 'Page.navigatedWithinDocument') url = params.url || url;
    for (const w of [...waiters]) if (w.event === method) { waiters.delete(w); w.resolve(params); }
  });
  transport.onClose(() => { closed = true; for (const w of [...waiters]) { waiters.delete(w); w.resolve(null); } });

  const send = async (method, params = {}) => {
    if (closed) throw new Error('Target page, context or browser has been closed');
    return transport.send(method, params);
  };
  // Waits for the first of these events (one waiter each, all removed once any fires or the time is up).
  const waitFor = (events, ms) => new Promise((resolve, reject) => {
    const mine = [];
    const end = (fn) => { clearTimeout(t); for (const w of mine) waiters.delete(w); fn(); };
    for (const event of [].concat(events)) { const w = { event, resolve: (p) => end(() => resolve(p)) }; mine.push(w); waiters.add(w); }
    const t = setTimeout(() => end(() => reject(new TimeoutError(`Timed out after ${ms}ms waiting for ${[].concat(events).join(' or ')}`))), ms);
  });

  // Runs an expression in the page and gives back its value. Retries while the page is between documents.
  async function run(expression, ms = navTimeout) {
    const end = Date.now() + ms;
    for (;;) {
      let r;
      try {
        r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
      } catch (e) {
        if (!closed && GONE.test(e.message) && Date.now() < end) { await sleep(250); continue; }
        throw e;
      }
      if (r.exceptionDetails) {
        const msg = r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Evaluation failed';
        if (GONE.test(msg) && Date.now() < end) { await sleep(250); continue; }
        throw new Error(msg.split('\n')[0]);
      }
      return r.result?.value;
    }
  }
  const call = (fn, arg) => `(${fn.toString()})(${arg === undefined ? '' : JSON.stringify(arg)})`;

  async function evaluate(fn, arg) {
    return run(typeof fn === 'string' ? fn : call(fn, arg));
  }

  async function navigated(start, ms) {
    await waitFor(['Page.domContentEventFired', 'Page.loadEventFired'], ms);
    url = (await run('location.href', 5000).catch(() => url)) || url;
    return start;
  }

  const keyboard = {
    async down(name) {
      const k = KEYS[name] || charKey(name);
      await send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', key: k.key || name, code: k.code, windowsVirtualKeyCode: k.keyCode,
        nativeVirtualKeyCode: k.keyCode, ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}) });
    },
    async up(name) {
      const k = KEYS[name] || charKey(name);
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k.key || name, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode });
    },
    async press(name) {
      await keyboard.down(name);
      await keyboard.up(name);
    },
    async type(text, { delay = 0 } = {}) {
      for (const ch of String(text)) {
        await keyboard.press(ch);
        if (delay) await sleep(delay);
      }
    },
    async insertText(text) { await send('Input.insertText', { text: String(text) }); },
  };

  const mouse = {
    async click(x, y) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    },
  };

  function locator(selector) {
    const sel = JSON.stringify(selector);
    // Calls fn(element, arg) in the page once the element is there, waiting up to ms for it.
    async function withEl(fn, arg, ms = timeout) {
      const end = Date.now() + ms;
      const expr = `(async () => { const el = document.querySelector(${sel}); if (!el) return { missing: true };
        return { value: await (${fn.toString()})(el, ${arg === undefined ? 'undefined' : JSON.stringify(arg)}) }; })()`;
      for (;;) {
        const r = await run(expr, Math.max(500, end - Date.now()));
        if (r && !r.missing) return r.value;
        if (Date.now() >= end) throw new TimeoutError(`Timed out after ${ms}ms waiting for ${selector}`);
        await sleep(100);
      }
    }
    // Where to click: the element's middle, once it is in view (and, unless forced, visible and not covered).
    async function point(force, ms) {
      const end = Date.now() + ms;
      for (;;) {
        const p = await withEl((el, force) => {
          el.scrollIntoView({ block: 'center', inline: 'center' });
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          const x = r.left + r.width / 2;
          const y = r.top + r.height / 2;
          if (force) return { x, y, ok: r.width > 0 && r.height > 0 };
          if (!(r.width > 0 && r.height > 0) || s.visibility === 'hidden' || s.display === 'none' || el.disabled) return { ok: false };
          const hit = document.elementFromPoint(x, y);
          const label = hit && hit.closest && hit.closest('label');
          const mine = hit && (el === hit || el.contains(hit) || (label && (label.control === el || label.contains(el))));
          return { x, y, ok: !!mine };
        }, force, Math.max(200, end - Date.now()));
        if (p.ok) return p;
        if (Date.now() >= end) throw new TimeoutError(`Timed out after ${ms}ms: ${selector} is not visible or is covered`);
        await sleep(150);
      }
    }
    const loc = {
      first: () => loc,
      async click({ force = false, timeout: ms = timeout } = {}) {
        const p = await point(force, ms);
        await mouse.click(p.x, p.y);
      },
      async fill(value, { timeout: ms = timeout } = {}) {
        const editable = await withEl((el) => {
          const ok = el.isContentEditable || (el.tagName === 'TEXTAREA') || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'file', 'button', 'submit', 'image', 'reset'].includes((el.type || '').toLowerCase()));
          if (!ok) return false;
          el.scrollIntoView({ block: 'center' });
          el.focus();
          if (el.isContentEditable) { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
          else if (typeof el.select === 'function') el.select();
          return true;
        }, undefined, ms);
        if (!editable) throw new Error(`Error: ${selector} is not an <input>, <textarea> or [contenteditable] element`);
        const text = String(value);
        if (text) await keyboard.insertText(text);
        else await keyboard.press('Backspace');
      },
      async press(key, { timeout: ms = timeout } = {}) {
        await withEl((el) => { el.focus(); return true; }, undefined, ms);
        await keyboard.press(key);
      },
      async type(text, { delay = 0, timeout: ms = timeout } = {}) {
        await withEl((el) => { el.focus(); return true; }, undefined, ms);
        await keyboard.type(text, { delay });
      },
      async blur() { await withEl((el) => { el.blur(); return true; }); },
      async evaluate(fn, arg, { timeout: ms = timeout } = {}) { return withEl(fn, arg === null ? undefined : arg, ms); },
      async innerText() { return withEl((el) => el.innerText); },
      async textContent() { return withEl((el) => el.textContent); },
      async isChecked({ timeout: ms = timeout } = {}) {
        return withEl((el) => (el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.getAttribute('aria-checked') === 'true'), undefined, ms);
      },
      async setChecked(on, { force = false, timeout: ms = timeout } = {}) {
        if ((await loc.isChecked({ timeout: ms })) === on) return;
        await loc.click({ force, timeout: ms });
      },
      // Playwright's isVisible doesn't wait: an element that isn't there is simply not visible.
      async isVisible() {
        return (await run(`(() => { const el = document.querySelector(${sel}); if (!el) return false; const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
          return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; })()`, 2000).catch(() => false)) === true;
      },
      async isEnabled({ timeout: ms = timeout } = {}) {
        return withEl((el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true', undefined, ms);
      },
      check: (opts = {}) => loc.setChecked(true, opts),
      uncheck: (opts = {}) => loc.setChecked(false, opts),
      async selectOption({ label, value } = {}) {
        const ok = await withEl((el, want) => {
          if (el.tagName !== 'SELECT') return false;
          const o = [...el.options].find((x) => (want.label != null ? x.label.trim() === want.label.trim() || x.textContent.trim() === want.label.trim() : x.value === want.value));
          if (!o) return false;
          el.value = o.value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }, { label: label ?? null, value: value ?? null });
        if (!ok) throw new Error(`No option ${label ?? value} in ${selector}`);
        return [label ?? value];
      },
      // The engine passes the name it was given for the file; its bytes come from files.
      async setInputFiles(name) {
        const f = files[name] || files[String(name).split('/').pop()];
        if (!f) throw new Error(`No file ${name} to upload.`);
        const ok = await withEl((el, f) => {
          if (el.tagName !== 'INPUT' || el.type !== 'file') return false;
          const bin = atob(f.base64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const dt = new DataTransfer();
          dt.items.add(new File([bytes], f.name, { type: f.type || 'application/pdf' }));
          el.files = dt.files;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }, f);
        if (!ok) throw new Error(`${selector} is not a file box.`);
      },
    };
    return loc;
  }

  const page = {
    TimeoutError,
    keyboard,
    mouse,
    locator,
    evaluate,
    url: () => url,
    isClosed: () => closed,
    setDefaultTimeout: (ms) => { timeout = ms; },
    setDefaultNavigationTimeout: (ms) => { navTimeout = ms; },
    async goto(to, { timeout: ms = navTimeout } = {}) {
      const done = navigated(null, ms);
      const r = await send('Page.navigate', { url: to });
      if (r && r.errorText) { done.catch(() => {}); throw new Error(`Navigation to ${to} failed: ${r.errorText}`); }
      if (r && !r.loaderId) { done.catch(() => {}); url = to; return null; } // a jump within the page: no new document
      await done;
      return null;
    },
    async reload({ timeout: ms = navTimeout } = {}) {
      const done = navigated(null, ms);
      await send('Page.reload', {});
      await done;
      return null;
    },
    content: () => run('document.documentElement.outerHTML', 10000),
    screenshot: async () => null,
    // A JPEG of the tab as base64, through the debugger (it works in a background tab too), or null.
    captureJpeg: (ms = 8000) => Promise.race([
      send('Page.captureScreenshot', { format: 'jpeg', quality: 60 }).then((r) => (r && r.data) || null, () => null),
      new Promise((resolve) => setTimeout(() => resolve(null), ms)),
    ]),
    // A JPEG of one area of the page (document coordinates, CSS pixels) as base64, or null: the field agent's picture.
    captureClip: (clip, ms = 6000) => Promise.race([
      send('Page.captureScreenshot', { format: 'jpeg', quality: 70, clip: { ...clip, scale: Math.min(1, 900 / Math.max(1, clip.width)) } }).then((r) => (r && r.data) || null, () => null),
      new Promise((resolve) => setTimeout(() => resolve(null), ms)),
    ]),
    close: async () => {},
  };

  page.start = async () => {
    await send('Page.enable');
    await send('Runtime.enable');
    url = (await run('location.href', 10000).catch(() => '')) || '';
    return page;
  };
  return page;
}

// The transport over chrome.debugger for one tab, in Smart Filler. Detaching (the fill ended, the tab closed, or the
// person pressed Cancel on Chrome's bar) closes the page.
export async function attachTab(tabId) {
  const target = { tabId };
  await chrome.debugger.attach(target, '1.3');
  const events = [];
  const closers = [];
  let gone = false;
  const onEvent = (source, method, params) => { if (source.tabId === tabId) for (const fn of events) fn(method, params); };
  const onDetach = (source) => { if (source.tabId === tabId) close(); };
  const onRemoved = (id) => { if (id === tabId) close(); };
  const cleanup = () => {
    chrome.debugger.onEvent.removeListener(onEvent);
    chrome.debugger.onDetach.removeListener(onDetach);
    chrome.tabs.onRemoved.removeListener(onRemoved);
  };
  const close = () => { if (gone) return; gone = true; cleanup(); for (const fn of closers) fn(); };
  chrome.debugger.onEvent.addListener(onEvent);
  chrome.debugger.onDetach.addListener(onDetach);
  chrome.tabs.onRemoved.addListener(onRemoved);
  return {
    send: (method, params) => chrome.debugger.sendCommand(target, method, params),
    onEvent: (fn) => events.push(fn),
    onClose: (fn) => closers.push(fn),
    detach: async () => { if (gone) return; await chrome.debugger.detach(target).catch(() => {}); close(); },
  };
}
