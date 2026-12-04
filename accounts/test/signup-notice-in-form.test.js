// Sign-up boxes on a form shaped like Acxiom's live Workday form (work/20261203-workday-signup-understand-box/evidence):
// the data-use notice sits in the <form> element itself, and each box is wrapped several levels deep with only its
// short label beside it. Review of PR #57 found that on this layout the whole form counted as "the text beside" every
// box, so personal statements were ticked. Only the text closest to a box may approve it.
//
// Local forms on localhost, no real site or account. `repair` stands in for the AI and declines, as the live AI did.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { createAccount } from '../src/signup.js';

const REFUSAL = 'Error: Please check the box to continue';
const NOTICE = `<p>By creating an account I understand that Example Co will use my data for the purposes of application for employment.</p>
  <p>We will use the personal information we collect about you to assess your suitability for the role.</p>`;

// A box wrapped 6 levels deep with only its label beside it, like the live form; the site's error goes in level 4.
const box = (name, label) => `<div><div><div><div class=field><div><div style="position:relative">
  <input type=checkbox id=${name} name=${name}><label for=${name}>${label}</label></div></div></div></div></div></div>`;

// The notice (and anything in `extra`) directly in the form, then the box. The site refuses Create Account while the
// box is empty, marking it invalid and showing its error beside it.
const form = (route, name, label, extra = '') => `<!doctype html><meta charset=utf-8><title>Mock</title><h1>Create Account</h1>
<form method=post action=${route}>
  <label for=e>Email Address*</label><input id=e name=email type=email required>
  <label for=p>Password*</label><input id=p name=password type=password required>
  <label for=p2>Verify New Password*</label><input id=p2 name=password2 type=password required>
  ${NOTICE}${extra}${box(name, label)}
  <button type=submit>Create Account</button></form>
<script>
document.querySelector('form').addEventListener('submit', (e) => {
  navigator.sendBeacon('/click${route}');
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

const ROUTES = {
  '/privacy': form('/privacy', 'understand', 'I understand'),
  '/license': form('/license', 'lic', 'I have a professional license'),
  '/age': form('/age', 'age', 'I am 18 years of age or older'),
  '/certify': form('/certify', 'cert', 'I understand', '<p>I certify that I am legally authorized to work in the United States without sponsorship.</p>'),
};

const posts = {};
const clicks = {};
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
      res.end('<!doctype html><h1>Account created</h1><p>You are signed in.</p><a href=/x>Sign out</a>');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); server?.close(); });

const run = async (route) => {
  delete posts[route]; delete clicks[route];
  const lines = [];
  const asked = [];
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  try {
    const result = await createAccount(p, { url: base + route, email: 'testy@example.com', password: 'Test-Only-Pa55!', acceptTerms: true,
      repair: async (f) => { asked.push(f.question); return { action: 'set', value: 'No' }; }, log: (l) => lines.push(l) });
    await new Promise((r) => setTimeout(r, 300));
    const ticked = await p.evaluate(() => Object.fromEntries([...document.querySelectorAll('input[type=checkbox]')].map((b) => [b.name, b.checked]))).catch(() => ({}));
    return { result, lines, asked, ticked, posts: posts[route] || [], clicks: clicks[route] || 0 };
  } finally {
    await ctx.close();
  }
};

test('the privacy "I understand" box under a notice in the form is ticked on the first pass', async () => {
  const r = await run('/privacy');
  assert.ok(['created', 'verified'].includes(r.result.status), `${r.result.status}: ${r.result.reason}`);
  assert.equal(r.clicks, 1, `Create Account clicked ${r.clicks} times`);
  assert.equal(r.posts[0]?.get('understand'), 'on');
});

for (const [route, name, label] of [['/license', 'lic', 'I have a professional license'], ['/age', 'age', 'I am 18 years of age or older']]) {
  test(`the site demands the personal box "${label}": it stays unticked and the job stops naming it`, async () => {
    const r = await run(route);
    assert.equal(r.result.status, 'needs_human', `${r.result.status}: ${r.result.reason}`);
    assert.ok(r.result.reason.includes(`"${label}"`), r.result.reason);
    assert.equal(r.ticked[name], false, 'the box was ticked');
    assert.equal(r.posts.length, 0, 'the sign-up went through');
    assert.equal(r.clicks, 1, `Create Account clicked ${r.clicks} times`);
  });
}

test('an "I understand" box under a work-authorization certification is never ticked, even with the notice in the form', async () => {
  const r = await run('/certify');
  assert.ok(!r.lines.some((l) => l.startsWith('Accepting the terms box')), JSON.stringify(r.lines));
  assert.equal(r.result.status, 'needs_human', `${r.result.status}: ${r.result.reason}`);
  assert.ok(r.result.reason.includes('"I understand"'), r.result.reason);
  assert.equal(r.ticked.cert, false, 'the box was ticked');
  assert.equal(r.posts.length, 0, 'the sign-up went through');
});
