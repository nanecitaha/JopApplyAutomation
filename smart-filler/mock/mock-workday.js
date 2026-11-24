// A mock Workday site on localhost, built like the real one: formField-* blocks, button dropdowns with a role=listbox
// popup, a "How did you hear" multiselect, radio fieldsets, a progress bar and pageFooterNextButton. Six steps, the
// last one Review with Submit. Every Next is recorded, so tests can check what was sent and that nothing was submitted.
import { createServer } from 'node:http';

const css = `<style>body{font:14px sans-serif} [role=listbox].popup{border:1px solid #888;background:#fff;max-height:200px;overflow:auto}
  .hidden{display:none} input[type=radio],input[type=checkbox]{opacity:0} [data-uxi-widget-type=selectinput]{opacity:0.01} li[role=option],div[role=option]{padding:3px;cursor:pointer}</style>`;

const STEPS = ['My Information', 'My Experience', 'Application Questions', 'Voluntary Disclosures', 'Self Identify', 'Review'];

const progress = (n) => `<ol data-automation-id="progressBar">${STEPS.map((s, i) => `<li data-automation-id="${i === n ? 'progressBarActiveStep' : 'progressBarInactiveStep'}"><label>${i === n ? 'current ' : ''}step ${i + 1} of 6</label><label>${s}</label></li>`).join('')}</ol>`;

const req = (r) => (r ? '<abbr aria-hidden="true">*</abbr>' : '');
const text = (id, label, r = false, type = 'text') => `<div data-automation-id="formField-${id}"><label for="${id}"><span>${label}${req(r)}</span></label>
  <input type="${type}" id="${id}" name="${id}" aria-required="${r}" value=""></div>`;
const area = (id, label, r = false) => `<div data-automation-id="formField-${id}"><label for="${id}"><span>${label}${req(r)}</span></label>
  <textarea id="${id}" name="${id}" aria-required="${r}"></textarea></div>`;
const dropdown = (id, label, options, r = false, preset = '') => `<div data-automation-id="formField-${id}"><label for="${id}"><span>${label}${req(r)}</span></label>
  <button aria-haspopup="listbox" type="button" id="${id}" name="${id}" aria-label="${label} ${preset || 'Select One'}${r ? ' Required' : ''}" data-value="${preset}">${preset || 'Select One'}</button>
  <ul role="listbox" class="popup hidden" data-for="${id}">${['Select One', ...options].map((o) => `<li role="option">${o}</li>`).join('')}</ul></div>`;
const radio = (id, label, options, r = false) => `<div data-automation-id="formField-${id}"><fieldset><legend><label id="${id}-l"><span>${label}${req(r)}</span></label></legend>
  <div name="${id}" aria-labelledby="${id}-l" aria-required="${r}">${options.map((o, i) => `<div><input id="${id}${i}" name="${id}" type="radio" value="${o}"><label for="${id}${i}">${o}</label></div>`).join('')}</div></fieldset></div>`;
const checks = (id, label, options, r = false) => `<div data-automation-id="formField-${id}"><fieldset><legend><label id="${id}-l"><span>${label}${req(r)}</span></label></legend>
  <div name="${id}" aria-labelledby="${id}-l" aria-required="${r}">${options.map((o, i) => `<div><input id="${id}${i}" name="${id}" type="checkbox" value="${o}"><label for="${id}${i}">${o}</label></div>`).join('')}</div></fieldset></div>`;
// Like Slate's Workday Self Identify: the boxes sit in an inner fieldset with no legend, inside rows of a grid, and
// React sets the tick a moment after the click (the click's own change is undone first).
const checksWd = (id, label, options, r = false) => `<div data-automation-id="formField-${id}"><fieldset><legend><label id="${id}-l"><span>${label}${req(r)}</span></label></legend>
  <fieldset data-automation-id="${id}-CheckboxGroup" name="${id}" aria-required="${r}"><div role="grid">${options.map((o, i) => `<div role="row"><div role="cell"><input id="${id}${i}" name="${id}" type="checkbox" value="${o}" aria-required="${r}" data-react-check><label for="${id}${i}">${o}</label></div></div>`).join('')}</div></fieldset></fieldset></div>
  <script>(() => {
    const state = {};
    const bindAll = () => document.querySelectorAll('[data-react-check]').forEach((c) => {
      c.checked = !!state[c.id];
      c.addEventListener('click', () => { const want = c.checked; c.checked = !want; setTimeout(() => { state[c.id] = want; c.checked = want; c.setAttribute('aria-checked', String(want)); }, 150); });
    });
    bindAll();
    // The grid draws its rows again every so often: each box becomes a new element (same id and label).
    setInterval(() => { document.querySelectorAll('[role=grid]').forEach((g) => { g.innerHTML = g.innerHTML.replace(/ data-sf="\\d+"/g, ''); }); bindAll(); }, 250);
  })();</script>`;
