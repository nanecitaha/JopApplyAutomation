// Acceptance tests for work item 20261203-workday-signup-understand-box (work/20261203-workday-signup-understand-box/spec.md).
//
// The bug (live Workday run, 2026-12-03): a sign-up form had a box labeled only "I understand" under the site's
// data-use notice. The account creator didn't recognise the label, the AI declined, the box was not marked required,
// so the creator skipped it, clicked Create Account, and the site answered "Error: Please check the box to continue".
//
// These are generic local sign-up forms on localhost, built like the ones in signup.test.js (no saved Workday page,
// no real site, no real account). Their shape follows the run's own sign-up record: the notice paragraphs sit above
// the box's own wrapper, the real box is invisible under a drawn one, the label is only "I understand", the box is not
// marked required, and the site's own script refuses the click with the error under the box (the page stays, with the
// typed email and passwords, as the live page did). Every Create Account click is counted by a beacon the page sends.
//
// The `repair` option stands in for the paid AI recovery service (it cannot be reached in a test). It answers "No"
// for the checkbox, as the live run's AI did, so the tests show what the creator does by itself.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createAccount } from '../src/signup.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REFUSAL = 'Error: Please check the box to continue';

const posts = {};  // route -> form bodies the site accepted (a POST only happens when the page lets the form through)
const clicks = {}; // route -> Create Account clicks the page saw
const page = (body) => `<!doctype html><meta charset=utf-8><title>Mock</title>${body}`;

// The data-use notice, written like the live one but for a made-up company.
const DATA_USE_NOTICE = `<p>By creating an account I understand that Example Co will use my data for the purposes of application for employment.</p>
  <p>We will use the personal information we collect about you to:</p>
  <ul><li>Assess your skills, qualifications, and suitability for the role.</li><li>Communicate with you about the recruitment process.</li>
  <li>Keep records related to our hiring processes.</li><li>Comply with legal or regulatory requirements.</li></ul>
  <button type=button>Read More</button>`;
const MARKETING_NOTICE = '<p>By ticking this box I understand that Example Co will send me marketing emails, newsletters and job alerts about new openings.</p>';
const SMS_NOTICE = '<p>By ticking this box I understand that Example Co will send me text messages (SMS) with job alerts.</p>';

// A box drawn the way the live page draws it: the notice above, then several wrappers, the real box invisible under a
// drawn square, and a short label. Not marked required.
const drawnBox = (name, label, notice = '') => `<div class=section>
  <div class=notice>${notice}</div>
  <div class=field><div class=row><div class=control>
    <div class=box style="position:relative;display:inline-block;width:18px;height:18px">
      <input type=checkbox id=${name} name=${name} style="position:absolute;left:0;top:0;margin:0;width:18px;height:18px;opacity:0">
      <div class=drawn style="position:absolute;left:0;top:0;width:16px;height:16px;border:1px solid #333;pointer-events:none"></div>
    </div>
    <label for=${name}>${label}</label>
  </div></div></div>
</div>`;

// The site's own check on Create Account: it refuses while the box `box` is empty (or always, for a broken site),
// marks the box invalid and shows the error under it, and sends nothing. Otherwise the form is posted.
const guard = (route, box, { always = false } = {}) => `<script>
document.querySelector('form').addEventListener('submit', (e) => {
  navigator.sendBeacon('/click${route}');
  const b = document.querySelector('input[name="${box}"]');
  if (${always} || !b.checked) {
    e.preventDefault();
    b.setAttribute('aria-invalid', 'true');
    document.getElementById('err-${box}')?.remove();
    const err = document.createElement('div');
    err.id = 'err-${box}'; err.setAttribute('role', 'alert'); err.textContent = '${REFUSAL}';
    b.closest('.field').appendChild(err);
  }
});
</script>`;

const signupForm = (route, boxes, script = '') => page(`<h1>Create Account</h1><form method=post action=${route}>
  <p>Password Requirements: A minimum of 8 characters</p>
  <label for=e>Email Address*</label><input id=e name=email type=email required>
  <label for=p>Password*</label><input id=p name=password type=password required>
  <label for=p2>Verify New Password*</label><input id=p2 name=password2 type=password required>
  ${boxes}
  <button type=submit>Create Account</button></form>${script}`);

