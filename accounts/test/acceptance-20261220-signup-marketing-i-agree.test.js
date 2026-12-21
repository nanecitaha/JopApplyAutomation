// Acceptance tests for work item 20261220-signup-marketing-i-agree (work/20261220-signup-marketing-i-agree/spec.md).
//
// The bug (bug hunt, 2026-12-20): a sign-up form had one optional box labelled only "I Agree", under a sentence that
// opts in to company information, surveys and job opportunities. The account creator judged the box by its label alone
// and ticked it, which signed the owner up for marketing email. Marketing boxes are never ticked (README).
//
// These are generic local sign-up forms on localhost, like the ones in signup.test.js: no saved or imitated Workday
// page, no real site, no real account. The real account creator drives a real browser, and the tests read what the
// "site" received. No AI is involved: `repair` is not passed, and nothing stands in for it.
// AC-3 (the existing accounts tests still pass) is `cd accounts && npm test`; it has no test of its own here.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { createAccount } from '../src/signup.js';

const page = (body) => `<!doctype html><meta charset=utf-8><title>Example Co careers</title>${body}`;
const REFUSAL = 'Error: Please check the box to continue';

// The sentence from the bug report, with the company's name replaced as in AC-1.
const OPT_IN = '<p>By ticking this box, I agree to receive information (including feedback surveys) about the company and new job opportunities.</p>';
const PRIVACY = '<p>Candidate Privacy Policy - <a href="/privacy-policy">https://careers.example.com/privacy</a></p>';

// The text and its box together in one section.
const section = (name, label, text, attrs = '') => `<div class=section>${text}
  <div class=field><input type=checkbox id=${name} name=${name} ${attrs}><label for=${name}>${label}</label></div></div>`;
// The text directly in the form, and the box several wrappers deep with only its label beside it (the layout in
// signup-notice-in-form.test.js).
const deep = (name, label, text) => `${text}<div><div><div><div class=field><div><div>
  <input type=checkbox id=${name} name=${name}><label for=${name}>${label}</label></div></div></div></div></div></div>`;

const signupForm = (route, boxes, script = '') => page(`<h1>Create Account</h1><form method=post action="${route}">
  <label for=e>Email Address*</label><input id=e name=email type=email required>
  <label for=p>Password*</label><input id=p name=password type=password required>
  <label for=p2>Verify New Password*</label><input id=p2 name=password2 type=password required>
  ${boxes}
  <button type=submit>Create Account</button></form>${script}`);

// A site that needs the box but doesn't mark it required: it refuses Create Account and shows its error under the box.
const refuseWhileEmpty = (name) => `<script>
document.querySelector('form').addEventListener('submit', (e) => {
  const b = document.querySelector('input[name="${name}"]');
  if (b.checked) return;
  e.preventDefault();
  b.setAttribute('aria-invalid', 'true');
  if (document.getElementById('err')) return;
  const err = document.createElement('div');
  err.id = 'err'; err.setAttribute('role', 'alert'); err.textContent = '${REFUSAL}';
  b.closest('.field').appendChild(err);
});
</script>`;

// Requirement 1: each kind of opt-in the spec names, under a short agree or accept label.
const OPT_INS = [
  ['I agree', 'I agree to receive information about Example Co.'],
  ['I agree', 'Example Co may send me feedback surveys.'],
  ['I agree', 'Example Co may contact me about new job opportunities.'],
  ['I agree', 'I would like to receive news and offers from Example Co.'],
  ['I agree', 'Example Co may send me marketing emails.'],
  ['I agree', 'Example Co may send me job alerts.'],
  ['I accept', 'Example Co may use my personal information to send me feedback surveys and new job opportunities.'],
];

const ROUTES = {
  '/opt-in': signupForm('/opt-in', section('box', 'I Agree', OPT_IN)),
  '/opt-in-deep': signupForm('/opt-in-deep', deep('box', 'I Agree', OPT_IN)),
  '/opt-in-required': signupForm('/opt-in-required', section('box', 'I Agree', OPT_IN, 'required')),
  '/opt-in-refused': signupForm('/opt-in-refused', section('box', 'I Agree', OPT_IN), refuseWhileEmpty('box')),
  '/privacy': signupForm('/privacy', section('box', 'I Agree', PRIVACY)),
  '/privacy-deep': signupForm('/privacy-deep', deep('box', 'I Agree', PRIVACY)),
  '/both': signupForm('/both', section('privacy', 'I Agree', PRIVACY) + section('news', 'I Agree', OPT_IN)),
  ...Object.fromEntries(OPT_INS.map(([label, text], i) => [`/kind-${i}`, signupForm(`/kind-${i}`, section('box', label, `<p>${text}</p>`))])),
};