// Workday's date: a fieldset with Month, Day and Year spinbutton inputs that move on by themselves as you type.
const date = (id, label, r = false) => `<div data-automation-id="formField-${id}"><fieldset><legend><label id="${id}-l"><span>${label}${req(r)}</span></label></legend>
  <div id="${id}" name="${id}" role="group" data-automation-id="dateInputWrapper" aria-required="${r}">${['Month', 'Day', 'Year'].map((p) => `<input role="spinbutton" aria-label="${p}" data-automation-id="dateSection${p}-input" aria-required="${r}" size="4" value="">`).join('/')}</div></fieldset></div>`;
const check = (id, label, r = false) => `<div data-automation-id="formField-${id}"><input id="${id}" type="checkbox" name="${id}" aria-required="${r}"><label for="${id}">${label}${req(r)}</label></div>`;
// multi: like Workday's Skills, each pick is added to the list, and Enter takes the only match by itself.
// loose: like Workday's Field of Study, the search finds near wordings too (by the first word typed), and Enter takes
// the only result by itself, whether or not it is what was typed.
const multiselect = (id, label, options, r = false, multi = false, loose = false) => `<div data-automation-id="formField-${id}"><label for="${id}"><span>${label}${req(r)}</span></label>
  <div data-automation-id="multiSelectContainer"><div data-automation-id="multiselectInputContainer"><input id="${id}" placeholder="Search" aria-required="${r}" autocomplete="off" data-uxi-widget-type="selectinput" ${multi ? 'data-multi="true" ' : ''}${loose ? 'data-loose="true" ' : ''}value="">
  <div data-automation-id="promptAriaInstruction" class="hidden">0 items selected</div></div><ul data-automation-id="selectedItemList" role="listbox" aria-label="items selected"></ul></div>
  <div data-automation-id="activeListContainer" role="listbox" class="popup hidden" data-for="${id}">${options.map((o) => typeof o === 'string'
    ? `<div role="option" data-automation-id="menuItem"><div data-automation-id="promptLeafNode">${o}</div></div>`
    : `<div role="option" data-automation-id="menuItem" data-children="${o.children.join('|')}"><div data-automation-id="promptParentNode">${o.label}</div></div>`).join('')}</div></div>`;
const upload = () => `<div data-automation-id="formField-resume"><label><span>Resume/CV${req(true)}</span></label><div data-automation-id="attachments-FileUpload">
  <input type="file" data-automation-id="file-upload-input-ref" id="resume" aria-required="true"><button type="button" data-automation-id="select-files">Select files</button><div id="files"></div></div></div>`;

