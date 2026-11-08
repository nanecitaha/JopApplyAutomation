// The sign-up engine against mock sign-up sites on localhost. No real site is opened and no real account is made.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { createAccount } from '../src/signup.js';

const posts = {};
const page = (body) => `<!doctype html><meta charset=utf-8><title>Mock</title>${body}`;
const signupForm = (action, extra = '') => page(`<h1>Create Account</h1><form method=post action=${action}>
  <label for=e>Email Address</label><input id=e name=email type=email required>
  <label for=p>Password</label><input id=p name=password type=password required>
  <label for=p2>Verify New Password</label><input id=p2 name=password2 type=password required>
  ${extra}<button type=submit>Create Account</button></form>`);
const ROUTES = {
  // Workday-like: opens on sign-in, with Create Account as a button that shows the sign-up form.
  '/wd': page(`<h1>Sign In</h1><form><label for=se>Email Address</label><input id=se type=email><label for=sp>Password</label><input id=sp type=password><button type=button>Sign In</button></form>
    <button type=button onclick="location.href='/wd/signup'">Create Account</button>`),
  '/wd/signup': signupForm('/wd/signup'),
  '/terms': signupForm('/terms', '<label><input type=checkbox name=terms required> I agree to the Terms and Privacy Policy</label>'),
  '/names': signupForm('/names', '<label for=fn>First Name</label><input id=fn name=first required><label for=ln>Last Name</label><input id=ln name=last required>'),
  '/code': signupForm('/code'),
  '/link': signupForm('/link'),
  '/exists': signupForm('/exists'),
  '/captcha': signupForm('/captcha', '<div class="g-recaptcha" data-sitekey=x style="width:300px;height:80px;background:#ddd">captcha</div>'),
  '/wrongcode': signupForm('/wrongcode'),
};
const CODE_PAGE = (action) => page(`<p>We emailed you a verification code.</p><form method=post action=${action}><label for=c>Verification Code</label><input id=c name=code autocomplete=one-time-code><button type=submit>Verify</button></form>`);

let server, base, browser;
before(async () => {
  server = createServer((req, res) => {
    const route = req.url.split('?')[0];
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (route === '/link/activate') { posts['/link/activate'] = req.url; return res.end(page('<h1>Your account is active</h1>')); }
    if (req.method !== 'POST') return res.end(ROUTES[route] || 'not found');
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const form = new URLSearchParams(body);
      (posts[route] = posts[route] || []).push(form);
      if (route === '/exists') return res.end(ROUTES['/exists'].replace('<form', '<div role=alert>An account with this email already exists.</div><form'));
      if (route === '/code' || route === '/wrongcode') {
        if (!form.get('code')) return res.end(CODE_PAGE(route));
        if (form.get('code') === '482913') return res.end(page('<h1>Welcome! Your account is ready.</h1>'));
        return res.end(CODE_PAGE(route).replace('<form', '<div role=alert>That code is not valid.</div><form'));
      }
      if (route === '/link') return res.end(page('<h1>Check your email</h1><p>We sent you a link to activate your account.</p>'));
      res.end(page('<h1>Account created</h1><p>You are signed in.</p><a href=/x>Sign out</a>'));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); server?.close(); });

const run = async (route, opts = {}) => {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  try {
    return await createAccount(p, { url: base + route, email: 'testy@example.com', password: 'Test-Only-Pa55!', ...opts });
  } finally {
    await ctx.close();
  }
};

test('a Workday-like site: opens Create Account from the sign-in page, fills email and both passwords', async () => {
  const r = await run('/wd');
  assert.equal(r.status, 'verified', r.reason);
  const sent = posts['/wd/signup'][0];
  assert.deepEqual([sent.get('email'), sent.get('password'), sent.get('password2')], ['testy@example.com', 'Test-Only-Pa55!', 'Test-Only-Pa55!']);
});

test("a terms box is ticked only when accepting is turned on", async () => {
  const off = await run('/terms');
  assert.equal(off.status, 'needs_human');
  assert.match(off.reason, /terms/i);
  assert.equal(posts['/terms'], undefined, 'nothing was sent');
  const on = await run('/terms', { acceptTerms: true });
  assert.equal(on.status, 'verified', on.reason);
  assert.equal(posts['/terms'][0].get('terms'), 'on');
});

test('name fields come from the profile; without one the form goes to you', async () => {
  assert.equal((await run('/names')).status, 'needs_human');
  const r = await run('/names', { profile: { firstName: 'Testy', lastName: 'Tester' } });
  assert.equal(r.status, 'verified', r.reason);
  assert.deepEqual([posts['/names'][0].get('first'), posts['/names'][0].get('last')], ['Testy', 'Tester']);
});

test('an emailed code is read and entered', async () => {
  let asked = null;
  const r = await run('/code', { readEmail: async (o) => { asked = o; return { code: '482913', link: null, subject: 'Your verification code' }; } });
  assert.equal(r.status, 'verified', r.reason);
  assert.equal(asked.want, 'code');
  assert.equal(asked.hostHint, '127.0.0.1');
  assert.ok(asked.since instanceof Date);
  assert.equal(posts['/code'].at(-1).get('code'), '482913');
});

test('a wrong code is reported, not counted as done', async () => {
  const r = await run('/wrongcode', { readEmail: async () => ({ code: '000000', subject: 'x' }) });
  assert.equal(r.status, 'needs_human');
  assert.match(r.reason, /not valid/);
});

test('an emailed link is opened', async () => {
  const r = await run('/link', { readEmail: async () => ({ code: null, link: `${base}/link/activate?token=abc`, subject: 'Activate your account' }) });
  assert.equal(r.status, 'verified', r.reason);
  assert.match(posts['/link/activate'], /token=abc/);
});

test('an email step without Gmail goes to you', async () => {
  const r = await run('/link');
  assert.equal(r.status, 'needs_human');
  assert.match(r.reason, /Gmail/);
});

test('an existing account is recognized', async () => {
  assert.equal((await run('/exists')).status, 'exists');
});

test('a visible CAPTCHA stops before anything is sent', async () => {
  const r = await run('/captcha');
  assert.equal(r.status, 'needs_human');
  assert.equal(posts['/captcha'], undefined);
});
