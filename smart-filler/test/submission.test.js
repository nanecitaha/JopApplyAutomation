import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { fillApplication, signInWith } from '../src/engine.js';

for (const submit of [false, true]) test(`recovery cannot click a Next button that becomes Submit, submit=${submit}`, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage(); let sent = 0;
    await page.exposeFunction('recordSubmit', () => { sent++; });
    await page.route('http://test.local/**', r => r.fulfill({ contentType: 'text/html', body: `<h2>Application Questions</h2>
      <label for=v>Amount</label><input id=v value=123 aria-describedby=err oninput="if(window.attempt){document.querySelector('button').textContent='Submit';this.removeAttribute('aria-invalid');err.textContent=''}"><p id=err role=alert></p>
      <button data-automation-id=pageFooterNextButton onclick="if(this.textContent==='Submit'){recordSubmit();document.body.innerHTML='Application submitted'}else{window.attempt=true;v.setAttribute('aria-invalid','true');err.textContent='Invalid value'}">Next</button>` }));
    // The repair adapts a saved answer (step 4: a repair never invents one); this test is about the button changing.
    const bank = { t_amount: { id: 't_amount', q: 'Amount', aliases: ['amount'], notAliases: [], answer: '456', hints: [], verify: false, options: [], uses: 1 } };
    const result = await fillApplication(page, { url: 'http://test.local/form', submit, bank,
      repair: async (p) => ({ action: 'set', target: p.target, value: '456' }) });
    assert.equal(sent, submit ? 1 : 0);
    assert.equal(result.status, submit ? 'submitted' : 'ready', result.reason);
  } finally { await browser.close(); }
});

test('authorized submit still refuses a review page with an invalid optional field', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage(); let sent = 0;
    await page.exposeFunction('recordSubmit', () => { sent++; });
    await page.route('http://test.local/**', r => r.fulfill({ contentType: 'text/html', body: '<h2>Review</h2><label for=v>Amount</label><input id=v value=123 aria-invalid=true><button onclick=recordSubmit()>Submit</button>' }));
    const result = await fillApplication(page, { url: 'http://test.local/form', submit: true });
    assert.equal(sent, 0); assert.equal(result.status, 'needs_human');
  } finally { await browser.close(); }
});

test('implicit form submission while filling is blocked in manual mode', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage(); let sent = 0;
    await page.exposeFunction('recordSubmit', () => { sent++; });
    await page.route('http://test.local/**', r => r.fulfill({ contentType: 'text/html', body: `<h2>Review</h2>
      <form onsubmit="event.preventDefault();recordSubmit()"><label for=v>Phone Number</label>
      <input id=v oninput="this.form.requestSubmit()"><button type=submit>Submit</button></form>` }));
    const { M } = await import('../src/answers.js');
    const bank = M.seedBank().entries; bank.phone.answer = '5555550123';
    const result = await fillApplication(page, { url: 'http://test.local/form', bank });
    assert.equal(result.status, 'ready', result.reason); assert.equal(sent, 0);
  } finally { await browser.close(); }
});


test('a native Workday sign-in can submit while the application stays in review', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    let sent = 0;
    await page.exposeFunction('recordSubmit', () => { sent++; });
    await page.route('http://test.local/**', (route) => route.fulfill({ contentType: 'text/html', body:
      route.request().url().endsWith('/review')
        ? '<div data-automation-id="progressBarActiveStep"><label>step 3 of 3</label><label>Review</label></div><button onclick="recordSubmit()">Submit</button>'
        : `<div data-automation-id="progressBarActiveStep"><label>step 1 of 3</label><label>My Information</label></div>
          <label>First Name<input value="Test"></label>
          <button onclick="document.querySelector('template').replaceWith(document.querySelector('template').content); this.remove(); history.pushState({}, '', '/login')">Next</button>
          <template><h2>Sign In</h2><form onsubmit="event.preventDefault();location.href='/review'">
          <label>Email <input type="email"></label><label>Password <input type="password"></label>
          <button type="submit" data-automation-id="signInSubmitButton">Sign In</button></form></template>` }));
    const result = await fillApplication(page, { url: 'http://test.local/start',
      signIn: (page, state) => signInWith(page, state, 'test@example.test', 'test-only') });
    assert.equal(result.status, 'ready', result.reason);
    assert.equal(sent, 0);
  } finally { await browser.close(); }
});

// CVS (Nov 12): Workday's newer Create Account is a real <form> sent by its hidden submit button, behind a see-through
// "click_filter" layer. The fill-only guard cancelled that submit, so the site never saw the sign-up.
test('a Workday Create Account form behind its click layer is sent, while the application stays in review', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    let created = 0, sent = 0;
    await page.exposeFunction('recordCreate', () => { created++; });
    await page.exposeFunction('recordSubmit', () => { sent++; });
    await page.route('http://test.local/**', (route) => route.fulfill({ contentType: 'text/html', body:
      route.request().url().endsWith('/review')
        ? '<div data-automation-id="progressBarActiveStep"><label>step 3 of 3</label><label>Review</label></div><button onclick="recordSubmit()">Submit</button>'
        : `<div data-automation-id="progressBarActiveStep"><label>step 1 of 3</label><label>My Information</label></div>
          <label>First Name<input value="Test"></label>
          <button onclick="document.querySelector('template').replaceWith(document.querySelector('template').content); this.remove()">Next</button>
          <template><h3>Create Account</h3><form onsubmit="event.preventDefault(); recordCreate(); location.href='/review'">
          <label>Email Address <input type="text" data-automation-id="email"></label>
          <label>Password <input type="password" data-automation-id="password"></label>
          <label>Verify New Password <input type="password" data-automation-id="verifyPassword"></label>
          <div data-automation-id="noCaptchaWrapper" style="position:relative">
            <div role="button" aria-label="Create Account" data-automation-id="click_filter" style="position:absolute;inset:0"
              onclick="this.nextElementSibling.click()"></div>
            <button type="submit" data-automation-id="createAccountSubmitButton" aria-hidden="true" tabindex="-2">Create Account</button>
          </div></form></template>` }));
    const signIn = async (page) => {
      await page.fill('[data-automation-id="email"]', 'test@example.test');
      await page.fill('[data-automation-id="password"]', 'Test-only-1');
      await page.fill('[data-automation-id="verifyPassword"]', 'Test-only-1');
      await page.click('[data-automation-id="click_filter"]');
      await page.waitForURL('**/review', { timeout: 5000 }).catch(() => {});
      return { ok: true };
    };
    const result = await fillApplication(page, { url: 'http://test.local/start', signIn });
    assert.equal(created, 1, 'the Create Account form reached the site');
    assert.equal(result.status, 'ready', result.reason);
    assert.equal(sent, 0);
  } finally { await browser.close(); }
});