const PAGES = [
  () => multiselect('source', 'How Did You Hear About Us?', ['College & University', 'Company Website', { label: 'Job Sites', children: ['Glassdoor', 'Indeed', 'LinkedIn'] }, 'Other'], true)
    + radio('previousWorker', 'Have you ever worked for Acme or any of its affiliated companies?', ['Yes', 'No'], true)
    + dropdown('country', 'Country', ['United States of America', 'Canada'], true, 'United States of America')
    + text('firstName', 'First Name', true) + text('middleName', 'Middle Name') + check('preferredCheck', 'I have a preferred name') + text('lastName', 'Last Name', true)
    + text('addressLine1', 'Address Line 1') + text('city', 'City', true)
    + dropdown('countryRegion', 'State', ['Alabama', 'Arizona', 'California', 'Texas'], true) + text('postalCode', 'Postal Code')
    + text('email', 'Email', true) + dropdown('phoneType', 'Phone Device Type', ['Home', 'Mobile'], true, 'Mobile') + text('phoneNumber', 'Phone Number', true, 'tel'),
  (o = {}) => (o.jobBlock
    // Buildertrend's way: the section is "Add a Job" and already shows one empty job box.
    ? `<h3>Add a Job</h3><div id="work">${workBlock(1)}</div><button type="button" data-automation-id="add-button" aria-label="Add Work Experience" onclick="addWork()">Add Another</button>`
    : `<h3>Work Experience</h3><div id="work"></div><button type="button" data-automation-id="add-button" aria-label="Add Work Experience" onclick="addWork()">Add</button>`)
    + `<h3>Education</h3><div id="edu"></div><button type="button" data-automation-id="add-button" aria-label="Add Education" onclick="addEdu()">Add</button>`
    + `<h3>Skills</h3>` + multiselect('skills', 'Type to Add Skills', ['C', 'C Sharp (Programming Language)', 'C# Programming', 'C# Unit Testing', 'C++ (Programming Language)', '.NET', 'ASP.NET Core', 'JavaScript', 'React.js', 'SQL', 'Amazon Web Services (AWS)', 'Python'], false, true)
    + upload() + text('linkedin', 'LinkedIn'),
  // ncr: the seven NCR Atleos questions, real wording (live run, Nov 20). Their option lists are made up: the run didn't
  // record them.
  (o = {}) => o.ncr ? dropdown('ncrSponsor', 'Do you now, or will you in the future, require sponsorship?', ['Yes', 'No'], true)
    + dropdown('ncrNotice', 'What is your notice period?', ['Immediately', 'Two weeks', 'One month', 'More than one month'], true)
    + dropdown('ncrYears', 'How many years of related job experience do you have in the applied role?', ['Less than 1 year', '1-3 years', '4-6 years', '7-10 years', 'More than 10 years'], true)
    + radio('ncrGovernment', 'Are you currently employed by any department, agency or instrumentality of any national, regional, state or local government?', ['Yes', 'No'], true)
    + radio('ncrRelations', 'Do you now, or have you in the past, have any personal relationships, such as friendships or family relationships, with an NCR Atleos employee?', ['Yes', 'No'], true)
    + radio('ncrBoard', 'Do you have any Board of Director commitments and/or business relationships that may pose a competing interest?', ['Yes', 'No'], true)
    + radio('ncrNoncompete', 'Are you subject to a non-compete agreement, a non-solicitation agreement, or any other potential restriction?', ['Yes', 'No'], true)
    : dropdown('auth', 'Are you legally authorized to work in the United States?', ['Yes', 'No'], true)
    + dropdown('sponsor', 'Will you now or in the future require sponsorship for employment visa status?', ['Yes', 'No'], true)
    + dropdown('heard2', 'Where did you learn about this position?', ['Employee Referral', 'Career Site', 'Other'], true)
    + text('salary', 'What are your salary expectations?', true)
    + area('why', 'Why are you interested in working at Acme?', true)
    + text('ssn', 'Social Security Number'),
  (o = {}) => '<p>Equal employment opportunity disclosures</p>' + dropdown('gender', 'Gender', ['Male', 'Female', 'I do not wish to answer'], true)
    + (o.ethnicityBoxes
      // Alkami's way: one box per answer, in an inner fieldset with no legend, React-ticked a moment late.
      ? checksWd('ethnicity', 'Please select the ethnicity (or ethnicities) which most accurately describe(s) how you identify yourself.', ['American Indian or Alaska Native (United States of America)', 'Asian (United States of America)', 'I do not wish to answer. (United States of America)', 'White (United States of America)'], true)
      : '') + (o.ethnicityBoxes ? '' : dropdown('ethnicity', 'Please select the ethnicity which most accurately describes how you identify yourself', ['Hispanic or Latino', 'White', 'I do not wish to answer'], true))
    + dropdown('veteran', 'Veteran Status', ['I am a protected veteran', 'I am not a protected veteran', 'I do not wish to answer'], true)
    + check('consent', 'Yes, I have read and consent to the terms and conditions', true)
    + radio('ack', 'I acknowledge that I have read the Applicant Privacy Notice', ['I do not acknowledge', 'I acknowledge'], true)
    + radio('fired', 'Have you ever been terminated for violating a company policy?', ['Yes', 'No']),
  (o = {}) => text('sdName', 'Name', true) + date('sdDate', 'Date', true)
    + (o.reactChecks ? checksWd : checks)('disability', 'Please check one of the boxes below', ['Yes, I have a disability (or previously had a disability)', 'No, I do not have a disability and have not had one in the past', 'I do not want to answer'], true),
  () => '<h3>Review</h3><p>Please review your application.</p>',
];

// Workday's month/year date (work history).
const monthYear = (id, label, r = false) => `<div data-automation-id="formField-${id}"><fieldset><legend><label id="${id}-l"><span>${label}${req(r)}</span></label></legend>
  <div id="${id}" name="${id}" role="group" data-automation-id="dateInputWrapper" aria-required="${r}">${['Month', 'Year'].map((p) => `<input role="spinbutton" aria-label="${p}" data-automation-id="dateSection${p}-input" aria-required="${r}" size="4" value="">`).join('/')}</div></fieldset></div>`;
