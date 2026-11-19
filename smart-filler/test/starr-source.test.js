// Starr's real "How Did You Hear About Us?" list (read 2026-11-18): categories carry only a side arrow
// (data-uxi-multiselectlistitem-hassidecharm="true"), no promptParentNode, no aria-haspopup; the entries inside a
// category are radio rows (input[type=radio][data-automation-id=radioBtn]).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { M } from '../src/answers.js';
import { fillApplication } from '../src/engine.js';
const TOP = ['Campus Campaign', 'Career Websites', 'Consulting Services', 'Current Starr Employee', 'Employee Referral', 'Job Sites', 'Recruitment Agency'];
const KIDS = { 'Job Sites': ['Career Builder', 'Dice', 'Facebook corporate page', 'Glassdoor', 'Handshake', 'Indeed', 'Indeed Sponsored', 'LinkedIn corporate page', 'Milkround', 'Other', 'SEO London', 'Viadeo', 'Xing'],
  'Career Websites': ['Starr Careers Site'] };
const page = (marked) => `<div data-automation-id="progressBarActiveStep"><label>step 1 of 2</label><label>My Information</label></div>
<div data-automation-id="formField-source"><label for=source>How Did You Hear About Us?*</label>
 <div data-automation-id=multiSelectContainer><div data-automation-id=multiselectInputContainer><input id=source placeholder=Search aria-required=true data-uxi-widget-type=selectinput></div>
 <ul id=selected role=listbox data-automation-id=selectedItemList></ul></div></div>
<div id=options role=listbox hidden></div>
<button data-automation-id=pageFooterNextButton onclick="if (selected.textContent.trim()) location.href='/review'">Save and Continue</button>
<script>
const TOP = ${JSON.stringify(TOP)}, KIDS = ${JSON.stringify(KIDS)}, MARKED = ${marked};
const row = (label, charm) => '<div role=option data-automation-id=menuItem aria-label="'+label+' not checked"><div data-automation-id=promptLeafNode data-uxi-widget-type=multiselectlistitem '+(MARKED ? 'data-uxi-multiselectlistitem-hassidecharm="'+charm+'"' : '')+'>'+(charm?'':'<input type=radio aria-checked=false data-automation-id=radioBtn tabindex=-1>')+'<div data-automation-id=promptOption data-automation-label="'+label+'">'+label+'</div>'+(charm?'<div><span><svg width=24 height=24></svg></span></div>':'')+'</div></div>';
function list(labels, top) {
  options.hidden = false;
  options.innerHTML = labels.map(l => row(l, top && !!KIDS[l])).join('');
  [...options.children].forEach((o, i) => o.onclick = () => {
    const l = labels[i];
    if (top && KIDS[l]) return list(KIDS[l], false);
    if (top) return; // a category with no children is never a pick here
    selected.innerHTML = '<li role=option data-automation-id=selectedItem>' + l + '</li>'; options.hidden = true;
  });
}
const search = (q) => { const all = Object.values(KIDS).flat(); list(q ? all.filter(x => x.toLowerCase().includes(q.toLowerCase())) : TOP, !q); };
source.onclick = () => search(source.value.trim());
source.oninput = () => { if (!source.value.trim()) search(''); }; // a cleared search shows the whole list again
source.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); search(source.value.trim()); } if (e.key === 'Escape') options.hidden = true; };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') options.hidden = true; });
</script>`;
async function run({ saved = null, marked = true, agent = null } = {}) {
  const browser = await chromium.launch({ headless: true });
  try {
    const tab = await browser.newPage();
    let submitted = 0;
    await tab.exposeFunction('recordSubmission', () => { submitted++; });
    await tab.route('http://test.local/**', (r) => r.fulfill({ contentType: 'text/html', body: r.request().url().endsWith('/review')
      ? '<div data-automation-id="progressBarActiveStep"><label>step 2 of 2</label><label>Review</label></div><button onclick="recordSubmission()">Submit</button>' : page(marked) }));
    const bank = M.seedBank().entries;
    if (saved) bank.how_heard.answer = saved;
    const r = await fillApplication(tab, { url: 'http://test.local/form', bank, agent });
    assert.equal(submitted, 0);
    return { r };
  } finally { await browser.close(); }
}

test('Starr: a category marked only by its side arrow is opened, and Indeed is chosen inside Job Sites', async () => {
  for (const saved of [null, 'Job Board', 'Company Website']) {
    const { r } = await run({ saved });
    assert.equal(r.status, 'ready', `${saved}: ${r.reason}`);
    assert.equal(r.pages[0].fields.find((f) => /hear/i.test(f.question)).answer, 'Indeed', String(saved));
  }
});

test('a field the field agent settles no longer blocks Next', async () => {
  // No category marker at all: the first fill leaves the field empty and the agent's own order walk settles it.
  const { r } = await run({ saved: 'Job Board', marked: false, agent: async () => ({ steps: [], reason: 'stop' }) });
  assert.equal(r.status, 'ready', r.reason);
  const settled = r.pages[0].fields.find((f) => /hear/i.test(f.question) && f.source === 'ai-agent');
  assert.equal(settled?.answer, 'Indeed');
});
