import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { M } from '../src/answers.js';
import { fillApplication } from '../src/engine.js';

const active = (step, label) => `<div data-automation-id="progressBarActiveStep"><label>step ${step} of 2</label><label>${label}</label></div>`;

async function exercise(body, entries, check) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    let submitted = 0;
    await page.exposeFunction('recordSubmission', () => { submitted++; });
    await page.route('http://test.local/**', route => route.fulfill({ contentType: 'text/html',
      body: route.request().url().endsWith('/review')
        ? active(2, 'Review') + '<button onclick="recordSubmission()">Submit</button>'
        : active(1, 'My Information') + body }));
    const bank = M.seedBank().entries;
    for (const [key, value] of Object.entries(entries)) bank[key].answer = value;
    const result = await fillApplication(page, { url: 'http://test.local/form', bank });
    assert.equal(result.status, 'ready', result.reason);
    assert.equal(submitted, 0);
    check(result.pages[0].fields);
  } finally {
    await browser.close();
  }
}

test('search dropdown confirms an apparent leaf that redraws as a same-label radio choice', async () => {
  await exercise(`
    <label for=source>How Did You Hear About Us? *</label>
    <div data-automation-id=multiSelectContainer>
      <div data-automation-id=multiselectInputContainer><input id=source aria-required=true data-uxi-widget-type=selectinput></div>
      <ul id=selected role=listbox data-automation-id=selectedItemList></ul>
    </div>
    <div id=options role=listbox hidden></div>
    <button onclick="if (selected.textContent === 'Job Board') location.href='/review'">Next</button>
    <script>
      const show = () => {
        options.hidden = false;
        options.innerHTML = '<div role=option data-automation-id=menuItem><div data-automation-id=promptLeafNode><span data-automation-id=promptOption>Job Board</span></div></div>';
        options.firstChild.onclick = () => {
          options.hidden = true;
          setTimeout(() => {
            options.hidden = false;
            options.innerHTML = '<div role=option data-automation-id=menuItem><div data-automation-id=promptLeafNode><input type=radio data-automation-id=radioBtn><span data-automation-id=promptOption>Job Board</span></div></div>';
            options.querySelector('input').onclick = () => {
              selected.innerHTML = '<li role=option data-automation-id=selectedItem>Job Board</li>';
              options.hidden = true;
            };
          }, 600);
        };
      };
      source.onclick = show;
      source.oninput = show;
      source.onkeydown = event => { if (event.key === 'Escape') options.hidden = true; };
      document.onkeydown = event => { if (event.key === 'Escape') options.hidden = true; };
    </script>`, { how_heard: 'Other Job Board' }, fields => {
    assert.equal(fields.find(field => field.question === 'How Did You Hear About Us?').answer, 'Job Board');
  });
});

test('a phone widget with its own calling code accepts only the saved national digits', async () => {
  await exercise(`
    <label for="phone--calling-code">Country Phone Code</label>
    <div data-automation-id=multiSelectContainer>
      <div data-automation-id=multiselectInputContainer><input id="phone--calling-code" data-uxi-widget-type=selectinput></div>
      <ul role=listbox data-automation-id=selectedItemList><li role=option data-automation-id=selectedItem>United Kingdom (+44)</li></ul>
    </div>
    <label for="phone--number">Phone Number *</label>
    <input id="phone--number" required aria-describedby=error pattern="[0-9]{10}">
    <p id=error role=alert></p>
    <button onclick="if (number.validity.valid) location.href='/review'">Next</button>
    <script>
      const number = document.getElementById('phone--number');
      number.onblur = () => {
        const valid = number.validity.valid && number.value === '7700900123';
        number.setAttribute('aria-invalid', String(!valid));
        error.textContent = valid ? '' : 'Enter a valid format for Phone Number.';
      };
    </script>`, { phone: '+44 7700 900123' }, fields => {
    assert.equal(fields.find(field => field.question === 'Phone Number').status, 'filled');
  });
});