const workBlock = (k) => `<div role="group" aria-labelledby="work-${k}-h"><h4 id="work-${k}-h">Work Experience ${k}</h4>${text(`work-${k}-title`, 'Job Title', true)}${text(`work-${k}-company`, 'Company', true)}${text(`work-${k}-location`, 'Location')}${check(`work-${k}-current`, 'I currently work here')}${monthYear(`work-${k}-from`, 'From', true)}${monthYear(`work-${k}-to`, 'To')}${area(`work-${k}-desc`, 'Role Description')}</div>`;
// A test can set the Degree list (window.SF_DEGREES) and make Field of Study a search list of its own (window.SF_FIELDS),
// as on Workday sites that offer "Bachelor of Science (B.S)" and "Computer and Information Science".
const eduBlock = (k) => `<div role="group" aria-labelledby="edu-${k}-h"><h4 id="edu-${k}-h">Education ${k}</h4>${text(`edu-${k}-school`, 'School or University', true)}${dropdown(`edu-${k}-degree`, 'Degree', globalThis.SF_DEGREES || ['High School', "Bachelor's Degree", "Master's Degree"], !globalThis.SF_DEGREE_OPTIONAL)}${globalThis.SF_FIELDS ? multiselect(`edu-${k}-field`, 'Field of Study', globalThis.SF_FIELDS, false, false, true) : text(`edu-${k}-field`, 'Field of Study')}</div>`;