const posts = {}; // route -> the forms the site received
let server, base, browser;
before(async () => {
  server = createServer((req, res) => {
    const route = req.url.split('?')[0];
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

const run = async (route) => {
  delete posts[route];
  const lines = [];
  const ctx = await browser.newContext();
  try {
    const result = await createAccount(await ctx.newPage(), { url: base + route, email: 'testy@example.com', password: 'Test-Only-Pa55!',
      acceptTerms: true, log: (l) => lines.push(l) });
    return { result, lines, posts: posts[route] || [] };
  } finally {
    await ctx.close();
  }
};

const assertCreated = (r, what) => {
  assert.ok(['verified', 'created'].includes(r.result.status), `${what}: the account was not created: ${r.result.status}: ${r.result.reason}`);
  assert.equal(r.posts.length, 1, `${what}: the site should receive the sign-up once`);
};
const assertLeft = (r, label, what) => {
  assertCreated(r, what);
  assert.equal(r.posts[0].get('box'), null, `${what}: the marketing box "${label}" was ticked when the form was sent`);
  assert.ok(r.lines.includes(`Left the box "${label}" unticked.`), `${what}: the log does not say the box was left: ${JSON.stringify(r.lines)}`);
};

// ---- AC-1 (requirements 1 and 2): the bug as reported ------------------------------------------------------------------

test('test_ac1_an_i_agree_box_under_a_marketing_opt_in_is_left_unticked_and_the_account_is_created', async () => {
  assertLeft(await run('/opt-in'), 'I Agree', 'text beside the box');
});

test('test_ac1_the_box_is_left_unticked_when_the_opt_in_text_sits_directly_in_the_form', async () => {
  assertLeft(await run('/opt-in-deep'), 'I Agree', 'text in the form');
});

test('test_ac1_each_kind_of_opt_in_leaves_a_short_agree_or_accept_box_unticked', async () => {
  const ticked = [];
  for (const [i, [label, text]] of OPT_INS.entries()) {
    const r = await run(`/kind-${i}`);
    assertCreated(r, text);
    if (r.posts[0].get('box') !== null) ticked.push(`"${label}" under "${text}"`);
  }
  assert.deepEqual(ticked, [], 'marketing boxes were ticked');
});

// Requirement 3: a marketing box the site marks required stops the sign-up.
test('test_ac1_a_required_i_agree_marketing_box_stops_the_sign_up_and_names_it', async () => {
  const r = await run('/opt-in-required');
  assert.equal(r.posts.length, 0, 'the sign-up was sent with the marketing box ticked');
  assert.equal(r.result.status, 'needs_human', r.result.reason);
  assert.equal(r.result.reason, 'The sign-up form requires the box "I Agree", and marketing or text-message boxes are never ticked.');
});

// Requirement 4: the "check the box" retry doesn't tick it either.
test('test_ac1_a_marketing_box_the_site_demands_after_the_click_is_not_ticked_on_the_retry', async () => {
  const r = await run('/opt-in-refused');
  assert.equal(r.posts.length, 0, 'the sign-up was sent with the marketing box ticked');
  assert.equal(r.result.status, 'needs_human', r.result.reason);
  assert.equal(r.result.reason, 'The site requires the box "I Agree" before creating the account, and it was not ticked: it is a marketing, job-alert or text-message box.');
});

// ---- AC-2: privacy boxes are still ticked ------------------------------------------------------------------------------

// A guard: "no change from today", so it passes before the fix too.
test('test_ac2_an_i_agree_box_under_the_candidate_privacy_policy_is_still_ticked', async () => {
  for (const route of ['/privacy', '/privacy-deep']) {
    const r = await run(route);
    assertCreated(r, route);
    assert.equal(r.posts[0].get('box'), 'on', `${route}: the privacy box was not ticked when the form was sent`);
  }
});

test('test_ac2_beside_a_marketing_i_agree_box_only_the_privacy_one_is_ticked', async () => {
  const r = await run('/both');
  assertCreated(r, 'both boxes');
  assert.equal(r.posts[0].get('privacy'), 'on', 'the privacy box was not ticked');
  assert.equal(r.posts[0].get('news'), null, 'the marketing box was ticked');
});