const ROUTES = {
  // AC-1, AC-2: the live form's shape. The site needs the box.
  '/understand': signupForm('/understand', drawnBox('understand', 'I understand', DATA_USE_NOTICE), guard('/understand', 'understand')),
  // AC-3: a privacy "I understand" box the site needs, and a marketing "I understand" box it doesn't.
  '/two-understand': signupForm('/two-understand',
    drawnBox('privacy', 'I understand', DATA_USE_NOTICE) + drawnBox('news', 'I understand', MARKETING_NOTICE), guard('/two-understand', 'privacy')),
  // AC-3: only the marketing "I understand" box, which the site doesn't need.
  '/marketing-understand': signupForm('/marketing-understand', drawnBox('news', 'I understand', MARKETING_NOTICE)),
  // AC-4, AC-7: a label on none of the fixed lists, the data-use notice above it, and the site needs the box.
  '/unclear': signupForm('/unclear', drawnBox('ok', 'Yes', DATA_USE_NOTICE), guard('/unclear', 'ok')),
  // AC-5: the site demands a box that must never be ticked.
  '/refuse-alerts': signupForm('/refuse-alerts', drawnBox('alerts', 'Send me job alerts and marketing emails', '<p>Stay in touch with Example Co.</p>'), guard('/refuse-alerts', 'alerts')),
  '/refuse-license': signupForm('/refuse-license', drawnBox('license', 'I have a professional license', '<p>Tell us about your qualifications.</p>'), guard('/refuse-license', 'license')),
  '/refuse-sms': signupForm('/refuse-sms', drawnBox('sms', 'I understand', SMS_NOTICE), guard('/refuse-sms', 'sms')),
  // AC-6: a site that refuses with "Please check the box" every time, ticked or not.
  '/always-refuse': signupForm('/always-refuse', drawnBox('ok', 'Yes', DATA_USE_NOTICE), guard('/always-refuse', 'ok', { always: true })),
};