const script = (n, base = '') => `<script>
const $ = (s, r = document) => r.querySelector(s);
const workBlock = ${workBlock.toString()};
const eduBlock = ${eduBlock.toString()};
const text = ${text.toString()}, area = ${area.toString()}, check = ${check.toString()}, monthYear = ${monthYear.toString()}, dropdown = ${dropdown.toString()}, multiselect = ${multiselect.toString()}, req = ${req.toString()};
function addWork() { const w = $('#work'); w.insertAdjacentHTML('beforeend', workBlock(w.children.length + 1)); bind(w.lastElementChild); $('[aria-label="Add Work Experience"]').textContent = 'Add Another'; }
function addEdu() { const e = $('#edu'); e.insertAdjacentHTML('beforeend', eduBlock(e.children.length + 1)); bind(e.lastElementChild); $('[aria-label="Add Education"]').textContent = 'Add Another'; }
// Like Workday: changing "I currently work here" redraws the whole job box. Every field becomes a new element (so
// anything holding the old ones is stale), the typed From is wiped, and To is hidden while the box is ticked.
function bindCurrent(root) {
  root.querySelectorAll('input[id$="-current"]').forEach((c) => c.addEventListener('change', () => {
    const k = c.id.split('-')[1];
    const box = c.closest('[role="group"]');
    const keep = {};
    box.querySelectorAll('input[type=text], textarea').forEach((i) => { keep[i.id] = i.value; });
    const on = c.checked;
    setTimeout(() => {
      box.outerHTML = workBlock(Number(k));
      const fresh = document.querySelector('[aria-labelledby="work-' + k + '-h"]');
      fresh.querySelectorAll('input[type=text], textarea').forEach((i) => { if (keep[i.id] !== undefined) i.value = keep[i.id]; });
      document.getElementById('work-' + k + '-current').checked = on;
      const to = document.getElementById('work-' + k + '-to');
      if (to) to.closest('[data-automation-id^="formField-"]').classList.toggle('hidden', on);
      bind(fresh);
    }, 150);
  }));
}
document.addEventListener('DOMContentLoaded', () => bindCurrent(document));
function bind(root) {
  bindCurrent(root);
  bindSearch(root);
  root.querySelectorAll('button[aria-haspopup=listbox]').forEach((b) => {
    const pop = $('ul[data-for="' + b.id + '"]');
    b.onclick = () => pop.classList.toggle('hidden');
    pop.querySelectorAll('[role=option]').forEach((o) => o.onclick = () => { const v = o.textContent === 'Select One' ? '' : o.textContent; b.textContent = o.textContent; b.dataset.value = v; pop.classList.add('hidden'); });
  });
  root.querySelectorAll('[data-automation-id=dateInputWrapper]').forEach((w) => {
    const parts = [...w.querySelectorAll('input')];
    parts.forEach((p, i) => p.oninput = () => { if (p.value.length >= (/Year/.test(p.getAttribute('aria-label')) ? 4 : 2) && parts[i + 1]) parts[i + 1].focus(); });
  });
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.querySelectorAll('.popup').forEach((p) => p.classList.add('hidden')); });
document.querySelectorAll('button[aria-haspopup=listbox]').forEach((b) => {
  const pop = $('ul[data-for="' + b.id + '"]');
  b.onclick = () => pop.classList.toggle('hidden');
  pop.querySelectorAll('[role=option]').forEach((o) => o.onclick = () => { const v = o.textContent === 'Select One' ? '' : o.textContent; b.textContent = o.textContent; b.dataset.value = v; pop.classList.add('hidden'); });
});
function bindSearch(root) { root.querySelectorAll('[data-uxi-widget-type=selectinput]').forEach((inp) => {
  const pop = $('[data-automation-id=activeListContainer][data-for="' + inp.id + '"]');
  const chosen = inp.closest('[data-automation-id=multiSelectContainer]').querySelector('[data-automation-id=selectedItemList]');
  const found = (o) => { const t = o.textContent.toLowerCase(), v = inp.value.toLowerCase(); return !v || t.includes(v) || (inp.dataset.loose && t.includes(v.split(' ')[0])); };
  const filter = () => {
    const options = pop.querySelectorAll('[role=option]');
    if (inp.id === 'skills' && inp.value === 'React') {
      options.forEach((o) => o.style.display = o.textContent === 'JavaScript' ? '' : 'none');
      setTimeout(() => {
        if (inp.value === 'React') options.forEach((o) => o.style.display = found(o) ? '' : 'none');
      }, 1400);
    } else {
      options.forEach((o) => o.style.display = found(o) ? '' : 'none');
    }
  };
  inp.onclick = () => { pop.classList.remove('hidden'); filter(); };
  inp.oninput = () => { pop.classList.remove('hidden'); filter(); };
  inp.onkeydown = (e) => { if (e.key === 'Enter') { pop.classList.remove('hidden'); filter();
    const shown = [...pop.querySelectorAll('[role=option]')].filter((o) => o.style.display !== 'none');
    // Like Workday's Skills: Enter takes the top (highlighted) result, right or wrong.
    if (inp.dataset.multi && shown.length && !(inp.id === 'skills' && inp.value === 'React')) pick(shown[0]);
    // Like Workday's Field of Study: Enter takes the only result by itself.
    if (inp.dataset.loose && shown.length === 1) pick(shown[0]); } };
  // A category (Workday's promptParentNode) swaps the list for its own entries.
  const pick = (o) => {
    if (o.dataset.children) {
      pop.innerHTML = o.dataset.children.split('|').map((c) => '<div role="option" data-automation-id="menuItem"><div data-automation-id="promptLeafNode">' + c + '</div></div>').join('');
      pop.querySelectorAll('[role=option]').forEach((x) => x.onclick = () => pick(x));
      return;
    }
    const li = '<li data-automation-id="menuItem"><div role="option" data-automation-id="selectedItem">' + o.textContent + '<div data-automation-id="DELETE_charm" role="presentation" onclick="this.parentNode.parentNode.remove()" style="display:inline-block;width:10px;height:10px;background:#c00"></div></div></li>';
    if (inp.dataset.multi) chosen.insertAdjacentHTML('beforeend', li); else chosen.innerHTML = li;
    inp.value = ''; pop.classList.add('hidden');
  };
  pop.querySelectorAll('[role=option]').forEach((o) => o.onclick = () => pick(o));
}); }
bindSearch(document);
document.querySelectorAll('[data-automation-id=dateInputWrapper]').forEach((w) => {
  const parts = [...w.querySelectorAll('input')];
  parts.forEach((p, i) => p.oninput = () => { if (p.value.length >= (i === 2 ? 4 : 2) && parts[i + 1]) parts[i + 1].focus(); });
});
const f = $('#resume');
if (f) f.onchange = () => { $('#files').innerHTML = [...f.files].map((x) => '<div data-automation-id="file-upload-item">' + x.name + '</div>').join(''); };
function values() {
  const out = {};
  document.querySelectorAll('input[type=text], input[type=tel], input:not([type]), textarea').forEach((i) => { if (i.id && !i.dataset.uxiWidgetType) out[i.id] = i.value; });
  document.querySelectorAll('[data-automation-id=dateInputWrapper]').forEach((w) => { const v = [...w.querySelectorAll('input')].map((p) => p.value); out[w.id] = v.every(Boolean) ? v.join('/') : ''; });
  document.querySelectorAll('button[aria-haspopup=listbox]').forEach((b) => out[b.id] = b.dataset.value);
  document.querySelectorAll('[data-uxi-widget-type=selectinput]').forEach((i) => out[i.id] = [...i.closest('[data-automation-id=multiSelectContainer]').querySelectorAll('[data-automation-id=selectedItem]')].map((x) => x.textContent).join(';'));
  document.querySelectorAll('input[type=radio]:checked').forEach((r) => out[r.name] = r.value);
  document.querySelectorAll('input[type=checkbox]').forEach((c) => { if (c.name && c.name !== c.id) out[c.name] = [out[c.name], c.checked ? c.value : ''].filter(Boolean).join(';'); else out[c.id] = c.checked; });
  if (f) out.resume = [...f.files].map((x) => x.name).join(';');
  return out;
}
function missing(v) {
  return [...document.querySelectorAll('[aria-required=true]')].filter((e) => !e.closest('input[role=spinbutton]')).map((e) => e.getAttribute('name') || e.id).filter((k) => !v[k]);
}
async function go(path) {
  const v = values();
  const miss = missing(v);
  if (miss.length) {
    let box = $('[data-automation-id=errorMessage]');
    if (!box) { box = document.createElement('div'); box.setAttribute('data-automation-id', 'errorMessage'); box.setAttribute('role', 'alert'); document.body.prepend(box); }
    box.textContent = 'Errors Found: ' + miss.length + ' required field(s) are missing: ' + miss.join(', ');
    await fetch('/log?step=${n}&error=1', { method: 'POST', body: JSON.stringify(v) });
    return;
  }
  await fetch('/log?step=${n}', { method: 'POST', body: JSON.stringify(v) });
  location.href = path;
}
// Like Workday, Review's Submit button has the Next button's automation id.
const next = ${n} < 5 && $('[data-automation-id=pageFooterNextButton]');
if (next) next.onclick = () => go('${base}/step/${n + 1}');
const submit = ${n} === 5 && $('[data-automation-id=pageFooterNextButton]');
if (submit) submit.onclick = async () => { await fetch('/submit', { method: 'POST', body: '{}' }); location.href = '/done'; };
</script>`;

