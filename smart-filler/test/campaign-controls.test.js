import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { fillApplication } from '../src/engine.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readPage } from '../src/page.js';
import { bankAnswer, isConsent, M } from '../src/answers.js';

test('application labels, radio names, file purposes and searchable choices remain distinct', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <li class="application-question">
        <div class="application-label">Are you authorized to work? ✱</div>
        <div><label>Yes<input type=radio name=auth required></label><label>No<input type=radio name=auth required></label></div>
      </li>
      <p>Do you consent to text communications via SMS? *</p>
      <form id=sms-group><input type=hidden name=contains><fieldset><legend></legend><label>Yes<div aria-labelledby=yes><input id=yes type=radio name=sms-group></div></label><label>No<div aria-labelledby=no><input id=no type=radio name=sms-group></div></label></fieldset></form>
      <label><div class=application-label>Gender</div><div><select><option>Select ...</option><option>Decline to self-identify</option></select></div></label>
      <label for=country>Country *</label><div class=select__value-container><span class=select__single-value><div class="iti__flag iti__us"></div>+1</span><input role=combobox id=country style="width:2px;opacity:0"></div>
      <div class=file-upload><span>Cover Letter</span><label for=cover_letter>Attach</label><input type=file id=cover_letter></div>
    `);
    const fields = (await page.evaluate(readPage)).fields;
    assert.equal(fields.filter(field => field.kind === 'radio').length, 2);
    assert.equal(fields.find(field => field.kind === 'radio').question, 'Are you authorized to work?');
    assert.deepEqual(fields.find(field => field.kind === 'radio').options, ['Yes', 'No']);
    const sms = fields.find(field => field.question === 'Do you consent to text communications via SMS?');
    assert(sms);
    assert(sms.required);
    assert(!isConsent(sms));
    assert.equal(fields.find(field => field.kind === 'select').question, 'Gender');
    assert.equal(fields.find(field => field.kind === 'select').value, '');
    assert.equal(fields.find(field => field.kind === 'listbox').value, 'United States');
    assert.equal(fields.find(field => field.kind === 'file').question, 'Cover Letter');
    const bank = M.seedBank().entries;
    bank.zip.answer = '90000';
    bank.zip.aliases = ['zip code'];
    assert.equal(bankAnswer({ question: 'Zipcode', kind: 'text' }, bank).answer, '90000');
    assert(isConsent({ question: '(Required) Allow us to process your personal information.' }));
  } finally {
    await browser.close();
  }
});


test('an autocomplete selection is verified after the site expands the location', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('http://test.local/**', route => route.fulfill({ contentType: 'text/html', body: `
      <h2>Review</h2><label>Current location<input id=location></label>
      <div class=dropdown-results style="display:none"></div><button>Submit</button>
      <script>
        const list = document.querySelector('.dropdown-results');
        document.getElementById('location').onkeyup = () => {
          list.style.display = 'block';
          list.innerHTML = '<div>Example City, CA, USA</div>';
          list.firstChild.onclick = () => { document.getElementById('location').value = 'Example City, CA, USA'; list.style.display='none'; };
        };
      </script>` }));
    const bank = { location: { id:'location', q:'Current location', aliases:['current location'], answer:'Example City, CA' } };
    const result = await fillApplication(page, { url:'http://test.local/form', bank });
    assert.equal(result.status, 'ready', result.reason);
    assert.equal(await page.locator('#location').inputValue(), 'Example City, CA, USA');
  } finally {
    await browser.close();
  }
});

test('upload verification stays with the original upload box after its input is removed', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('http://test.local/**', route => route.fulfill({contentType:'text/html',body:`
      <h2>Review</h2><div class=file-upload><label for=resume>Resume</label><input id=resume type=file onchange="const name=this.files[0].name;this.replaceWith(Object.assign(document.createElement('span'),{textContent:name}))"></div>
      <button>Submit</button>`}));
    const dir = mkdtempSync(join(tmpdir(),'sf-campaign-upload-'));
    const resume = join(dir,'synthetic.pdf');
    writeFileSync(resume,'synthetic test file');
    const result = await fillApplication(page, { url:'http://test.local/form', resume });
    assert.equal(result.status,'ready',result.reason);
    assert(result.pages[0].fields.some(field=>field.source==='resume' && field.status==='filled'));
  } finally {
    await browser.close();
  }
});

test('a query-only navigation change does not count as a completed application step', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('http://test.local/**', route => route.fulfill({ contentType: 'text/html', body: `
      <h2>Application Questions</h2><label>Example<input value=retained></label>
      <button onclick="history.pushState({}, '', '?attempt=' + Date.now())">Continue To Application</button>` }));
    const result = await fillApplication(page, { url: 'http://test.local/form', maxPages: 5 });
    assert.equal(result.status, 'needs_human');
    assert.match(result.reason, /Next did not move on/);
    assert(result.pages.length <= 3);
  } finally {
    await browser.close();
  }
});

test('radio verification survives fresh element IDs after a framework redraw', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('http://test.local/**', route => route.fulfill({ contentType:'text/html',body:`
      <h2>Review</h2><fieldset id=choices><legend>Available for remote work? *</legend>
      <label for=yes>Yes</label><input id=yes type=radio name=availability>
      <label for=no>No</label><input id=no type=radio name=availability></fieldset><button>Submit</button>
      <script>
        let redrawn = false;
        document.addEventListener('change', event => {
          if (redrawn || event.target.type !== 'radio') return;
          redrawn = true;
          const old = document.getElementById('choices');
          const copy = old.cloneNode(true);
          copy.querySelectorAll('input').forEach(input => {
            copy.querySelector('label[for="'+input.id+'"]').htmlFor = 'new-' + input.id;
            input.id = 'new-' + input.id;
          });
          old.replaceWith(copy);
        });
      </script>` }));
    const bank = { availability:{id:'availability',q:'Available for remote work?',aliases:['available for remote work'],answer:'Yes'} };
    const result = await fillApplication(page,{url:'http://test.local/form',bank});
    assert.equal(result.status,'ready',result.reason);
    assert(await page.locator('#new-yes').isChecked());
  } finally {
    await browser.close();
  }
});
