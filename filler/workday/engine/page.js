// What the engine sees on a page, read in one pass inside it. Every control gets a data-sf id so the engine can act on
// exactly what it read. It knows the common building blocks of application forms (labels, fieldsets, ARIA dropdowns
// and the Workday widgets built on them), not any one company's form.

export function readPage() {
  const root = document.documentElement;
  let n = Number(root.dataset.sfN || 0);
  const id = (el) => el.dataset.sf || ((el.dataset.sf = String(++n)), (root.dataset.sfN = String(n)), el.dataset.sf);
  const visible = (el) => {
    if (!el) return false;
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0.05 && r.width > 2 && r.height > 2;
  };
  // Styled radio buttons, check boxes and search lists hide the real input (opacity 0) under a drawn one. It still counts.
  const present = (el) => {
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 2 && r.height > 2;
  };
  const clean = (t) => String(t || '').replace(/\s+/g, ' ').replace(/\s*[*✱]\s*$/, '').trim();
  const text = (el) => clean(el ? el.innerText || el.textContent : '');
  const starred = (el) => !!el && /\*\s*$/.test(String(el.innerText || el.textContent || '').trim());
  const labelEl = (el) => {
    if (el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l && text(l)) return l; }
    const by = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((x) => document.getElementById(x)).find((x) => x && text(x));
    if (by) return by;
    const wrap = el.closest('label');
    if (wrap && text(wrap)) return wrap.querySelector('.application-label') || wrap;
    const applicationQuestion = el.closest('.application-question');
    if (applicationQuestion?.querySelector('.application-label')) return applicationQuestion.querySelector('.application-label');
    const field = el.closest('[data-automation-id^="formField-"]');
    const fl = field && field.querySelector('label, legend');
    return fl && text(fl) ? fl : null;
  };
  const labelOf = (el) => { const l = labelEl(el); return l ? text(l) : clean(el.getAttribute('aria-label') || el.placeholder || el.name || ''); };
  const isRequired = (el, label) => el.required || el.getAttribute('aria-required') === 'true' || starred(label);
  const PLACEHOLDER = /^(select one|select|choose one|choose|please select|--.*--|)(?:\s*(?:\.{3}|…))?$/i;
  const heading = (el) => {
    const steps = document.querySelector('[data-automation-id="progressBarActiveStep"]');
    if (steps) return text(steps.querySelectorAll('label')[1] || steps);
    let h = null;
    for (const x of document.querySelectorAll('h1, h2, h3, legend')) if (x.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) h = x;
    return h ? text(h) : '';
  };

  const fields = [];
  const seenGroups = new Set();
  // Dates split into month, day and year boxes (Workday's MM/DD/YYYY): one field, typed as digits.
  const dateParts = new Set();
  for (const wrap of document.querySelectorAll('[data-automation-id="dateInputWrapper"], [role="group"]')) {
    const parts = [...wrap.querySelectorAll('input[role="spinbutton"], input[data-automation-id^="dateSection"]')];
    if (!parts.length || !parts.some((p) => /month|day|year/i.test((p.getAttribute('aria-label') || '') + (p.getAttribute('data-automation-id') || '')))) continue;
    // A group that holds a whole entry (a job: title, company, dates) is not itself a date.
    if (wrap.querySelector('input:not([role="spinbutton"]):not([data-automation-id^="dateSection"]), textarea, select, button[aria-haspopup="listbox"]')) continue;
    if (wrap.getAttribute('data-automation-id') !== 'dateInputWrapper' && wrap.querySelector('[data-automation-id="dateInputWrapper"]')) continue;
    if (!present(wrap)) continue;
    parts.forEach((p) => dateParts.add(p));
    const field = wrap.closest('[data-automation-id^="formField-"]') || wrap.parentElement;
    const qEl = field.querySelector('legend label, legend, label');
    const values = parts.map((p) => p.value);
    fields.push({ section: heading(wrap), id: id(parts[0]), kind: 'date', question: qEl ? text(qEl) : 'Date', required: parts.some((p) => p.getAttribute('aria-required') === 'true') || starred(qEl),
      value: values.every(Boolean) ? values.join('/') : '' });
  }
  for (const el of document.querySelectorAll('input, textarea, select, button[aria-haspopup="listbox"]')) {
    if (el.disabled || dateParts.has(el)) continue;
    const type = (el.type || '').toLowerCase();
    if (el.tagName === 'INPUT' && ['hidden', 'submit', 'button', 'image', 'reset', 'password'].includes(type)) continue;
    const base = { section: heading(el) };
    if (type === 'file') {
      const box = el.closest('[data-automation-id^="formField-"], .file-upload, .application-question, [role="group"]') || el.parentElement;
      if (!visible(box)) continue;
      const files = [...box.querySelectorAll('[data-automation-id="file-upload-item"], [data-automation-id="file-upload-successful"], [data-automation-id="fileName"]')].map(text).filter(Boolean);
      const label = labelEl(el) || (box.querySelector('label, legend'));
      const named = /cover[ _-]?letter/i.test(el.id + ' ' + el.name) ? 'Cover Letter' : /resume|\bcv\b/i.test(el.id + ' ' + el.name) ? 'Resume' : '';
      fields.push({ ...base, id: id(el), kind: 'file', question: named || (label ? text(label) : 'Resume'), required: isRequired(el, label), value: files.join('; ') || (el.files && el.files.length ? el.files[0].name : '') });
      continue;
    }
    const styled = type === 'radio' || type === 'checkbox' || el.dataset.uxiWidgetType === 'selectinput' || !!el.closest('[data-automation-id="multiselectInputContainer"]');
    const comboContainer = el.getAttribute('role') === 'combobox' && el.closest('[class*="value-container"]');
    if (!(comboContainer ? visible(comboContainer) : styled ? present(el) : visible(el))) continue;
    // Workday keeps a hidden-looking text input beside each dropdown button; the button is the field.
    if (el.tagName === 'INPUT' && el.parentElement && el.parentElement.querySelector(':scope > button[aria-haspopup="listbox"]')) continue;
    if (type === 'radio' || type === 'checkbox') {
      const group = el.parentElement.closest('[role="radiogroup"], fieldset, .application-question') ||
        el.parentElement.closest('[role="group"], [aria-labelledby]');
      const peers = group ? [...group.querySelectorAll(`input[type="${type}"]`)].filter(p => present(p) && (type !== 'radio' || !el.name || p.name === el.name)) : el.name && type === 'radio' ? [...document.querySelectorAll('input[type="radio"]')].filter(p => p.name === el.name && present(p)) : [el];
      if (type === 'radio' || peers.length > 1) {
        const key = group ? id(group) + (type === 'radio' ? ':' + el.name : '') : el.name;
        if (seenGroups.has(key)) continue;
        seenGroups.add(key);
        // Workday can put the boxes in an inner fieldset with no legend (Alkami's ethnicity, Slate's disability): the
        // question is then the legend of the form field around it, never the first box's label.
        const outer = () => { const ff = group.closest('[data-automation-id^="formField-"]'); return ff && ff.querySelector('legend'); };
        const owner = el.name && document.getElementById(el.name);
        let preceding = owner && Node.prototype.contains.call(owner, el) ? owner.previousElementSibling : null;
        while (preceding?.matches('script, style')) preceding = preceding.previousElementSibling;
        const externalLabel = preceding?.matches('p, label, legend, h2, h3') ? preceding : null;
        const legend = group?.querySelector('legend');
        const qEl = group && ((legend && text(legend) ? legend : group.querySelector('.application-label') || labelEl(group)) || outer() || externalLabel);
        const question = qEl ? text(qEl) : labelOf(el);
        const options = peers.map((p) => labelOf(p));
        fields.push({ ...base, id: id(el), kind: type === 'radio' ? 'radio' : 'checkgroup', question, options, ids: peers.map(id),
          required: peers.some((p) => p.required) || (group && group.getAttribute('aria-required') === 'true') || starred(qEl),
          value: peers.filter((p) => p.checked).map((p) => labelOf(p)).join('; ') });
        continue;
      }
      const label = labelEl(el);
      fields.push({ ...base, id: id(el), kind: 'checkbox', question: labelOf(el), required: isRequired(el, label), value: el.checked ? 'on' : '' });
      continue;
    }
    const label = labelEl(el);
    const question = labelOf(el);
    if (el.tagName === 'BUTTON') {
      const shown = text(el);
      fields.push({ ...base, id: id(el), kind: 'listbox', question, required: isRequired(el, label) || /\brequired\b/i.test(el.getAttribute('aria-label') || ''), value: PLACEHOLDER.test(shown) ? '' : shown });
      continue;
    }
    if (el.tagName === 'SELECT') {
      const options = [...el.options].map((o) => clean(o.textContent)).filter((o) => !PLACEHOLDER.test(o));
      const chosen = el.selectedIndex >= 0 ? clean(el.options[el.selectedIndex].textContent) : '';
      fields.push({ ...base, id: id(el), kind: 'select', question, options, required: isRequired(el, label), value: PLACEHOLDER.test(chosen) ? '' : chosen });
      continue;
    }
    const controlled = el.getAttribute('role') === 'combobox' && document.getElementById(el.getAttribute('aria-controls'));
    const ariaMulti = controlled && controlled.matches('[role="listbox"][aria-multiselectable="true"]');
    const multi = ariaMulti || el.dataset.uxiWidgetType === 'selectinput' || el.closest('[data-automation-id="multiselectInputContainer"]');
    if (multi) {
      const box = el.closest('[data-automation-id="multiSelectContainer"]') || el.closest('[data-automation-id^="formField-"]') || el.parentElement;
      const chosen = [...(ariaMulti ? controlled.querySelectorAll('[role="option"][aria-selected="true"]')
        : box.querySelectorAll('[data-automation-id="selectedItem"]'))].map(text).filter(Boolean);
      fields.push({ ...base, id: id(el), kind: 'multiselect', question, required: isRequired(el, label), value: chosen.join('; '),
        ...(ariaMulti ? { controlledList: controlled.id } : {}) });
      continue;
    }
    if (el.getAttribute('role') === 'combobox') {
      const container = el.closest('[class*="value-container"]');
      const selected = container && [...container.querySelectorAll('[class*="single-value"], [class*="multi-value__label"]')].map(node => {
        const flag = node.querySelector('.iti__flag');
        const region = flag && [...flag.classList].map(name => /^iti__([a-z]{2})$/.exec(name)?.[1]).find(Boolean);
        return region ? new Intl.DisplayNames(['en'], { type: 'region' }).of(region.toUpperCase()) : text(node);
      }).filter(Boolean);
      fields.push({ ...base, id: id(el), kind: 'listbox', question, required: isRequired(el, label), value: selected?.length ? selected.join('; ') : '', searchable: true });
      continue;
    }
    if (type === 'search') continue;
    fields.push({ ...base, id: id(el), kind: el.tagName === 'TEXTAREA' ? 'textarea' : 'text', type, question, required: isRequired(el, label), value: el.value || '',
      maxLength: el.maxLength > 0 ? el.maxLength : 0,
      invalid: el.getAttribute('aria-invalid') === 'true' || !!(el.value && el.validity?.patternMismatch) });
  }

  const buttons = [...document.querySelectorAll('button, a[role="button"], [role="button"], input[type="submit"], a[href]')].filter(visible)
    .filter((b) => !b.matches('[aria-haspopup="listbox"]'))
    .map((b) => ({ id: id(b), label: clean(b.innerText || b.value || b.getAttribute('aria-label') || ''), auto: b.getAttribute('data-automation-id') || '',
      disclosure: b.matches('button[type="button"][aria-expanded="false"][aria-controls]:enabled')
        && Boolean(document.getElementById(b.getAttribute('aria-controls'))) }))
    .filter((b) => b.label);
  const active = document.querySelector('[data-automation-id="progressBarActiveStep"]');
  const body = (document.body ? document.body.innerText : '').replace(/[ \t]+/g, ' ');
  const stepMatch = /step (\d+) of (\d+)/i.exec(active ? active.innerText : body);
  const step = { n: stepMatch ? Number(stepMatch[1]) : 0, of: stepMatch ? Number(stepMatch[2]) : 0, name: active ? text(active.querySelectorAll('label')[1] || active) : '' };
  const errors = [...document.querySelectorAll('[data-automation-id="errorMessage"], [role="alert"], [data-automation-id="errorBanner"]')].filter(visible).map(text).filter(Boolean).join(' | ').slice(0, 600);
  const captcha = [...document.querySelectorAll('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com"], .g-recaptcha, .h-captcha, .cf-turnstile')]
    .some((w) => { const r = w.getBoundingClientRect(); return visible(w) && r.width >= 30 && r.height >= 30 && !/invisible/.test((w.getAttribute('data-size') || '') + (w.getAttribute('src') || '')) && !w.closest('.grecaptcha-badge'); });
  const passwords = [...document.querySelectorAll('input[type="password"]')].filter(visible).map(id);
  return { url: location.href, title: document.title, step, fields, buttons, errors, captcha, passwords, body: body.slice(0, 6000) };
}