export function stepPage(n, o = {}) {
  const footer = n === 5 ? '<button type="button" data-automation-id="pageFooterBackButton">Back</button><button type="button" data-automation-id="pageFooterNextButton">Submit</button>'
    : '<button type="button" data-automation-id="pageFooterBackButton">Back</button><button type="button" data-automation-id="pageFooterNextButton">Next</button>';
  // Like Workday (OpenLane), My Information comes in two waves: an unlabeled language picker and the buttons first, the
  // form fields 2.5 seconds later.
  const body = n === 0
    ? `<header><button aria-haspopup="listbox" type="button" id="lang" aria-label="">English</button><ul role="listbox" class="popup hidden" data-for="lang"><li role="option">English</li></ul></header><div id="wave" class="hidden">${PAGES[n](o)}</div><script>setTimeout(() => document.getElementById('wave').classList.remove('hidden'), 2500)</script>`
    : PAGES[n](o);
  return `<!doctype html><meta charset=utf-8><title>Acme Careers</title>${css}<main><h2>Senior Engineer</h2>${progress(n)}<h2>${STEPS[n]}</h2>${body}${footer}</main>${script(n, o.base || '')}`;
}

// Like OpenLane's, the job page has a language picker in its header: a dropdown that isn't part of any application.
const JOB = `<!doctype html><meta charset=utf-8><title>Senior Engineer</title>${css}<header>${dropdown('siteLanguage', 'Language', ['English', 'Deutsch'], false, 'English')}</header><h2>Senior Engineer</h2><p>Remote, United States</p>
  <a id="applyBtn" class="hidden" data-automation-id="adventureButton" role="button" href="/apply" onclick="event.preventDefault();document.getElementById('modal').classList.remove('hidden')">Apply</a>
  <script>setTimeout(() => document.getElementById('applyBtn').classList.remove('hidden'), 2500)</script>
  <div id="modal" class="hidden" role="dialog"><h3>Start Your Application</h3><a role="button" href="/autofill">Autofill with Resume</a><a role="button" href="/step/0">Apply Manually</a></div>`;
// Like Workday: the header first, the "doesn't exist" message a couple of seconds later.
const CLOSED = `<!doctype html><meta charset=utf-8><title>Acme</title><header><a href="/">Search for Jobs</a></header><p id="gone" hidden>The page you are looking for doesn't exist.</p><script>setTimeout(() => { document.getElementById('gone').hidden = false; }, 2000)</script>`;
const SIGNIN = `<!doctype html><meta charset=utf-8><title>Sign In</title><h2>Sign In</h2><form onsubmit="event.preventDefault();fetch('/signin',{method:'POST',body:JSON.stringify({e:document.getElementById('e').value,p:document.getElementById('p').value})}).then(()=>location.href='/step/0')">
  <label for=e>Email Address</label><input id=e type=email><label for=p>Password</label><input id=p type=password><button type=submit>Sign In</button></form>
  <button type=button onclick="location.href='/signup'">Create Account</button>`;