let server, base, browser;
before(async () => {
  server = createServer((req, res) => {
    const route = req.url.split('?')[0];
    if (req.method === 'POST' && route.startsWith('/click/')) {
      const r = route.slice('/click'.length);
      clicks[r] = (clicks[r] || 0) + 1;
      req.resume();
      return res.end();
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (req.method !== 'POST') return res.end(ROUTES[route] || 'not found');
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      (posts[route] = posts[route] || []).push(new URLSearchParams(body));
      res.end(page('<h1>Account created</h1><p>You are signed in.</p><a href=/x>Sign out</a>'));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); server?.close(); });

// Stands in for the paid AI recovery service: records each question and declines, as the live run's AI did.
const decliningAi = () => {
  const calls = [];
  const repair = async (field) => { calls.push(field); return { action: 'set', value: 'No' }; };
  return { calls, repair };
};

// Runs the account creator on one form. Returns its result, its log lines, and the boxes still on the page at the end
// (name -> ticked; empty once the site has moved on to "Account created").
const run = async (route, opts = {}) => {
  for (const store of [posts, clicks]) delete store[route];
  const lines = [];
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  try {
    const result = await createAccount(p, { url: base + route, email: 'testy@example.com', password: 'Test-Only-Pa55!', log: (l) => lines.push(l), ...opts });
    await new Promise((r) => setTimeout(r, 300)); // let the last click's beacon arrive
    const boxes = await p.evaluate(() => Object.fromEntries([...document.querySelectorAll('input[type=checkbox]')].map((b) => [b.name, b.checked]))).catch(() => ({}));
    return { result, lines, boxes, posts: posts[route] || [], clicks: clicks[route] || 0 };
  } finally {
    await ctx.close();
  }
};

const CREATED = ['verified', 'created'];

test('test_ac1_i_understand_box_under_a_data_use_notice_is_ticked_without_the_ai', async () => {
  const ai = decliningAi();
  const r = await run('/understand', { acceptTerms: true, repair: ai.repair });
  assert.ok(CREATED.includes(r.result.status), `the account was not created: ${r.result.status}: ${r.result.reason}`);
  assert.equal(ai.calls.length, 0, `the AI was asked about the box: ${JSON.stringify(ai.calls.map((c) => c.question))}`);
  assert.equal(r.posts.length, 1, 'the site did not receive the sign-up');
  assert.equal(r.posts[0].get('understand'), 'on', 'the "I understand" box was not ticked when the form was sent');
  assert.equal(r.clicks, 1, 'Create Account should be clicked once, with the box already ticked');
  assert.ok(r.lines.some((l) => l.includes('Accepting the terms box "I understand"')), `no "Accepting the terms box" line in the log: ${JSON.stringify(r.lines)}`);
});

test('test_ac2_with_accepting_terms_off_the_box_stays_unticked_and_the_job_stops_naming_it', async () => {
  const ai = decliningAi();
  const r = await run('/understand', { acceptTerms: false, repair: ai.repair });
  assert.equal(r.result.status, 'needs_human', `${r.result.status}: ${r.result.reason}`);
  assert.match(r.result.reason, /"I understand"/, `the message does not name the box: ${r.result.reason}`);
  assert.equal(r.posts.length, 0, 'the sign-up went through');
  assert.equal(r.boxes.understand, false, 'the box was ticked with accepting terms off');
  assert.ok(r.clicks <= 1, `Create Account was clicked ${r.clicks} times`);
});

test('test_ac3_an_i_understand_box_under_marketing_text_is_never_ticked', async () => {
  // Beside a privacy "I understand" box the site needs: only the privacy one is ticked.
  const both = await run('/two-understand', { acceptTerms: true, repair: decliningAi().repair });
  assert.ok(CREATED.includes(both.result.status), `the account was not created: ${both.result.status}: ${both.result.reason}`);
  assert.equal(both.posts.length, 1, 'the site did not receive the sign-up');
  assert.equal(both.posts[0].get('privacy'), 'on', 'the privacy "I understand" box was not ticked');
  assert.equal(both.posts[0].get('news'), null, 'the marketing "I understand" box was ticked');
  // On its own, and the site doesn't need it: still never ticked.
  const alone = await run('/marketing-understand', { acceptTerms: true, repair: decliningAi().repair });
  assert.ok(CREATED.includes(alone.result.status), `${alone.result.status}: ${alone.result.reason}`);
  assert.equal(alone.posts.length, 1);
  assert.equal(alone.posts[0].get('news'), null, 'the marketing "I understand" box was ticked');
});

test('test_ac4_after_a_check_the_box_refusal_a_data_use_box_is_ticked_and_create_account_clicked_once_more', async () => {
  const ai = decliningAi();
  const r = await run('/unclear', { acceptTerms: true, repair: ai.repair });
  assert.ok(CREATED.includes(r.result.status), `the account was not created: ${r.result.status}: ${r.result.reason}`);
  assert.equal(r.clicks, 2, `Create Account should be clicked exactly twice, was clicked ${r.clicks} times`);
  assert.equal(r.posts.length, 1, 'the site did not receive the sign-up');
  assert.equal(r.posts[0].get('ok'), 'on', 'the box the error pointed at was not ticked');
});

test('test_ac5_a_marketing_alerts_texts_or_personal_box_the_site_demands_stays_unticked_and_the_job_stops_naming_it', async () => {
  for (const [route, name, label] of [
    ['/refuse-alerts', 'alerts', 'Send me job alerts and marketing emails'],
    ['/refuse-license', 'license', 'I have a professional license'],
    ['/refuse-sms', 'sms', 'I understand'],
  ]) {
    const r = await run(route, { acceptTerms: true, repair: decliningAi().repair });
    assert.equal(r.result.status, 'needs_human', `${route}: ${r.result.status}: ${r.result.reason}`);
    assert.ok(r.result.reason.includes(`"${label}"`), `${route}: the message does not name the box "${label}": ${r.result.reason}`);
    assert.equal(r.boxes[name], false, `${route}: the box "${label}" was ticked`);
    assert.equal(r.clicks, 1, `${route}: Create Account should be clicked only once, was clicked ${r.clicks} times`);
    assert.equal(r.posts.length, 0, `${route}: the sign-up went through`);
  }
});

test('test_ac6_a_site_that_keeps_refusing_gets_at_most_two_clicks_and_the_job_stops_naming_the_box', async () => {
  const r = await run('/always-refuse', { acceptTerms: true, repair: decliningAi().repair });
  assert.equal(r.result.status, 'needs_human', `${r.result.status}: ${r.result.reason}`);
  assert.match(r.result.reason, /"Yes"/, `the message does not name the box: ${r.result.reason}`);
  assert.ok(r.clicks >= 1 && r.clicks <= 2, `Create Account was clicked ${r.clicks} times`);
});

test('test_ac7_the_ai_checkbox_question_is_unchanged', async () => {
  const ai = decliningAi();
  await run('/unclear', { acceptTerms: true, repair: ai.repair });
  assert.ok(ai.calls.length >= 1, 'the AI was not asked about the unclear box');
  const { question, constraints, ...rest } = ai.calls[0];
  assert.deepEqual(rest, {
    kind: 'checkbox', value: '',
    original: 'Accept terms and privacy policy only. Do not opt into marketing or attest personal facts.',
    error: 'Unchecked checkbox prevents account creation.', options: ['Yes', 'No'], history: [],
  });
  assert.match(question, /Yes/);
  assert.deepEqual(Object.keys(constraints), ['context']);
  const json = JSON.stringify(ai.calls);
  assert.ok(!json.includes('Test-Only-Pa55!') && !json.includes('testy@example.com'), 'the password or email went to the AI');
  // The server's checkbox instruction is not edited.
  const diff = execFileSync('git', ['diff', 'main', '--', 'server/'], { cwd: REPO, encoding: 'utf8' });
  assert.equal(diff, '', 'server/ differs from main');
});

test('test_ac8_the_extension_copy_is_identical', () => {
  const node = readFileSync(join(REPO, 'accounts', 'src', 'signup.js'), 'utf8');
  const extension = readFileSync(join(REPO, 'filler', 'workday', 'accounts', 'signup.js'), 'utf8');
  assert.ok(node === extension, 'accounts/src/signup.js and filler/workday/accounts/signup.js differ: run node filler/workday/sync-engine.mjs');
});

test('test_ac11_readme_and_site_accounts_doc_describe_the_i_understand_rule_and_the_one_retry', () => {
  for (const file of ['README.md', join('docs', 'site-accounts.md')]) {
    const text = readFileSync(join(REPO, file), 'utf8');
    assert.ok(/I understand/.test(text), `${file} does not mention the "I understand" boxes`);
    assert.ok(/check the box/i.test(text), `${file} does not describe the retry after a "check the box" refusal`);
    assert.ok(/never[^.]*marketing/i.test(text), `${file} no longer says marketing boxes are never ticked`);
    assert.ok(/job alerts/i.test(text), `${file} does not say job-alert boxes are never ticked`);
    assert.ok(/text messages/i.test(text), `${file} does not say text-message boxes are never ticked`);
  }
});