// The choices of the dropdown that is open now: visible options in a visible listbox, not the list of chosen items.
export function readOpenOptions(listId) {
  const root = document.documentElement;
  let n = Number(root.dataset.sfN || 0);
  const id = (el) => el.dataset.sf || ((el.dataset.sf = String(++n)), (root.dataset.sfN = String(n)), el.dataset.sf);
  const visible = (el) => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 2 && r.height > 2; };
  return [...document.querySelectorAll('[role="listbox"]')].filter((l) => (!listId || l.id === listId) && visible(l) && l.getAttribute('data-automation-id') !== 'selectedItemList')
    .flatMap((l) => [...l.querySelectorAll('[role="option"]')]).filter(visible)
    .map((o) => ({
      id: id(o), label: String(o.innerText || o.textContent || '').replace(/\s+/g, ' ').trim(),
      // A category opens its own list. Some Workday sites mark it only with the side arrow (Starr, Nov 18: "Job Sites"
      // is a promptLeafNode with data-uxi-multiselectlistitem-hassidecharm="true"; its entries say "false").
      parent: !!o.querySelector('[data-automation-id="promptParentNode"], [data-uxi-multiselectlistitem-hassidecharm="true"]') || (o.hasAttribute('aria-haspopup') && o.getAttribute('aria-haspopup') !== 'false'),
      radio: !!o.querySelector('[data-automation-id="radioBtn"], input[type="radio"], [role="radio"]'),
    }))
    .filter((o) => o.label);
}
