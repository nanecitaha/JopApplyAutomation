// Compact, generic validation evidence. Never send enclosing HTML or the whole page.
export function fieldEvidence(el) {
  const ids = (el.getAttribute('aria-describedby') || '').split(/\s+/);
  const wrapper = el.closest('[data-automation-id^="formField-"], fieldset') || el.parentElement;
  const errors = [...ids.map(id => document.getElementById(id)?.innerText || ''),
    ...[...(wrapper?.querySelectorAll('[role="alert"], [data-automation-id="inputAlert"]') || [])].map(e => e.innerText),
    el.validationMessage || ''].filter(Boolean).join(' ').slice(0, 700);
  const attrs = {};
  for (const name of ['type', 'inputmode', 'pattern', 'min', 'max', 'minlength', 'maxlength', 'aria-invalid']) {
    if (el.hasAttribute(name)) attrs[name] = el.getAttribute(name).slice(0, 150);
  }
  return { error: errors, constraints: attrs };
}

// No arbitrary selectors, browser scripts, navigation, or submission from model output.
export function validRepair(result, field) {
  return result && result.action === 'set' && typeof result.value === 'string' &&
    result.value.length > 0 && result.value.length <= 2000 &&
    !['file', 'checkbox', 'checkgroup'].includes(field.kind);
}