// Workday's own sign-up page: it sits inside the step bar as step 1 ("Create Account/Sign In"), with a Sign In link
// that swaps in the sign-in form, and a second Sign In button up in the page header. Like Workday, the step bar is
// drawn first and the form a moment later.
const WD_BAR = `<ol data-automation-id="progressBar"><li data-automation-id="progressBarActiveStep"><label>current step 1 of 7</label><label>Create Account/Sign In</label></li></ol>`;
const WD_ACCOUNT = `<!doctype html><meta charset=utf-8><title>Create Account</title>${css}<header><button type=button data-automation-id="utilityButtonSignIn" onclick="show('in')">Sign In</button></header><main><h2>Senior Engineer</h2>${WD_BAR}
  <div id=up class=hidden><h2>Create Account</h2><div data-automation-id="formField-email"><label for=ue>Email Address*</label><input id=ue type=text aria-required=true></div>
  <label for=up1>Password*</label><input id=up1 type=password><label for=up2>Verify New Password*</label><input id=up2 type=password>
  <input id=agree type=checkbox><label for=agree>Yes, I have read and understood the policies above and agree to create a Candidate Home account.</label>
  <div role=button data-automation-id="createAccountSubmitButton" onclick="if(!ue.value||!up1.value||up1.value!==up2.value||!agree.checked){return}fetch('/signup',{method:'POST',body:JSON.stringify({e:ue.value,p:up1.value})}).then(()=>location.href='/step/0')">Create Account</div>
  <p>Already have an account? <button type=button data-automation-id="signInLink" onclick="show('in')">Sign In</button></p></div>
  <div id=in class=hidden><h2>Sign In</h2><div data-automation-id="formField-email"><label for=ie>Email Address*</label><input id=ie type=text aria-required=true></div>
  <label for=ip>Password*</label><input id=ip type=password>
  <div role=button data-automation-id="signInSubmitButton" onclick="if(location.search.includes('unverified')){vf.classList.remove('hidden');return}fetch('/signin',{method:'POST',body:JSON.stringify({e:ie.value,p:ip.value})}).then(()=>location.href='/step/0')">Sign In</div>
  <div id=vf class=hidden data-automation-id="errorMessage">Verify your account before you sign in or request a verification email.</div>
  <p>Don't have an account? <button type=button data-automation-id="createAccountLink" onclick="show('up')">Create Account</button></p></div></main>
  <script>function show(w){up.classList.toggle('hidden',w!=='up');document.getElementById('in').classList.toggle('hidden',w!=='in')}setTimeout(()=>show('up'),1500)</script>`;
// Like Workday, a new account's Sign In asks the site whether it's verified yet when Sign In is pressed, not when the
// page was loaded: a link opened while the page is open counts at the next try.
const CHECKED = (page) => page.replace("location.search.includes('unverified')", 'unverifiedNow()')
  + `<script>function unverifiedNow(){const x=new XMLHttpRequest();x.open('GET','/verified',false);x.send();return x.responseText!=='yes'}</script>`;
// Signed out later in the application (the session ran out): Workday's Sign In, which goes back to the same step.
const SIGNED_OUT = (step) => CHECKED(WD_ACCOUNT.replace("setTimeout(()=>show('up'),1500)", "setTimeout(()=>show('in'),1500)").replaceAll("location.href='/step/0'", `location.href='/step/${step}'`));
// The page after Create Account when the site emails a code. A person types it in and presses Verify: a test stands in
// for them with GET /person-types-code?code=..., which this page picks up and types itself.
const ENTER_CODE = `<!doctype html><meta charset=utf-8><title>Verify Your Email</title>${css}<main><h2>Verify your email</h2><p>We sent a verification code to your email address.</p>
  <label for=vcode>Verification Code</label><input id=vcode type=text>
  <button type=button id=vgo onclick="fetch('/enter-code',{method:'POST',body:JSON.stringify({code:vcode.value})}).then(r=>r.json()).then(j=>{if(j.ok)location.href='/wdaccount-code';else verr.classList.remove('hidden')})">Verify</button>
  <div id=verr class=hidden role=alert>That code isn't right. Check the email and try again.</div></main>
  <script>setInterval(()=>fetch('/typed-code').then(r=>r.json()).then(j=>{if(j.code&&!vcode.value){vcode.value=j.code;vgo.click()}}).catch(()=>{}),500)</script>`;

