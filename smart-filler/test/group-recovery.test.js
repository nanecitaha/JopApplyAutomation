import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { fillApplication } from '../src/engine.js';
test('a group with no saved personal answer is not sent to AI to invent one', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage(); let calls = 0;
    await page.route('http://test.local/**', r => r.fulfill({ contentType: 'text/html', body: `<h2>Questions</h2>
      <fieldset><legend>Unknown personal declaration *</legend><label><input type=checkbox required>Choice A</label><label><input type=checkbox>Choice B</label></fieldset><button>Submit</button>` }));
    const r = await fillApplication(page, { url:'http://test.local/form', bank:{}, repair:async()=>{calls++;return {action:'set',value:'Choice A'};} });
    assert.equal(r.status,'needs_human'); assert.equal(calls,0);
    assert.equal(await page.locator('input:checked').count(),0);
  } finally { await browser.close(); }
});
