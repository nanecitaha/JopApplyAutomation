// Generic job-application filler. Injected into every frame of the active tab when you press Run.
(() => {
  if (window.__JAF_LOADED) return;
  window.__JAF_LOADED = true;

  const M = globalThis.JAFMatch;
  const report = new Map(); // fid -> { entryId, kind, status, resolved }
  let seq = 0;
  let armed = false;

  const SENSITIVE = M.SENSITIVE;
  const PLACEHOLDER = /^(select|choose|please select|pick|--|start typing|search|type to search)\b/i;
  const COLORS = { filled: '#16a34a', fuzzy: '#eab308', site: '#3b82f6', 'site-fuzzy': '#eab308', needs: '#ef4444',
    unknown: '#ef4444', failed: '#f97316', manual: '#16a34a', ai: '#9333ea' };

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const txt = el => (el ? (el.innerText || el.textContent || '') : '').replace(/\s+/g, ' ').trim();
  // Collapse whitespace and drop required-field marks (*, ✱) at either end.
  const clean = s => String(s || '').replace(/\s+/g, ' ').replace(/\s*[*✱★]\s*$/, '').replace(/^[*✱★]\s*/, '').trim().slice(0, 300);

  function visible(el) {
    if (!el || !el.isConnected) return false;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden') return false;
    return el.getClientRects().length > 0;
  }

  // There for the code but not for a person (docs/no-stop-filler.md, rule 6): see-through, tiny or off the page. Such
  // a text box is never filled; one that mentions bots or AI is noted on the page (aiCheck), and the application goes on.
  function concealed(el) {
    if (!el || !el.isConnected) return true;
    for (let n = el, i = 0; n && n.nodeType === 1 && i < 6; n = n.parentElement, i++) if (getComputedStyle(n).opacity === '0') return true;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return true;
    const w = Math.max(document.documentElement.scrollWidth, innerWidth), ht = Math.max(document.documentElement.scrollHeight, innerHeight);
    return r.right + scrollX <= 0 || r.bottom + scrollY <= 0 || r.left + scrollX >= w || r.top + scrollY >= ht;
  }

  function labelEl(el) {
    if (el.id) {
      const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (l) return l;
    }
    return el.closest('label');
  }

  function ariaText(el) {
    const ids = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
    const t = ids.map(id => txt(document.getElementById(id))).filter(Boolean).join(' ');
    const a = t || el.getAttribute('aria-label') || '';
    // Widgets often label themselves with their placeholder ("Select", "Search", "textbox"): that's not the question.
    return a.length < 30 && (PLACEHOLDER.test(a) || /^(textbox|combobox|input|dropdown)$/i.test(a)) ? '' : a;
  }

  const FIELD_SEL = 'input:not([type="hidden"]), select, textarea, [role="combobox"]';

  // A <label for=X> where X is a different, real form field: it's that field's label, not ours.
  function labelOfOther(c, own) {
    if (c.tagName !== 'LABEL' || !c.htmlFor) return false;
    const t = document.getElementById(c.htmlFor);
    return !!t && !own.has(t) && t.type !== 'hidden' && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName);
  }

  const INLINE = new Set(['SPAN', 'I', 'B', 'STRONG', 'EM', 'SMALL', 'SUP', 'ABBR', 'A', 'BR', 'U']);

  // Closest preceding label-like text inside the nearest ancestors. Stops at an ancestor that also holds
  // other fields, so City/State/Zip under one "Address" label don't all become "Address".
  function nearbyText(el, exclude, ownEls) {
    const own = new Set(ownEls || [el]);
    let anc = el.parentElement;
    for (let depth = 0; anc && depth < 8; depth++, anc = anc.parentElement) {
      if ([...anc.querySelectorAll(FIELD_SEL)].some(f => !own.has(f) && !f.contains(el) && !el.contains(f) && visible(f))) break;
      const cands = anc.querySelectorAll('label, legend, [class*="label" i], [class*="question" i], [class*="title" i], h2, h3, h4, h5, p, span, div');
      let pick = null;
      for (const c of cands) {
        if (c.contains(el) || (exclude && exclude.has(c)) || labelOfOther(c, own)) continue;
        if (!(c.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        if (c.querySelector('input, select, textarea, [role="combobox"]')) continue;
        // Skip container divs, but not a label div that only wraps inline bits (Lever: "Name<span>✱</span>").
        if (c.tagName === 'DIV' && [...c.children].some(ch => !INLINE.has(ch.tagName))) continue;
        const t = txt(c);
        if (t && t.length > 1 && t.length < 400) pick = t;
      }
      if (pick) return pick;
    }
    return '';
  }

  const humanize = s => String(s || '').replace(/\[\]$/, '').replace(/[_\-\[\]]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim();

  function questionFor(el) {
    const l = labelEl(el);
    let q = ariaText(el) || (l ? txt(l) : '') || nearbyText(el) || el.placeholder || '';
    if (!q || /^\d+$/.test(q)) q = humanize(el.name || el.id);
    return clean(q);
  }

  function groupQuestion(els) {
    const exclude = new Set(els.map(labelEl).filter(Boolean));
    const fs = els[0].closest('fieldset');
    if (fs) {
      const lg = fs.querySelector('legend');
      if (lg && txt(lg)) return clean(txt(lg));
      // No legend: the fieldset's first heading-like element before the options (Ashby uses a <label>).
      const head = [...fs.querySelectorAll('label, h1, h2, h3, h4, h5, h6, p, [class*="title" i], [class*="question" i]')]
        .find(c => !exclude.has(c) && !c.querySelector('input, select, textarea') && txt(c) &&
          (c.compareDocumentPosition(els[0]) & Node.DOCUMENT_POSITION_FOLLOWING));
      if (head) return clean(txt(head));
    }
    const grp = els[0].closest('[role="radiogroup"], [role="group"]');
    if (grp) {
      const a = ariaText(grp);
      if (a) return clean(a);
    }
    return clean(nearbyText(els[0], exclude, els) || humanize(els[0].name));
  }

  const optionText = el => clean((labelEl(el) && txt(labelEl(el))) || el.getAttribute('aria-label') || el.value || (el.tagName !== 'INPUT' ? txt(el) : ''));
  // Chosen or ticked: a real input's own state, or an ARIA widget's (a div drawn as a radio, box, switch or list option).
  const isOn = e => !!e && (e.checked === true || ['aria-checked', 'aria-selected', 'aria-pressed'].some(a => e.getAttribute(a) === 'true'));

  // Checkboxes of one question that each have their own name: all boxes of a fieldset/group with no other
  // fields in it (Ashby names each box after its option), or numbered names side by side (JazzHR: q123-1, q123-2...).
  function checkboxGroup(el) {
    const box = el.closest('fieldset, [role="group"]');
    if (box) {
      const boxes = [...box.querySelectorAll('input[type="checkbox"]')];
      if (boxes.length > 1 && ![...box.querySelectorAll(FIELD_SEL)].some(f => f.type !== 'checkbox' && visible(f))) return boxes;
    }
    const stem = n => (n || '').replace(/[-_.\[]*\d+\]?$/, '');
    const base = stem(el.name);
    if (!base || base === el.name) return null;
    let anc = el.parentElement;
    for (let d = 0; anc && d < 4; d++, anc = anc.parentElement) {
      if ([...anc.querySelectorAll(FIELD_SEL)].some(f => f.type !== 'checkbox' && visible(f))) return null;
      const boxes = [...anc.querySelectorAll('input[type="checkbox"]')].filter(b => stem(b.name) === base);
      if (boxes.length > 1) return boxes;
    }
    return null;
  }

  function commonAncestor(els) {
    let a = els[0].parentElement;
    while (a && !els.every(e => a.contains(e))) a = a.parentElement;
    return a || els[0];
  }

  function comboContainer(el) {
    let p = el, best = el;
    for (let i = 0; i < 5 && p.parentElement; i++) {
      p = p.parentElement;
      if (p.querySelectorAll('input:not([type="hidden"]), select, textarea').length > 1) break;
      best = p;
    }
    return best;
  }

  function isCombo(el) {
    if (el.tagName === 'SELECT') return false;
    return el.getAttribute('role') === 'combobox' ||
      (el.tagName === 'INPUT' && (el.getAttribute('aria-autocomplete') === 'list' || el.getAttribute('aria-haspopup') === 'listbox')) ||
      // A button that opens a list (Radix, Headless UI, MUI Select): a dropdown too.
      (el.tagName !== 'INPUT' && el.getAttribute('aria-haspopup') === 'listbox');
  }

  // ---------- collect fields ----------
  function collect() {
    const out = [];
    const seen = new Set();
    const nodes = document.querySelectorAll('input, textarea, select, [role="combobox"], [aria-haspopup="listbox"]');
    for (const el of nodes) {
      if (seen.has(el) || el.disabled || el.closest('[data-jaf-ignore]')) continue;
      const tag = el.tagName;
      const type = (el.getAttribute('type') || (tag === 'INPUT' ? 'text' : '')).toLowerCase();
      if (tag === 'INPUT' && ['hidden', 'submit', 'button', 'reset', 'image', 'password', 'file'].includes(type)) continue;

      if (tag === 'INPUT' && (type === 'radio' || type === 'checkbox')) {
        let els;
        if (el.name) els = [...document.querySelectorAll(`input[type="${type}"][name="${CSS.escape(el.name)}"]`)];
        else {
          const c = el.closest('fieldset, [role="radiogroup"], [role="group"]');
          els = c ? [...c.querySelectorAll(`input[type="${type}"]`)] : [el];
        }
        if (type === 'checkbox' && els.length === 1) els = checkboxGroup(el) || els;
        els = els.filter(e => !e.disabled);
        els.forEach(e => seen.add(e));
        if (!els.some(e => visible(e) || visible(labelEl(e)))) continue;
        const kind = type === 'radio' ? 'radio' : (els.length > 1 ? 'checkbox' : 'check1');
        const fid = els[0].dataset.jafId || (els[0].dataset.jafId = 'f' + (++seq));
        out.push({ fid, kind, el: els[0], els, options: els.map(optionText),
          question: kind === 'check1' ? clean(optionText(el) || questionFor(el)) : groupQuestion(els) });
        continue;
      }

      seen.add(el);
      // Hidden mirrors of custom widgets (e.g. react-select's required input) aren't questions.
      if (el.getAttribute('aria-hidden') === 'true') continue;
      let kind;
      if (tag === 'SELECT') {
        if (!visible(el) && !visible(el.parentElement)) continue;
        kind = 'select';
      } else if (isCombo(el)) {
        if (!visible(el) && !visible(comboContainer(el))) continue;
        kind = 'combo';
      } else if (tag === 'TEXTAREA') {
        if (!visible(el) || el.readOnly || concealed(el)) continue;
        kind = 'textarea';
      } else if (tag === 'INPUT' && ['text', 'email', 'tel', 'url', 'number', 'search', 'date', ''].includes(type)) {
        if (!visible(el) || el.readOnly || concealed(el)) continue;
        kind = type === 'date' ? 'date' : 'text';
      } else continue;

      const fid = el.dataset.jafId || (el.dataset.jafId = 'f' + (++seq));
      const f = { fid, kind, el, els: [el], question: questionFor(el), autocomplete: (el.getAttribute('autocomplete') || '').toLowerCase() };
      if (kind === 'select') {
        f.optEls = [...el.options].filter(o => o.value !== '' && !PLACEHOLDER.test(o.text.trim()) && txt(o));
        f.options = f.optEls.map(o => clean(o.text));
      }
      out.push(f);
    }

    // Toggle-button choices (Ashby's Yes/No): sibling buttons with aria-pressed.
    const BTN = 'button[aria-pressed], [role="button"][aria-pressed]';
    for (const b of document.querySelectorAll(BTN)) {
      if (seen.has(b) || b.closest('[data-jaf-ignore]')) continue;
      const btns = [...b.parentElement.children].filter(x => x.matches(BTN));
      btns.forEach(x => seen.add(x));
      if (btns.length < 2 || btns.length > 6 || btns.some(x => txt(x).length > 40) || !btns.some(visible)) continue;
      const question = clean(nearbyText(btns[0], null, btns));
      if (!question) continue;
      const fid = btns[0].dataset.jafId || (btns[0].dataset.jafId = 'f' + (++seq));
      out.push({ fid, kind: 'buttons', el: btns[0], els: btns, options: btns.map(x => clean(txt(x))), question });
    }

    // Widgets drawn from divs (docs/no-stop-filler.md, step 4): radio groups, check boxes and switches, and lists that
    // stay open. Each is a set of clickable options whose state is in aria-checked, aria-selected or aria-pressed. One
    // answer: kind 'buttons'; several: 'checkbox'; a lone box: 'check1'.
    const GROUPS = [['[role="radiogroup"]', '[role="radio"]', false], ['[role="listbox"]', '[role="option"]', null],
      ['[role="group"]', '[role="checkbox"], [role="switch"]', true]];
    for (const [gsel, osel, multi] of GROUPS) {
      for (const g of document.querySelectorAll(gsel)) {
        if (g.closest('[data-jaf-ignore]') || g.closest('[role="combobox"]')) continue;
        // A list a dropdown opens belongs to that dropdown.
        if (gsel === '[role="listbox"]' && ((g.id && document.querySelector(`[aria-controls="${CSS.escape(g.id)}"], [aria-owns="${CSS.escape(g.id)}"]`)) || document.querySelector('[aria-expanded="true"]'))) continue;
        const els = [...g.querySelectorAll(osel)].filter(e => e.tagName !== 'INPUT' && !seen.has(e) && e.getAttribute('aria-disabled') !== 'true');
        if (!els.length || !els.some(visible)) continue;
        els.forEach(e => seen.add(e));
        const many = multi === null ? g.getAttribute('aria-multiselectable') === 'true' : multi;
        const fid = els[0].dataset.jafId || (els[0].dataset.jafId = 'f' + (++seq));
        const options = els.map(optionText);
        if (many && els.length === 1) { out.push({ fid, kind: 'check1', el: els[0], els, options, question: clean(options[0] || ariaText(g)) }); continue; }
        const question = clean(ariaText(g) || nearbyText(els[0], null, els));
        if (question) out.push({ fid, kind: many ? 'checkbox' : 'buttons', el: els[0], els, options, question });
      }
    }
    for (const b of document.querySelectorAll('[role="checkbox"], [role="switch"]')) {
      if (seen.has(b) || b.tagName === 'INPUT' || b.closest('[data-jaf-ignore]') || !visible(b)) continue;
      seen.add(b);
      const question = clean(ariaText(b) || optionText(b) || nearbyText(b));
      if (!question) continue;
      const fid = b.dataset.jafId || (b.dataset.jafId = 'f' + (++seq));
      out.push({ fid, kind: 'check1', el: b, els: [b], options: [question], question });
    }
    return out.sort((a, b) => a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  }

  // A question the site won't accept blank: marked in the HTML, or with * or "required" beside its label.
  function isRequired(f) {
    const els = f.els || [f.el];
    if (els.some(e => e.required || e.getAttribute('aria-required') === 'true')) return true;
    const group = f.el.closest('fieldset, [role="radiogroup"], [role="group"]');
    if (group && group.getAttribute('aria-required') === 'true') return true;
    const label = labelEl(f.el);
    const head = group && group.querySelector('legend, label, [class*="title" i], [class*="question" i]');
    if ([label, head].some(l => l && (/required/i.test(l.className || '') || l.querySelector('[class*="required" i]')))) return true;
    const texts = [label && txt(label), head && txt(head), nearbyText(f.el, null, els)];
    return texts.some(t => t && (/[*✱★]\s*$/.test(t) || /\brequired\b/i.test(t)));
  }

  function getValue(f) {
    switch (f.kind) {
      case 'text': case 'textarea': case 'date': return f.el.value.trim();
      case 'select': {
        const o = f.el.selectedOptions[0];
        return o && o.value !== '' && !PLACEHOLDER.test(o.text.trim()) ? clean(o.text) : '';
      }
      case 'radio': { const c = f.els.find(isOn); return c ? optionText(c) : ''; }
      case 'checkbox': return f.els.filter(isOn).map(optionText).join('; ');
      case 'check1': return isOn(f.el) ? 'Yes' : '';
      case 'buttons': { const p = f.els.find(isOn); return p ? clean(txt(p) || optionText(p)) : ''; }
      case 'combo': {
        const c = comboContainer(f.el);
        const sv = c.querySelector('[class*="singleValue" i], [class*="single-value" i], [class*="multiValue" i], [class*="multi-value" i], [class*="selected-value" i]');
        if (sv && txt(sv)) return dialCodeCountry(sv) || clean(txt(sv));
        const v = f.el.tagName === 'INPUT' ? f.el.value.trim() : txt(f.el);
        return v && !PLACEHOLDER.test(v) ? clean(v) : '';
      }
    }
    return '';
  }

  // A phone country picker shows only a flag and "+1" once chosen. Read the country from the flag ("iti__us"), so "+1" is
  // never logged or saved to the bank as the answer to "Country".
  function dialCodeCountry(sv) {
    if (!/^\+\d{1,4}$/.test(clean(txt(sv)))) return '';
    const flag = sv.querySelector('[class*="iti__flag"]');
    const code = flag && /(?:^|\s)iti__([a-z]{2})(?:\s|$)/.exec(flag.className);
    if (!code) return '';
    try {
      return new Intl.DisplayNames(['en'], { type: 'region' }).of(code[1].toUpperCase()) || '';
    } catch (e) {
      return '';
    }
  }

  // ---------- filling ----------
  function setNative(el, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype :
      el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function click(el) {
    for (const t of ['pointerover', 'mouseover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup'])
      el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window }));
    el.click();
  }

  // The page ignored a scripted click or key (some widgets act only on real input): the extension's debugger connection
  // sends a real one (docs/no-stop-filler.md, step 4). A click needs the page's own coordinates, so it's only sent from
  // the top frame; in a frame, the element gets the focus and real keys are sent instead.
  async function trusted(el, keys) {
    if (!el || !el.isConnected) return false; // redrawn: real keys would go to whatever has the focus
    try {
      el.scrollIntoView({ block: 'center' });
      await sleep(100);
      const r = el.getBoundingClientRect();
      const msg = window === window.top && r.width > 0 && r.height > 0 && !keys.length
        ? { type: 'trustedInput', x: r.left + r.width / 2, y: r.top + r.height / 2 }
        : (el.focus(), fireFocus(el, 'focusin'), { type: 'trustedInput', keys: keys.length ? keys : [' '] });
      const res = await chrome.runtime.sendMessage(msg);
      await sleep(250);
      return !!(res && res.ok);
    } catch (e) { return false; }
  }
  async function trustedChoose(el) {
    await trusted(el, []);
    if (!isOn(el)) await trusted(el, [' ']);
    return isOn(el);
  }

  function clickChoice(input) {
    if (isOn(input)) return;
    if (input.tagName !== 'INPUT') { click(input); return; } // an ARIA radio, box or switch
    input.click();
    if (!input.checked) { const l = labelEl(input); if (l) l.click(); }
  }

  function visibleOptions(el) {
    let root = null;
    const id = el.getAttribute('aria-controls') || el.getAttribute('aria-owns');
    if (id) root = document.getElementById(id);
    const sel = '[role="option"], [class*="__option" i]:not([class*="__options" i])';
    const opts = [...(root || document).querySelectorAll(sel)].filter(o => visible(o) && txt(o) && !/^no (options|results)/i.test(txt(o)));
    return opts;
  }

  // The side panel keeps the keyboard focus, so the page gets no real focus events. Widgets like react-select open and
  // close on those events, so they're sent by hand.
  const fireFocus = (el, type) => el.dispatchEvent(new FocusEvent(type, { bubbles: type.startsWith('focus'), cancelable: false }));

  // The list once it has stopped changing: the same options three looks in a row (about 300 ms), or what's there after
  // `ms`. A fixed wait is either too short for a slow list or wasted on a fast one (docs/no-stop-filler.md, step 4).
  async function settledOptions(el, ms = 1500) {
    let last = null, calm = 0, opts = [];
    for (let t = 0; t <= ms; t += 100) {
      opts = visibleOptions(el);
      const sig = opts.map(txt).join('\u0001');
      calm = opts.length && sig === last ? calm + 1 : 0;
      if (calm >= 2) return opts;
      last = sig;
      await sleep(100);
    }
    return opts;
  }

  // Opens a dropdown without toggling it shut if it's already open. Returns its options. With `real`, a widget that
  // ignores scripted input gets real input (a click from the top frame, else ArrowDown); without it (a search box,
  // which shows nothing until something is typed) an empty list is just empty.
  async function openCombo(el, real = false) {
    let opts = visibleOptions(el);
    if (opts.length) return opts;
    el.scrollIntoView({ block: 'center' });
    el.focus();
    fireFocus(el, 'focusin');
    click(el);
    opts = await settledOptions(el, 1200);
    if (opts.length) return opts;
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true }));
    opts = await settledOptions(el, 1200);
    if (opts.length || !real) return opts;
    await trusted(el, []);
    opts = await settledOptions(el, 1200);
    if (opts.length) return opts;
    await trusted(el, ['ArrowDown']);
    return settledOptions(el, 1200);
  }

  // The box a long list scrolls in, if it scrolls.
  function scrollBox(opt) {
    for (let p = opt && opt.parentElement, i = 0; p && i < 6; p = p.parentElement, i++) {
      const st = getComputedStyle(p);
      if (p.scrollHeight > p.clientHeight + 4 && /(auto|scroll)/.test(st.overflowY)) return p;
    }
    return null;
  }

  // Every option of an open list, scrolling it to the end: long lists draw only what's in view. `until(texts, opts)`
  // can stop it early (an option found). Leaves the list scrolled where it stopped.
  async function scrollOptions(el, until = null) {
    let opts = visibleOptions(el);
    const texts = [...new Set(opts.map(o => clean(txt(o))).filter(Boolean))];
    if (until && until(opts)) return texts;
    const box = scrollBox(opts[0]);
    for (let i = 0; box && i < 40; i++) {
      const before = texts.length;
      box.scrollTop += Math.max(box.clientHeight - 20, 40);
      box.dispatchEvent(new Event('scroll', { bubbles: true }));
      await sleep(150);
      opts = visibleOptions(el);
      for (const t of opts.map(o => clean(txt(o)))) if (t && !texts.includes(t)) texts.push(t);
      if (until && until(opts)) break;
      if (texts.length === before && box.scrollTop + box.clientHeight >= box.scrollHeight - 2) break;
    }
    return texts;
  }

  // The option the keyboard is on: the widget's aria-activedescendant, or the one it marks as focused.
  function activeOption(el) {
    const id = el.getAttribute('aria-activedescendant');
    const byId = id && document.getElementById(id);
    if (byId) return byId;
    return visibleOptions(el).find(o => /focused|highlighted|active/i.test(String(o.className)) || o === document.activeElement) || null;
  }

  // Chooses `label` with the keyboard: ArrowDown until it's the active option, then Enter. Scripted keys first, then
  // real ones.
  async function keyboardChoose(f, label) {
    const want = M.normalize(label);
    for (const real of [false, true]) {
      await openCombo(f.el, real);
      for (let i = 0; i < 120; i++) {
        const a = activeOption(f.el);
        if (a && M.normalize(txt(a)) === want) break;
        if (real) await trusted(f.el, ['ArrowDown']);
        else f.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, bubbles: true }));
        await sleep(60);
      }
      const a = activeOption(f.el);
      if (!a || M.normalize(txt(a)) !== want) continue;
      if (real) await trusted(f.el, ['Enter']);
      else f.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      await sleep(250);
      if (chosen(f, label)) return true;
    }
    return false;
  }

  // The field now shows this option.
  const chosen = (f, label) => {
    const v = M.normalize(getValue(f)), w = M.normalize(label);
    return !!v && (v === w || v.includes(w) || w.includes(v));
  };

  // Picks an option of an open list, then checks the field shows it: a scripted click, a real click, then the keyboard.
  // A field that shows anything after the click took it: some widgets show a short form of the option ("CA").
  async function pickOption(f, opt) {
    const label = clean(txt(opt));
    click(opt);
    await sleep(200);
    await closeCombo2(f);
    if (chosen(f, label) || getValue(f)) return true;
    const again = (await openCombo(f.el, true)).find(o => clean(txt(o)) === label);
    if (again) { await trusted(again, []); await sleep(200); await closeCombo2(f); if (chosen(f, label) || getValue(f)) return true; }
    return keyboardChoose(f, label);
  }

  // After choosing: the value must stay, so only the focus goes.
  async function closeCombo2(f) {
    f.el.blur();
    fireFocus(f.el, 'focusout');
    fireFocus(f.el, 'blur');
    await sleep(50);
  }

  // Clearing the typed text can reopen the menu, so it comes first.
  async function closeCombo(f) {
    const el = f.el;
    if (el.tagName === 'INPUT') setNative(el, '');
    await sleep(50);
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    el.blur();
    fireFocus(el, 'focusout');
    fireFocus(el, 'blur');
    await sleep(100);
  }

  // Every question still empty after filling, whatever the reason: no match, a failed fill, or a fill that didn't stick.
  function blanks() {
    return { items: collect().filter(f => f.question && !SENSITIVE.test(f.question) && !isAiCheck(f) && !getValue(f)).map(f => {
      const r = report.get(f.fid) || {};
      return { fid: f.fid, question: f.question, kind: f.kind, options: f.options || [], required: isRequired(f), entryId: r.entryId || null, filled: r.status || 'unknown', isNew: !report.has(f.fid), section: sectionOf(f.el) };
    }) };
  }

  // A dropdown's choices only exist while it's open, so the AI needs them read first.
  async function readOptions({ fid }) {
    const f = findField(fid);
    if (!f) return { options: [] };
    if (f.kind !== 'combo') return { options: f.options || [] };
    await openCombo(f.el);
    const options = (await scrollOptions(f.el)).slice(0, 300);
    await closeCombo(f);
    return { options };
  }

  // A search box whose full list we can't see: wait for the results, and only pick one that really contains the answer.
  // A loose match here is how "Marmara University" could become the first school with "University" in it.
  async function fillSearchBox(f, answer) {
    const el = f.el;
    await openCombo(el);
    const want = M.normalize(answer);
    const school = /\b(school|university|college|institution)\b/i.test(f.question);
    // The whole answer first, then broader searches: its first two words, its first word, its first letter.
    const words = answer.trim().split(/[\s,]+/).filter(Boolean);
    const terms = [...new Set([answer.slice(0, 40), words.slice(0, 2).join(' '), words[0] || '', answer.trim()[0] || ''].filter(Boolean))];
    let loose = null;
    for (const term of terms) {
      if (el.tagName === 'INPUT') setNative(el, term);
      const opts = await settledOptions(el, 2100);
      const hit = opts.find(o => M.normalize(txt(o)).includes(want));
      if (hit) return pickOption(f, hit);
      // Not word for word: the closest result is kept in case nothing better turns up ("Irvine, CA" is
      // "Irvine, California, United States"). Never for a school: a loose match there names a different school.
      if (!loose && !school) { const i = M.bestOption(opts.map(txt), answer, []); if (i >= 0) loose = clean(txt(opts[i])); }
    }
    if (loose) {
      if (el.tagName === 'INPUT') setNative(el, loose.slice(0, 40));
      const hit = (await settledOptions(el, 2100)).find(o => clean(txt(o)) === loose);
      if (hit) return pickOption(f, hit);
    }
    // A school the list doesn't have: "Other" is the honest choice.
    if (school) {
      if (el.tagName === 'INPUT') setNative(el, 'Other');
      const other = (await settledOptions(el, 1500)).find(o => M.normalize(txt(o)) === 'other');
      if (other) return pickOption(f, other);
    }
    await closeCombo(f);
    return false;
  }

  async function fillCombo(f, answer, hints) {
    const el = f.el;
    const typed = el.tagName === 'INPUT';
    await openCombo(el, !typed); // a typed box shows its options once something is typed
    if (typed) setNative(el, answer.slice(0, 40));
    // The option that says the answer word for word, anywhere in the list; else the closest of all the list's options.
    // A long list draws only what's in view, so "closest" among the rows on screen could be "City 193" for "City 150":
    // the whole list is read first, from the top, and then scrolled to the one chosen.
    const want = M.normalize(answer);
    const exact = list => list.findIndex(o => M.normalize(txt(o)) === want);
    const toTop = async list => { const box = scrollBox(list[0]); if (box && box.scrollTop) { box.scrollTop = 0; box.dispatchEvent(new Event('scroll', { bubbles: true })); await sleep(150); } };
    const find = async () => {
      let opts = visibleOptions(el);
      if (exact(opts) >= 0 || !opts.length) return { opts, idx: exact(opts) };
      await toTop(opts);
      const all = await scrollOptions(el, now => exact(now) >= 0);
      opts = visibleOptions(el);
      if (exact(opts) >= 0) return { opts, idx: exact(opts) };
      const best = M.bestOption(all, answer, hints);
      if (best < 0) return { opts, idx: -1 };
      await toTop(opts);
      await scrollOptions(el, now => now.some(o => clean(txt(o)) === all[best]));
      opts = visibleOptions(el);
      return { opts, idx: opts.findIndex(o => clean(txt(o)) === all[best]) };
    };
    await settledOptions(el, 3000);
    let { opts, idx } = await find();
    if (idx < 0 && typed) {
      // Typed text may filter out the right option ("Decline..." vs "I don't wish to answer"): reopen unfiltered.
      setNative(el, '');
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true }));
      await settledOptions(el, 1500);
      ({ opts, idx } = await find());
    }
    if (idx < 0) {
      await closeCombo(f);
      return false;
    }
    return pickOption(f, opts[idx]);
  }

  // A plain text box that suggests values as you type and keeps only a picked one. Lever's "Current location" empties
  // itself on blur unless a suggestion was chosen, and sends the chosen place with the form.
  const SUGGEST_LIST = '[class*="dropdown-results" i], [class*="suggestion-list" i], [class*="suggestions" i], [class*="autocomplete-results" i]';
  function suggestList(el) {
    if (el.tagName !== 'INPUT') return null;
    let anc = el.parentElement;
    for (let d = 0; anc && d < 3; d++, anc = anc.parentElement) {
      if (anc.querySelectorAll('input:not([type="hidden"]), select, textarea').length > 1) return null;
      const list = anc.querySelector(SUGGEST_LIST);
      if (list) return list;
    }
    return null;
  }

  async function fillSuggest(f, list, answer) {
    const el = f.el;
    el.focus();
    setNative(el, answer.slice(0, 100));
    // These boxes search on a key press, not on the input event.
    for (const t of ['keydown', 'keyup']) el.dispatchEvent(new KeyboardEvent(t, { key: answer.slice(-1) || 'a', bubbles: true }));
    let opts = [];
    for (let i = 0; i < 24 && !opts.length; i++) { await sleep(250); opts = [...list.children].filter(o => visible(o) && txt(o)); }
    const texts = opts.map(txt);
    let idx = M.bestOption(texts, answer, []);
    const want = M.normalize(answer);
    if (idx >= 0 && !M.normalize(texts[idx]).includes(want.split(' ')[0])) idx = -1; // a different place
    if (idx >= 0) { click(opts[idx]); await sleep(250); return M.normalize(el.value).includes(want.split(' ')[0]); }
    // No suggestion fits: an empty box you can see beats a typed one the site throws away.
    setNative(el, '');
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    return false;
  }

  async function fillField(f, answer, hints) {
    if (answer == null || answer === '') return false;
    answer = String(answer);
    switch (f.kind) {
      case 'text': case 'textarea':
        if (f.el.type === 'number' && isNaN(Number(answer))) return false;
        if (f.kind === 'text') { const list = suggestList(f.el); if (list) return fillSuggest(f, list, answer); }
        f.el.focus(); setNative(f.el, answer);
        f.el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); f.el.blur();
        return true;
      case 'date':
        if (!/^\d{4}-\d{2}-\d{2}$/.test(answer)) return false;
        setNative(f.el, answer); return true;
      case 'select': {
        const i = M.bestOption(f.options, answer, hints);
        if (i < 0) return false;
        setNative(f.el, f.optEls[i].value); return true;
      }
      case 'radio': {
        const i = M.bestOption(f.options, answer, hints);
        if (i < 0) return false;
        clickChoice(f.els[i]);
        return isOn(f.els[i]) || (await sleep(150), isOn(f.els[i])) || trustedChoose(f.els[i]);
      }
      case 'checkbox': {
        let any = false;
        for (const part of answer.split(/\s*;\s*/)) {
          const i = M.bestOption(f.options, part, hints);
          if (i < 0) continue;
          clickChoice(f.els[i]);
          if (!isOn(f.els[i])) { await sleep(150); if (!isOn(f.els[i])) await trustedChoose(f.els[i]); }
          any = isOn(f.els[i]) || any;
        }
        return any;
      }
      case 'check1': {
        const a = M.normalize(answer);
        // The AI answers a lone checkbox with its label, because that's the option it was shown.
        if (/^(yes|y|true|checked|agree|i agree)$/.test(a) || (f.options || []).some(o => M.normalize(o) === a)) {
          clickChoice(f.el);
          return isOn(f.el) || (await sleep(150), isOn(f.el)) || trustedChoose(f.el);
        }
        return /^(no|n|false|unchecked)$/.test(a); // leave unchecked
      }
      case 'combo': return fillCombo(f, answer, hints);
      case 'buttons': {
        const i = M.bestOption(f.options, answer, hints);
        if (i < 0) return false;
        click(f.els[i]);
        await sleep(150);
        return isOn(f.els[i]) || trustedChoose(f.els[i]);
      }
    }
    return false;
  }

  // ---------- the field agent (docs/no-stop-filler.md, step 5) ----------
  // For a field no known pattern could fill: the AI sees a picture of the field's area and a numbered list of what can
  // be clicked or typed there (and in any list that opened), and gives one action at a time. Each is done (scripted,
  // then real input), the field is looked at again, and "done" means the field shows a value, not that the AI said so.
  // At most 8 actions per field (40 per application, counted by background.js). What worked is saved as a recipe for
  // this site and field shape, replayed next time without the AI.
  const AGENT_PER_FIELD = 8;
  const LEAVES = /^(submit|next|apply|continue|back|previous|save|cancel|review|finish|send|sign in|log in|close)\b/i;
  const AGENT_SEL = 'a, button, input, select, textarea, label, li, [role], [tabindex], [onclick], [contenteditable="true"], [class*="option" i], [class*="select" i], [class*="dropdown" i], [class*="choice" i]';

  // The block a field lives in: up from its controls while that adds no other question's controls.
  function regionOf(f) {
    if (!f || !f.el) return null;
    const own = new Set((f.els || [f.el]));
    // Never the page itself: a field at the top of <body> is its own block.
    let r = f.els && f.els.length > 1 ? commonAncestor(f.els) : f.el;
    if (r === document.body || r === document.documentElement) r = f.el;
    for (let i = 0; i < 5 && r.parentElement && r.parentElement !== document.body; i++) {
      const p = r.parentElement;
      if ([...p.querySelectorAll(FIELD_SEL)].some(x => !own.has(x) && !r.contains(x) && visible(x) && !concealed(x))) break;
      r = p;
    }
    return r;
  }

  // Never offered to the AI: what sends the form or leaves the page.
  function leavesPage(e) {
    if (e.matches('button[type="submit"], input[type="submit"], input[type="image"], input[type="file"], input[type="password"]')) return true;
    const a = e.closest('a[href]');
    if (a && !/^(#|javascript:)/i.test(a.getAttribute('href') || '')) return true;
    return LEAVES.test(clean(e.getAttribute('aria-label') || txt(e) || e.value || ''));
  }

  const stateOf = e => [e.checked && 'checked', e.getAttribute('aria-checked') === 'true' && 'checked', e.getAttribute('aria-selected') === 'true' && 'selected',
    e.getAttribute('aria-expanded') === 'true' && 'open', ('value' in e && e.value && !/^(checkbox|radio)$/.test(e.type) && `value: ${String(e.value).slice(0, 40)}`)].filter(Boolean).join(', ');

  // The numbered elements: in the field's block, and anything that appeared elsewhere since the agent began (a list
  // drawn at the end of the page). Leaves out what sends the form or leaves the page, and what nobody can see.
  function agentTree(region, before) {
    const list = [];
    const add = (e, where) => {
      if (list.length >= 150 || list.some(x => x.el === e || x.el.contains(e) && txt(x.el) === txt(e)) || !visible(e) || (concealed(e) && !labelEl(e)) || leavesPage(e)) return;
      const text = clean(e.getAttribute('aria-label') || (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' ? (labelEl(e) && txt(labelEl(e))) || e.placeholder : txt(e)) || '').slice(0, 120);
      const role = e.getAttribute('role') || e.tagName.toLowerCase() + (e.type && e.tagName === 'INPUT' ? `:${e.type}` : '');
      if (!text && !/^(input|textarea|select)/.test(role) && !e.getAttribute('role')) return;
      list.push({ el: e, where, role, text, state: stateOf(e) });
    };
    for (const e of [region, ...region.querySelectorAll(AGENT_SEL)]) if (e === region ? e.matches(AGENT_SEL) : true) add(e, 'field');
    // Options inside the block as plain text (no role, no class a pattern knows).
    for (const e of region.querySelectorAll('*'))
      if (!e.matches(AGENT_SEL) && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && txt(e).length < 120) add(e, 'field');
    // What opened: options by their role, then any new element with its own short text (a list of plain divs).
    for (const e of document.querySelectorAll('[role="option"], [role="menuitem"], [role="listbox"] li'))
      if (!region.contains(e)) add(e, 'popup');
    for (const e of document.body.querySelectorAll('*')) {
      if (list.length >= 150) break;
      if (before.has(e) || region.contains(e) || /^(SCRIPT|STYLE|SVG|PATH|BR)$/i.test(e.tagName)) continue;
      const own = [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
      if ((own || e.matches(AGENT_SEL)) && txt(e).length < 120) add(e, 'popup');
    }
    return list.map((x, i) => ({ ...x, ref: 'e' + (i + 1) }));
  }

  // The area to picture: the block and anything that opened, with a margin, inside the window.
  function pictureRect(region, tree) {
    const rects = [region, ...tree.filter(x => x.where === 'popup').map(x => x.el)].map(e => e.getBoundingClientRect()).filter(r => r.width && r.height);
    if (!rects.length) return null;
    const x = Math.max(0, Math.min(...rects.map(r => r.left)) - 30), y = Math.max(0, Math.min(...rects.map(r => r.top)) - 30);
    const r = Math.min(innerWidth, Math.max(...rects.map(r => r.right)) + 30), b = Math.min(innerHeight, Math.max(...rects.map(r => r.bottom)) + 30);
    return r - x > 4 && b - y > 4 ? { x, y, width: r - x, height: b - y } : null;
  }

  // A field is done when it shows a value; a block with no known field, when its error is gone and it shows the answer.
  function agentDone(f, region, answer) {
    if (f) return !!getValue(f);
    const shown = M.normalize([txt(region), ...[...region.querySelectorAll('input, textarea, select')].map(e => e.value)].join(' '));
    return !hasError(region) && shown.includes(M.normalize(answer));
  }
  const ERROR_SEL = '[aria-invalid="true"], [role="alert"], [class*="error" i], [class*="invalid" i], [class~="err" i], [class*="-err" i], [class*="err-" i]';
  const hasError = region => [...region.querySelectorAll(ERROR_SEL)].some(e => visible(e) && (e.getAttribute('aria-invalid') === 'true' || txt(e)));

  // What the page looks like now, to tell whether an action changed anything.
  const lookOf = (region, f) => [f ? getValue(f) : '', txt(region).slice(0, 2000), document.getElementsByTagName('*').length,
    [...document.querySelectorAll('[aria-expanded], [aria-checked], [aria-selected]')].map(e => e.getAttribute('aria-expanded') + e.getAttribute('aria-checked') + e.getAttribute('aria-selected')).join('')].join('\u0001');

  // Where an element is inside the block, as child positions, so a recipe can find it again.
  function pathIn(root, el) {
    const path = [];
    for (let e = el; e && e !== root; e = e.parentElement) {
      if (!e.parentElement) return null;
      path.unshift([...e.parentElement.children].indexOf(e));
    }
    return path;
  }
  function atPath(root, path) {
    let e = root;
    for (const i of path || []) { e = e && e.children[i]; if (!e) return null; }
    return e;
  }
  // The field's shape without its words: tags, roles and input types, a few levels deep. Same shape, same recipe.
  function signatureOf(region) {
    const walk = (e, d) => d > 4 ? '' : `${e.tagName}${e.getAttribute('role') ? '#' + e.getAttribute('role') : ''}${e.type && e.tagName === 'INPUT' ? ':' + e.type : ''}(${[...e.children].slice(0, 12).map(c => walk(c, d + 1)).join(',')})`;
    let h = 0;
    for (const ch of walk(region, 0)) h = (h * 31 + ch.charCodeAt(0)) | 0;
    return 'v1:' + (h >>> 0).toString(36);
  }
  const asRecipeText = (text, answer) => (text && M.normalize(text) === M.normalize(answer) ? '{answer}' : text);

  async function doAction(step, target, f, region, answer) {
    const el = target.el;
    const before = lookOf(region, f);
    const changed = () => lookOf(region, f) !== before;
    switch (step.action) {
      case 'click':
        click(el); await sleep(300);
        if (!changed()) { await trusted(el, []); await sleep(200); }
        break;
      case 'type':
        el.focus(); fireFocus(el, 'focusin');
        if ('value' in el && /^(INPUT|TEXTAREA)$/.test(el.tagName)) {
          setNative(el, step.text);
          for (const t of ['keydown', 'keyup']) el.dispatchEvent(new KeyboardEvent(t, { key: step.text.slice(-1), bubbles: true }));
        }
        await sleep(400);
        if (!changed() || ('value' in el && el.value !== step.text)) { await chrome.runtime.sendMessage({ type: 'trustedInput', text: step.text }).catch(() => {}); await sleep(400); }
        break;
      case 'key': {
        const key = step.key === 'Space' ? ' ' : step.key;
        el.focus(); fireFocus(el, 'focusin');
        el.dispatchEvent(new KeyboardEvent('keydown', { key, code: step.key, bubbles: true }));
        await sleep(250);
        if (!changed()) await trusted(el, [key]);
        await sleep(150);
        break;
      }
      case 'scroll': {
        const box = scrollBox(el.firstElementChild || el) || el;
        box.scrollTop += Math.max(box.clientHeight - 20, 60);
        box.dispatchEvent(new Event('scroll', { bubbles: true }));
        await sleep(300);
        break;
      }
    }
    return changed();
  }

  // Replays a saved recipe. True when the field ends up done; a recipe that no longer works is forgotten.
  async function replayRecipe(recipe, f, region, answer, before) {
    for (const s of recipe) {
      let el = null;
      if (s.where === 'field') el = atPath(region, s.path);
      else {
        const want = s.text === '{answer}' ? answer : s.text;
        const cands = agentTree(region, before).filter(x => x.where === 'popup');
        const i = M.bestOption(cands.map(x => x.text), want, []);
        el = i >= 0 ? cands[i].el : null;
      }
      if (!el || !visible(el) || leavesPage(el)) return false;
      const text = s.text === '{answer}' ? answer : s.text;
      await doAction({ action: s.action, text, key: s.key }, { el }, f, region, answer);
    }
    await sleep(300);
    return agentDone(f, region, answer);
  }

  // Returns { ok, aiCheck?, used, how }. before: the page's elements before this field was first touched, so a list that
  // an earlier attempt opened still counts as one that opened.
  async function agentFill(f, answer, { region = null, question = '', before = null } = {}) {
    region = region || regionOf(f);
    if (!region || !answer) return { ok: false, used: 0 };
    const q = question || (f && f.question) || '';
    const site = location.hostname, signature = signatureOf(region);
    before = before || new Set(document.querySelectorAll('*'));
    try {
      const saved = await chrome.runtime.sendMessage({ type: 'recipeFind', site, signature });
      if (saved && saved.recipe) {
        if (await replayRecipe(saved.recipe, f, region, answer, before)) return { ok: true, used: 0, how: 'recipe' };
        await chrome.runtime.sendMessage({ type: 'recipeForget', site, signature });
      }
    } catch (e) { /* no recipe: ask the agent */ }
    const history = [], steps = [];
    let lastLook = null, same = 0;
    for (let n = 0; n < AGENT_PER_FIELD; n++) {
      region.scrollIntoView({ block: 'center' });
      await sleep(150);
      const tree = agentTree(region, before);
      if (!tree.length) break;
      const rect = window === window.top ? pictureRect(region, tree) : null;
      const packet = { question: q, answer, kind: f ? f.kind : '', url: location.href, history,
        tree: tree.map(({ ref, role, text, state }) => ({ ref, role, text, state })) };
      let res;
      try { res = await chrome.runtime.sendMessage({ type: 'agentStep', packet, rect, dpr: devicePixelRatio }); } catch (e) { res = null; }
      const step = res && res.ok && res.step;
      if (!step) return { ok: false, used: n + 1, why: (res && res.message) || 'The field agent could not be asked.' };
      if (step.action === 'ai_check') return { ok: false, used: n + 1, aiCheck: step.reason || `AI check: "${q.slice(0, 160)}"` };
      if (step.action === 'stop') break;
      // Two looks in a row that are the same: the agent is going round in circles.
      const look = (res.look || '') + lookOf(region, f);
      same = look === lastLook ? same + 1 : 0;
      lastLook = look;
      if (same >= 2) break;
      if (step.action === 'done') {
        if (agentDone(f, region, answer)) break;
        history.push({ action: 'done', result: 'the field does not show the answer yet' });
        continue;
      }
      const target = tree.find(x => x.ref === step.ref);
      if (!target) break;
      const changed = await doAction(step, target, f, region, answer);
      history.push({ action: step.action, ref: step.ref, text: step.text, key: step.key, result: changed ? 'the page changed' : 'nothing changed' });
      if (changed) progressed();
      if (changed) steps.push({ action: step.action, where: target.where, path: target.where === 'field' ? pathIn(region, target.el) || [] : [],
        role: target.role, text: step.action === 'type' ? '{answer}' : asRecipeText(target.text, answer), key: step.key || '' });
      await sleep(250);
      if (agentDone(f, region, answer)) {
        chrome.runtime.sendMessage({ type: 'recipeSave', site, signature, steps, question: q }).catch(() => {});
        return { ok: true, used: n + 1, how: 'agent' };
      }
    }
    return { ok: agentDone(f, region, answer), used: history.length, how: 'agent' };
  }

  // Tells the panel something moved (a field filled, an agent action changed the page): its 90-second clock (step 6).
  const progressed = () => { try { chrome.runtime.sendMessage({ type: 'progress' }).catch(() => {}); } catch (e) { /* the panel may be closed */ } };

  // A fill that didn't take, then the agent (when the panel turned it on). aiCheck: the agent met an AI check.
  async function fillOrAgent(f, answer, hints, agent) {
    const before = agent ? new Set(document.querySelectorAll('*')) : null;
    const ok = await fillField(f, answer, hints).catch(() => false);
    if ((ok && getValue(f)) || !agent || !answer || /^(no|n|false|unchecked)$/i.test(String(answer).trim()) && f.kind === 'check1') return { ok };
    const r = await agentFill(f, String(answer), { before });
    return { ok: r.ok, aiCheck: r.aiCheck, agent: true };
  }

  // After Submit, the site flagged fields: each flag's question block, for the panel to answer and the agent to fill.
  const flagged = new Map(); // key -> region
  function errorFields() {
    flagged.clear();
    const out = [];
    for (const e of document.querySelectorAll(ERROR_SEL)) {
      if (!visible(e) || (e.getAttribute('aria-invalid') !== 'true' && !txt(e)) || txt(e).length > 300) continue;
      // The question block: up to the first ancestor that holds more than the error, stopping before one that holds
      // other errors too (then it's a section, not one question).
      let block = e;
      for (let i = 0; i < 6 && block.parentElement && block.parentElement !== document.body; i++) {
        const p = block.parentElement;
        if ([...p.querySelectorAll(ERROR_SEL)].some(x => x !== e && !e.contains(x) && !x.contains(e) && visible(x) && txt(x) && !block.contains(x))) break;
        block = p;
        if (clean(txt(block)) !== clean(txt(e))) break;
      }
      if ([...flagged.values()].some(r => r.contains(block) || block.contains(r))) continue;
      // Its question: a label-like element, else the first bit of text in the block that comes before the error.
      const head = block.querySelector('label, legend, [class*="label" i], [class*="question" i], [class*="title" i]') ||
        [...block.querySelectorAll('*')].find(x => x !== e && !x.contains(e) && !e.contains(x) && !x.children.length && txt(x) && txt(x).length < 200 &&
          (x.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING));
      const question = clean(head ? txt(head) : nearbyText(e));
      if (!question || SENSITIVE.test(question)) continue;
      const key = 'x' + (flagged.size + 1);
      flagged.set(key, block);
      const known = collect().find(f => block.contains(f.el));
      out.push({ key, fid: known && known.fid, question, kind: known ? known.kind : 'text', options: known ? known.options || [] : [], error: clean(txt(e)).slice(0, 200), aiCheck: M.AI_CHECK.test(question) });
    }
    return { items: out };
  }
  async function agentAnswer({ key, answer }) {
    const region = flagged.get(key);
    if (!region || !region.isConnected) return { ok: false };
    const known = collect().find(f => region.contains(f.el));
    const before = new Set(document.querySelectorAll('*'));
    if (known && await fillField(known, answer, []).catch(() => false) && getValue(known) && !hasError(region)) return { ok: true, how: 'pattern' };
    return agentFill(known || null, answer, { region, question: known ? known.question : '', before });
  }

  function clearField(f) {
    if (['text', 'textarea', 'date'].includes(f.kind)) setNative(f.el, '');
    else if (f.kind === 'select') { f.el.selectedIndex = 0; f.el.dispatchEvent(new Event('change', { bubbles: true })); }
    else if (f.kind === 'checkbox' || f.kind === 'check1') f.els.filter(isOn).forEach(e => (e.tagName === 'INPUT' ? e.click() : click(e)));
    // Radios can't be un-selected by script; the panel asks you to pick the right one.
  }

  function highlightTarget(f) {
    if (f.kind === 'buttons') return commonAncestor(f.els);
    if (f.kind === 'radio' || f.kind === 'checkbox') return f.els[0].closest('fieldset, [role="radiogroup"], [role="group"]') || commonAncestor(f.els);
    if (f.kind === 'combo') return comboContainer(f.el);
    if (f.kind === 'check1') return labelEl(f.el) || f.el;
    return f.el;
  }

  function highlight(f, status) {
    const t = highlightTarget(f);
    if (!t) return;
    t.style.outline = `2px solid ${COLORS[status] || '#999'}`;
    t.style.outlineOffset = '2px';
    t.dataset.jafHl = '1';
  }

  function clearHighlights() {
    document.querySelectorAll('[data-jaf-hl]').forEach(t => { t.style.outline = ''; t.style.outlineOffset = ''; delete t.dataset.jafHl; });
  }

  // ---------- text aimed at an AI (owner's rule, 2026-11-24) ----------
  // A question whose text or options are aimed at an AI is skipped: left blank, never sent to the AI, and the
  // application goes on. (Until 2026-11-24 it stopped the application: docs/no-stop-filler.md, rule 6.)
  const isAiCheck = f => M.AI_CHECK.test([f.question, ...(f.options || [])].join(' '));
  const SKIPPED = 'Skipped: text aimed at an AI. Left blank; the application goes on.';
  // The words aimed at an AI on this form, or null. Fields and their hints use the full list; a hidden field also
  // counts on "bot" or "honeypot"; the page as a whole (it holds the job posting) only on words aimed straight at an AI.
  function aiCheck() {
    for (const f of collect()) {
      if (isAiCheck(f)) return f.question || (f.options || []).join(' ');
      const hint = ['placeholder', 'aria-label', 'title'].map(a => f.el.getAttribute(a)).filter(Boolean).join(' ');
      if (hint && M.AI_CHECK.test(hint)) return hint;
    }
    for (const el of document.querySelectorAll('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="file"]), textarea, select')) {
      if (visible(el) && !concealed(el)) continue;
      const lab = labelEl(el);
      if (lab && visible(lab) && !concealed(lab)) continue; // a styled box or circle whose label shows
      const own = [el.name, el.id, el.className && String(el.className)].join(' ');
      if (/recaptcha|hcaptcha|turnstile|cf-chl/i.test(own)) continue; // a CAPTCHA's own parts: blockers() handles those
      const words = [el.name, el.id, el.getAttribute('placeholder'), el.getAttribute('aria-label'), lab && txt(lab)].filter(Boolean).join(' ');
      if (words && (M.AI_CHECK.test(words) || M.HIDDEN_TRAP.test(words.replace(/[_-]+/g, ' ')))) return `a hidden field (${words.slice(0, 120)})`;
    }
    const m = (document.body ? document.body.innerText : '').slice(0, 60000).match(M.AI_CHECK_PAGE);
    return m ? m[0] : null;
  }

  // ---------- blockers ----------
  function blockers() {
    const b = [];
    const trap = aiCheck();
    if (trap) b.push({ level: 'warn', text: `Text aimed at an AI: "${String(trap).slice(0, 160)}". That question is skipped and left blank; the application goes on.` });
    const widgets = [...document.querySelectorAll('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com"], .g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey]')];
    // Invisible reCAPTCHA still renders an anchor iframe (size=invisible) inside the corner badge.
    const invisible = w => /invisible/.test((w.getAttribute('data-size') || '') + (w.getAttribute('src') || '')) || !!w.closest('.grecaptcha-badge');
    // Lever's invisible hCaptcha is an empty 0x0 box until it challenges you; a real challenge has a size.
    const sized = w => { const r = w.getBoundingClientRect(); return r.width >= 30 && r.height >= 30; };
    if (widgets.some(w => visible(w) && !invisible(w) && sized(w))) b.push({ level: 'block', text: 'CAPTCHA on the page: solve it yourself before submitting.' });
    else if (widgets.length || document.querySelector('script[src*="recaptcha"], script[src*="hcaptcha"], script[src*="turnstile"]'))
      b.push({ level: 'warn', text: 'Invisible CAPTCHA script present: it may challenge you when you submit.' });
    if ([...document.querySelectorAll('input[type="password"]')].some(visible))
      b.push({ level: 'block', text: 'Login or account creation required on this page.' });
    const body = (document.body ? document.body.innerText : '').slice(0, 30000);
    if (/no longer accepting applications|position has been filled|job is no longer available|this job (is|has) (closed|expired)|no longer open|posting you.re looking for might have closed|job you requested was not found|^\s*job not found\b/i.test(body))
      b.push({ level: 'block', text: 'This job looks closed.' });
    if (/flagged as (possible )?spam/i.test(body))
      b.push({ level: 'block', text: 'The site flagged the application as possible spam: check it and submit it yourself.' });
    if (/verify your email|verification code|check your (email|inbox) for/i.test(body))
      b.push({ level: 'block', text: 'Email verification step: complete it manually.' });
    if (/(sign|log) in to apply|create an account to apply/i.test(body))
      b.push({ level: 'warn', text: 'The site may require signing in to apply.' });
    return b;
  }

  // ---------- resume upload ----------
  function findResumeInput() {
    const ins = [...document.querySelectorAll('input[type="file"]')].filter(i => !i.disabled);
    const ctx = i => [i.name, i.id, i.getAttribute('aria-label'), i.accept, labelEl(i) && txt(labelEl(i)), nearbyText(i)].join(' ').toLowerCase();
    let fallback = null, autofill = null;
    for (const i of ins) {
      const c = ctx(i);
      if (/cover/.test(c)) continue;
      // Ashby's "Autofill from resume" box only reads the file to pre-fill fields; the Resume field is what gets sent.
      if (/autofill|auto-fill/.test(c)) { autofill = autofill || i; continue; }
      if (/resume|résumé|\bcv\b|curriculum/.test(c)) return i;
      fallback = fallback || i;
    }
    return fallback || autofill;
  }

  // The cover letter's own upload box: a file input whose label or nearby text says "cover" (findResumeInput skips it).
  function findCoverInput() {
    const ins = [...document.querySelectorAll('input[type="file"]')].filter(i => !i.disabled);
    const ctx = i => [i.name, i.id, i.getAttribute('aria-label'), labelEl(i) && txt(labelEl(i)), nearbyText(i)].join(' ').toLowerCase();
    return ins.find(i => /cover/.test(ctx(i)) && !/resume|résumé|\bcv\b/.test([i.name, i.id, i.getAttribute('aria-label')].join(' ').toLowerCase())) || null;
  }

  function snapshot() { return collect().map(getValue).join('\u0001'); }

  // Wait until the site's resume parser stops changing field values.
  async function waitQuiet(maxMs = 12000) {
    const start = Date.now();
    let last = snapshot(), lastChange = Date.now(), changed = false;
    while (Date.now() - start < maxMs) {
      await sleep(500);
      const s = snapshot();
      if (s !== last) { last = s; lastChange = Date.now(); changed = true; }
      if (changed && Date.now() - lastChange > 2000) return 'parsed';
      if (!changed && Date.now() - start > 4000) return 'no-change';
    }
    return 'timeout';
  }

  // slot: 'resume' (default) or 'cover'. A cover letter never waits for a parse: sites only parse resumes.
  async function upload({ file: { name, type, b64 }, slot = 'resume' }) {
    const cover = slot === 'cover';
    const input = cover ? findCoverInput() : findResumeInput();
    if (!input) return { ok: false, detail: cover ? 'No cover letter upload field in this frame.' : 'No resume upload field in this frame.' };
    const bin = atob(b64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const dt = new DataTransfer();
    dt.items.add(new File([u8], name, { type: type || 'application/pdf' }));
    try { input.files = dt.files; } catch (e) { return { ok: false, detail: 'The site blocked attaching the file: attach it manually.' }; }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const zone = input.closest('[class*="drop" i]');
    if (zone) { try { zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); } catch (e) { /* ignore */ } }
    await sleep(1500);
    const shown = (document.body.innerText || '').includes(name.replace(/\.[^.]+$/, ''));
    progressed();
    const parse = cover ? 'no-change' : await waitQuiet();
    return {
      ok: true,
      detail: (shown ? `Attached ${name}.` : `Attached ${name}, but the page doesn't show it yet: check it was accepted.`) +
        (parse === 'parsed' ? ' The site parsed it and pre-filled fields.' : '')
    };
  }

  // ---------- run ----------
  async function getBank() {
    const { bank } = await chrome.storage.local.get('bank');
    return (bank && bank.entries) || {};
  }

  let overridden = new Set(); // bank entries answered differently on this page only

  const CHOICE_KINDS = ['select', 'radio', 'buttons', 'checkbox', 'combo'];
  // Whether every option chosen is the saved answer in its own words: the same text, the same bare yes/no
  // ("Yes" → "Yes, I am authorized"), or one of the entry's hints.
  function ownWords(entry, value) {
    const parts = String(entry.answer).split(/\s*;\s*/).map(M.normalize).filter(Boolean);
    const hints = (entry.hints || []).map(M.normalize).filter(Boolean);
    return String(value).split(/\s*;\s*/).map(M.normalize).filter(Boolean).every(t =>
      parts.some(a => t === a || (/^(yes|no)$/.test(a) && t.split(' ')[0] === a)) || hints.some(h => t.includes(h)));
  }

  // agent: the panel turned the field agent on (the AI is on): a fill that doesn't take gets it (step 5).
  async function fill({ threshold, overrides, agent = false }) {
    armed = true;
    clearHighlights();
    const entries = { ...(await getBank()) };
    // This page only, never saved: an in-person job's city replaces your home in the "location" answer.
    overridden = new Set();
    for (const [id, answer] of Object.entries(overrides || {})) {
      if (entries[id] && answer) { entries[id] = { ...entries[id], answer: String(answer) }; overridden.add(id); }
    }
    const fields = collect();
    const out = [];
    for (const f of fields) {
      const q = f.question;
      if (!q) continue;
      const base = { fid: f.fid, question: q, kind: f.kind, options: f.options || [], required: isRequired(f) };
      // Filling again (the form redrew, or a new question appeared): what's already there and came from us stays as it was.
      const before = report.get(f.fid);
      if (before && before.item && before.autoValue && getValue(f) === before.autoValue) {
        highlight(f, before.status);
        out.push(before.item);
        continue;
      }
      if (isAiCheck(f)) { out.push({ ...base, status: 'skipped', reason: SKIPPED }); continue; } // left blank, never answered
      if (SENSITIVE.test(q)) { out.push({ ...base, status: 'sensitive' }); highlight(f, 'unknown'); continue; }

      // "Start date year" means something different on every form, so a saved answer can't be trusted for it.
      if (M.isDatePart(q)) { report.set(f.fid, { status: getValue(f) ? 'site' : 'unknown', resolved: null }); if (!getValue(f)) highlight(f, 'unknown'); out.push({ ...base, status: getValue(f) ? 'site' : 'unknown', value: getValue(f) }); continue; }

      let m = null;
      const acId = M.AUTOCOMPLETE[f.autocomplete && f.autocomplete.split(/\s+/).pop()];
      if (acId && entries[acId]) m = { entry: entries[acId], score: 1, kind: 'exact' };
      m = m || M.matchQuestion(q, entries, threshold, { options: f.options });
      // A non-exact match whose answer isn't one of the choices is most likely a different question.
      const choice = ['select', 'radio', 'buttons', 'checkbox'].includes(f.kind) && f.options && f.options.length;
      if (m && m.kind !== 'exact' && m.entry.answer && choice &&
        !String(m.entry.answer).split(/\s*;\s*/).every(part => M.bestOption(f.options, part, m.entry.hints) >= 0)) m = null;

      const current = getValue(f);
      let status, picked = false;
      if (current) {
        status = m && m.kind === 'fuzzy' ? 'site-fuzzy' : 'site';
      } else if (!m) status = 'unknown';
      else if (!m.entry.answer) { status = m.kind === 'exact' ? 'needs' : 'unknown'; if (status === 'unknown') m = null; }
      else {
        const r = await fillOrAgent(f, m.entry.answer, m.entry.hints, agent);
        if (r.aiCheck) { out.push({ ...base, status: 'skipped', reason: SKIPPED }); continue; } // the field agent met text aimed at an AI
        status = !r.ok ? 'failed' : (m.kind === 'exact' && !m.entry.verify ? 'filled' : 'fuzzy');
        // The filler chose an option that isn't your saved answer ("CA" → "Cà Mau"): you verify it, and it's never saved.
        if (status === 'filled' && CHOICE_KINDS.includes(f.kind) && !ownWords(m.entry, getValue(f))) { status = 'fuzzy'; picked = true; }
        if (r.ok) progressed();
      }
      report.set(f.fid, { entryId: m && m.entry.id, kind: m ? m.kind : null, topic: m && m.topic, status, resolved: null, picked,
        autoValue: status === 'filled' || status === 'fuzzy' ? getValue(f) : null });
      highlight(f, status);
      const item = { ...base, status, value: current, entryId: m && m.entry.id, matched: m && m.entry.q,
        answer: m && m.entry.answer, score: m && m.score, topic: m && m.topic };
      report.get(f.fid).item = item;
      out.push(item);
    }
    return { items: out };
  }

  function findField(fid) { return collect().find(f => f.fid === fid); }

  async function resolve({ fid, action }) {
    const f = findField(fid);
    const r = report.get(fid);
    if (!f || !r) return { ok: false };
    r.resolved = action;
    if (action === 'confirm') { r.status = 'filled'; highlight(f, 'filled'); }
    else { if (r.status !== 'site-fuzzy') clearField(f); r.status = 'unknown'; r.entryId = null; highlight(f, 'unknown'); }
    return { ok: true, question: f.question, value: getValue(f), kind: f.kind, options: f.options || [] };
  }

  async function answer({ fid, answer }) {
    const f = findField(fid);
    if (!f) return { ok: false, detail: 'Field is gone from the page.' };
    const ok = await fillField(f, answer, []);
    const r = report.get(fid) || {};
    report.set(fid, { ...r, status: ok ? 'manual' : 'failed', resolved: 'manual' });
    highlight(f, ok ? 'manual' : 'failed');
    return { ok, question: f.question, kind: f.kind, options: f.options || [] };
  }

  // An answer from the AI: filled and logged, but never saved to the bank unless you edit it (then it's yours).
  // source: the server's ladder step (ai, ai_generic, default or eeo), kept for the application log.
  async function fillAi({ fid, answer, searchBox, source, agent = false }) {
    const f = findField(fid);
    if (!f) return { ok: false };
    const before = agent ? new Set(document.querySelectorAll('*')) : null;
    let filled = searchBox && f.kind === 'combo' ? await fillSearchBox(f, answer) : await fillField(f, answer, []);
    // The known ways didn't take: the field agent (step 5).
    if ((!filled || !getValue(f)) && agent && answer && !(f.kind === 'check1' && /^(no|n|false|unchecked)$/i.test(String(answer).trim()))) {
      const r = await agentFill(f, String(answer), { before });
      if (r.aiCheck) return { ok: false, aiCheck: r.aiCheck };
      filled = r.ok;
    }
    const ok = filled && !!getValue(f); // only counts if the field really holds it
    if (ok) progressed();
    const r = report.get(fid) || {};
    report.set(fid, { ...r, status: ok ? 'ai' : r.status, aiSource: ok ? source || 'ai' : r.aiSource, entryId: ok ? null : r.entryId, kind: ok ? null : r.kind, autoValue: ok ? getValue(f) : null });
    if (ok) highlight(f, 'ai');
    return { ok };
  }

  // Scroll the field into view and pulse it, so it's easy to find from the panel.
  async function reveal({ fid }) {
    const f = findField(fid);
    if (!f) return { ok: false, detail: 'Field is gone from the page.' };
    const t = highlightTarget(f) || f.el;
    t.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const color = COLORS[(report.get(fid) || {}).status] || '#2563eb';
    t.animate([{ boxShadow: `0 0 0 0 ${color}` }, { boxShadow: `0 0 0 8px ${color}66` }, { boxShadow: `0 0 0 0 ${color}` }],
      { duration: 600, iterations: 3 });
    if (['text', 'textarea', 'date', 'select', 'combo'].includes(f.kind)) setTimeout(() => f.el.focus({ preventScroll: true }), 400);
    return { ok: true };
  }

  function saveItems() {
    const items = [];
    for (const f of collect()) {
      const q = f.question;
      const v = getValue(f);
      if (!q || !v || SENSITIVE.test(q)) continue;
      const r = report.get(f.fid);
      // Never save unconfirmed fuzzy matches; an option the filler picked is saved only once you change it yourself.
      if (r && (r.status === 'fuzzy' || r.status === 'site-fuzzy') && !r.resolved && !(r.picked && v !== r.autoValue)) continue;
      if (r && r.resolved === 'wrong' && r.autoValue && v === r.autoValue) continue; // still holds the rejected auto-fill
      if (r && r.status === 'ai' && v === r.autoValue) continue; // an AI answer goes to the bank only after you approve it
      if (r && overridden.has(r.entryId)) continue; // holds this job's city, which must not replace your home in the bank
      const linked = r && (r.kind === 'exact' || r.resolved === 'confirm' || (r.status === 'needs' && r.entryId)) ? r.entryId : null;
      items.push({ question: q, answer: v, kind: f.kind, options: f.options || [], entryId: linked, forceNew: !!(r && r.resolved === 'wrong') });
    }
    return items;
  }

  // ---------- batches ----------
  // The closest heading above a field, so "Start date month" under Education isn't read as a job's start date.
  function sectionOf(el) {
    if (el.closest('[class*="education" i]')) return 'Education'; // Greenhouse's heading is a plain paragraph
    let found = '';
    for (const h of document.querySelectorAll('h1, h2, h3, h4, h5, legend, [role="heading"], [class*="section-header" i], [class*="section__header" i]')) {
      if (h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING && visible(h) && txt(h).length < 80) found = txt(h);
    }
    return found;
  }

  const sourceOf = (r, value) => {
    const same = (a, b) => String(a).replace(/[^a-z0-9]/gi, '').toLowerCase() === String(b).replace(/[^a-z0-9]/gi, '').toLowerCase();
    if (r && r.autoValue && !same(value, r.autoValue)) return 'manual'; // you changed it (a site reformatting a phone number doesn't count)
    if (!r || r.status === 'manual') return value ? 'manual' : 'none';
    if (r.status === 'ai') return ['ai_generic', 'default', 'eeo'].includes(r.aiSource) ? r.aiSource : 'ai';
    if (r.status === 'site' || r.status === 'site-fuzzy') return 'site';
    if (r.status === 'filled' || r.status === 'fuzzy') return r.kind === 'exact' ? 'bank_exact' : r.topic ? 'bank_topic' : 'bank_fuzzy';
    return value ? 'manual' : 'none';
  };

  // What's on the form right now, for the application log. Sensitive values are never read into it.
  function state() {
    return { items: collect().filter(f => f.question).map(f => {
      const sensitive = SENSITIVE.test(f.question);
      const answer = sensitive ? '' : getValue(f);
      const r = report.get(f.fid);
      return { fid: f.fid, question: f.question, kind: f.kind, options: f.options || [], required: isRequired(f), answer, sensitive,
        skipped: isAiCheck(f), entryId: r && r.entryId, source: sensitive ? 'none' : sourceOf(r, answer) };
    }) };
  }

  const SUBMIT = /^(submit( my| your)?( job)?( application)?|send( my)?( job)? application|finish( application)?)\b/i;
  function findSubmit() {
    const all = [...document.querySelectorAll('button, input[type="submit"], [role="button"]')]
      .filter(b => visible(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true' && SUBMIT.test((b.innerText || b.value || b.getAttribute('aria-label') || '').trim()));
    return all.find(b => b.closest('form')) || all[0] || null;
  }

  // The one place an application is sent. The panel only asks for this in Auto mode.
  async function submit() {
    const b = findSubmit();
    if (!b) return { ok: false };
    b.scrollIntoView({ block: 'center' });
    click(b);
    return { ok: true, label: (b.innerText || b.value || '').trim() };
  }

  const CONFIRMED = /thank you for (applying|submitting|your application)|thanks for applying|application (has been |was |is )?(successfully )?(submitted|received|sent)|we('ve| have) received your application|your application (has been|was) (received|submitted|sent)|successfully (submitted|applied)/i;
  const CONFIRM_URL = /\/(confirmation|thanks|thank-you|thankyou|application-submitted)(\/|$)/i; // sites word their own thank-you page
  function pageCheck() {
    const body = (document.body ? document.body.innerText : '').slice(0, 30000);
    const errors = [...document.querySelectorAll('[aria-invalid="true"], [role="alert"], input:invalid, select:invalid, textarea:invalid')]
      .filter(e => visible(e) && (e.getAttribute('role') !== 'alert' || txt(e))).length;
    // A form that's blank again after Submit was reloaded, not sent.
    const fields = collect().filter(f => f.question && f.kind !== 'check1');
    const empty = fields.filter(f => !getValue(f)).length;
    // An empty required field counts as an error above, but only a message on the page means the site refused the form.
    const alerts = [...document.querySelectorAll('[aria-invalid="true"], [role="alert"]')].filter(e => visible(e) && (e.getAttribute('role') !== 'alert' || txt(e))).length;
    return { confirmed: CONFIRMED.test(body) || CONFIRM_URL.test(location.pathname), errors, alerts, blockers: blockers(), hasSubmit: !!findSubmit(),
      formBlank: fields.length >= 3 && empty / fields.length > 0.7, url: location.href, text: body.slice(0, 160) };
  }

  // Save automatically when you move to the next step or submit.
  document.addEventListener('click', e => {
    if (!armed) return;
    const b = e.target.closest('button, input[type="submit"], input[type="button"], a[role="button"], [role="button"]');
    if (!b) return;
    const label = (b.innerText || b.value || b.getAttribute('aria-label') || '').trim();
    if (!/^(next|continue|submit|apply|review|save (and|&) continue|send application|submit application)\b/i.test(label)) return;
    const items = saveItems();
    if (items.length) chrome.runtime.sendMessage({ type: 'saveItems', items, url: location.href }).catch(() => {});
  }, true);

  const handlers = {
    ping: async () => ({ ok: true }),
    scan: async () => ({ url: location.href, isTop: window === window.top, title: document.title,
      blockers: blockers(), fieldCount: collect().length, resumeInput: !!findResumeInput(), coverInput: !!findCoverInput() }),
    pageText: async () => ({ title: document.title, url: location.href, text: (document.body ? document.body.innerText : '').slice(0, 30000) }),
    upload, fill, fillAi, readOptions, resolve, answer, reveal, submit,
    errorFields: async () => errorFields(), agentAnswer,
    state: async () => state(),
    blanks: async () => blanks(),
    pageCheck: async () => pageCheck(),
    save: async () => ({ items: saveItems() }),
    clear: async () => { clearHighlights(); return { ok: true }; }
  };

  chrome.runtime.onMessage.addListener((msg, sender, send) => {
    const h = msg && msg.target === 'content' && handlers[msg.type];
    if (!h) return false;
    h(msg).then(send, err => send({ error: String(err && err.message || err) }));
    return true;
  });
})();