export function startMock() {
  // code: what the site "emails" for code verification. typed: a code the person typed into the open page (tests).
  const log = { steps: [], errors: [], submitted: 0, signins: [], code: '246810', typed: null };
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        if (url.pathname === '/enter-code') {
          const ok = JSON.parse(body).code === log.code;
          if (ok) log.verified = true;
          return res.end(JSON.stringify({ ok }));
        }
        if (url.pathname === '/submit') log.submitted++;
        else if (url.pathname === '/signin') log.signins.push(JSON.parse(body));
        else if (url.pathname === '/signup') (log.signups ||= []).push(JSON.parse(body));
        else if (url.searchParams.get('error')) log.errors.push({ step: Number(url.searchParams.get('step')), values: JSON.parse(body) });
        else log.steps[Number(url.searchParams.get('step'))] = JSON.parse(body);
        res.end('{}');
      });
      return;
    }
    if (url.pathname === '/job') return res.end(JOB);
    if (url.pathname === '/job-account') return res.end(JOB.replace('href="/step/0">Apply Manually', 'href="/signin">Apply Manually'));
    if (url.pathname === '/signin') return res.end(SIGNIN);
    if (url.pathname === '/job-wdaccount') return res.end(JOB.replace('href="/step/0">Apply Manually', 'href="/wdaccount">Apply Manually'));
    if (url.pathname === '/job-wdaccount-email') return res.end(JOB.replace('href="/step/0">Apply Manually', 'href="/wdaccount-email">Apply Manually'));
    if (url.pathname === '/wdaccount') return res.end(WD_ACCOUNT);
    if (url.pathname === '/verify-test-account') {
      log.verified = true;
      return res.end('<p>Account verified</p>');
    }
    if (url.pathname === '/wdaccount-email') return res.end(CHECKED(WD_ACCOUNT
      .replace("then(()=>location.href='/step/0')", "then(()=>location.href='/check-test-email')")));
    if (url.pathname === '/check-test-email') return res.end('<p>Check your email to verify your account.</p>');
    if (url.pathname === '/verified') return res.end(log.verified ? 'yes' : 'no');
    // Verified with an emailed code: Create Account goes to the code page.
    if (url.pathname === '/job-wdaccount-code') return res.end(JOB.replace('href="/step/0">Apply Manually', 'href="/wdaccount-code">Apply Manually'));
    if (url.pathname === '/wdaccount-code') return res.end(CHECKED(WD_ACCOUNT.replace("then(()=>location.href='/step/0')", "then(()=>location.href='/enter-code')")));
    if (url.pathname === '/enter-code') return res.end(ENTER_CODE);
    if (url.pathname === '/person-types-code') {
      log.typed = url.searchParams.get('code');
      return res.end('<p>Typed.</p>');
    }
    if (url.pathname === '/typed-code') {
      res.setHeader('Content-Type', 'application/json');
      const code = log.typed;
      log.typed = null;
      return res.end(JSON.stringify({ code }));
    }
    // The next time step 2 (My Experience) opens, the site has signed the run out: its Sign In page shows there, once.
    if (url.pathname === '/expire-session-once') {
      log.expireOnce = true;
      return res.end('<p>The next visit to step 2 is signed out.</p>');
    }
    if (url.pathname === '/closed') return res.end(CLOSED);
    // Workday's error page the first time a step loads, the real step after a refresh.
    if (url.pathname === '/oops-step') {
      log.oops = (log.oops || 0) + 1;
      return res.end(log.oops === 1 ? `<!doctype html><meta charset=utf-8>${progress(0)}<h2>Something went wrong</h2><p>Please refresh the page and then try again.</p><p>Error Code: VPS|test-1234</p>` : stepPage(0));
    }
    if (url.pathname === '/done') return res.end('<!doctype html><meta charset=utf-8><h2>Application Submitted</h2><p>Thank you for applying.</p>');
    const m = /^\/step\/(\d)$/.exec(url.pathname);
    if (m && m[1] === '1' && log.expireOnce) {
      log.expireOnce = false;
      log.expired = (log.expired || 0) + 1;
      return res.end(SIGNED_OUT(1));
    }
    if (m) return res.end(stepPage(Number(m[1])));
    // The same application laid out like Buildertrend's ("Add a Job" with one empty box shown).
    if (url.pathname === '/job-b') return res.end(JOB.replace('href="/step/0">Apply Manually', 'href="/b/step/0">Apply Manually'));
    const b = /^\/b\/step\/(\d)$/.exec(url.pathname);
    if (b) return res.end(stepPage(Number(b[1]), { jobBlock: true, base: '/b' }));
    res.statusCode = 404;
    res.end('not found');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, log, base: `http://127.0.0.1:${server.address().port}` })));
}
