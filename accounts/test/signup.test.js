// The sign-up engine against mock sign-up sites on localhost. No real site is opened and no real account is made.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { createAccount, isCode } from '../src/signup.js';

const posts = {};
const page = (body) => `<!doctype html><meta charset=utf-8><title>Mock</title>${body}`;
const signupForm = (action, extra = '') => page(`<h1>Create Account</h1><form method=post action=${action}>
  <label for=e>Email Address</label><input id=e name=email type=email required>
  <label for=p>Password</label><input id=p name=password type=password required>
  <label for=p2>Verify New Password</label><input id=p2 name=password2 type=password required>
  ${extra}<button type=submit>Create Account</button></form>`);
const wdBox = (notice, label, extra = '') => `<div data-automation-id="formField-terms"><div data-automation-id="richText"><p>${notice}</p></div>
  <div class="box"><input type=checkbox id=agree name=c style="opacity:0;position:absolute;width:1px;height:1px" ${extra}><span class=drawn style="display:inline-block;width:14px;height:14px;border:1px solid #333" onclick="document.getElementById('agree').click()"></span>
  <label for=agree>${label}</label></div></div>`;
const ROUTES = {
  // Workday-like: opens on sign-in, with Create Account as a button that shows the sign-up form.
  '/wd': page(`<h1>Sign In</h1><form><label for=se>Email Address</label><input id=se type=email><label for=sp>Password</label><input id=sp type=password><button type=button>Sign In</button></form>
    <button type=button onclick="location.href='/wd/signup'">Create Account</button>`),
  '/wd/signup': signupForm('/wd/signup'),
  '/terms': signupForm('/terms', '<label><input type=checkbox name=terms required> I agree to the Terms and Privacy Policy</label>'),
  '/short-consent': signupForm('/short-consent', '<div><p>By ticking this box I agree to the Terms and privacy policy.</p><label><input type=checkbox name=c> Yes, continue</label></div>'),
  // Workday's layout: the agreement in a paragraph, the real box hidden under a drawn one, a short label (Evolent, Copeland).
  '/wd-accept': signupForm('/wd-accept', wdBox("By ticking this box, I agree to Evolent Health's Terms &amp; Conditions as explained in it's privacy statement.", 'I accept')),
  '/wd-ack': signupForm('/wd-ack', wdBox('By ticking this box, I acknowledge to the processing of my personal data by Copeland and its subsidiaries as explained in the Privacy Notice.', 'I Acknowledge')),
  '/wd-marketing': signupForm('/wd-marketing', wdBox('Send me marketing emails about new jobs, as described in our privacy policy.', 'I accept')),
  '/wd-stuck': signupForm('/wd-stuck', wdBox('By ticking this box, I agree to the Terms and Conditions.', 'I accept', 'onchange="setTimeout(() => { this.checked = false; }, 0)"')),
  '/factual-box': signupForm('/factual-box', '<label><input type=checkbox name=c required> I have a professional license</label>'),
  '/names': signupForm('/names', '<label for=fn>First Name</label><input id=fn name=first required><label for=ln>Last Name</label><input id=ln name=last required>'),
  '/code': signupForm('/code'),
  '/link': signupForm('/link'),
  '/exists': signupForm('/exists'),
  '/account-link': signupForm('/account-link', '<p>Already have an account? <a href="/signin">Sign In</a></p>'),
  '/captcha': signupForm('/captcha', '<div class="g-recaptcha" data-sitekey=x style="width:300px;height:80px;background:#ddd">captcha</div>'),
  '/wrongcode': signupForm('/wrongcode'),
  '/wdverify': signupForm('/wdverify'),
  '/uncertain': signupForm('/uncertain'),
  '/chooser': signupForm('/chooser'),
  '/short': signupForm('/short', '<p>Password must be between 8 and 12 characters.</p>'),
  '/picky': signupForm('/picky'),
  '/vague': signupForm('/vague'),
  '/closed': page('<h1>Senior Engineer</h1><p>Sorry, this job is no longer available.</p><button type=button>Apply</button>'),
  // Workday-like job pages: Apply opens a choice; Apply Manually goes to a guest form or to sign-in.
  '/job-guest': page(`<h1>Senior Engineer</h1><button type=button onclick="location.href='/job-guest/start'">Apply</button>`),
  '/job-guest/start': page(`<h2>Start Your Application</h2><button type=button>Autofill with Resume</button><button type=button onclick="location.href='/job-guest/form'">Apply Manually</button>`),
  '/job-guest/form': page(`<p>current step 1 of 6</p><h2>My Information</h2><form><label for=f>First Name</label><input id=f><label for=l>Last Name</label><input id=l><label for=m>Email Address</label><input id=m type=email><button type=button>Next</button></form>`),
  '/job-account': page(`<h1>Senior Engineer</h1><button type=button onclick="location.href='/job-account/start'">Apply</button>`),
  '/job-account/start': page(`<h2>Start Your Application</h2><button type=button>Autofill with Resume</button><button type=button onclick="location.href='/wd'">Apply Manually</button>`),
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
      if (route === '/uncertain') return res.end(page(`<script>setTimeout(()=>document.body.innerHTML='<h2>Sign In</h2><label>Email<input type=email></label><label>Password<input type=password></label><button>Sign In</button>',2500)</script>`));
      // DraftKings, Nov 17: after Create Account, Workday's sign-in choices, with no password box at all.
      if (route === '/chooser') return res.end(page('<h2>Sign In</h2><button type=button>Sign in with Google</button><button type=button>Sign in with email</button>'));
      if (route === '/account-link') return res.end(ROUTES[route]);
      if (route === '/exists') return res.end(ROUTES['/exists'].replace('<form', '<div role=alert>An account with this email already exists.</div><form'));
      if (route === '/code' || route === '/wrongcode') {
        if (!form.get('code')) return res.end(CODE_PAGE(route));
        if (form.get('code') === '482913') return res.end(page('<h1>Welcome! Your account is ready.</h1>'));
        return res.end(CODE_PAGE(route).replace('<form', '<div role=alert>That code is not valid.</div><form'));
      }
      const refuse = (msg) => res.end(ROUTES[route].replace('<form', `<div role=alert>${msg}</div><form`));
      if (route === '/picky' && /[^A-Za-z0-9]/.test(form.get('password'))) return refuse('Password must not contain special characters.');
      if (route === '/vague' && posts[route].length === 1) return refuse('Your password is not valid.');
      // Workday after sign-up: back on Sign In, with a line saying to verify by email.
      if (route === '/wdverify') return res.end(page('<h2>Sign In</h2><p>An email has been sent to you. Please verify your account.</p><form><label for=e>Email Address</label><input id=e type=email><label for=p>Password</label><input id=p type=password><button>Sign In</button></form>'));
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

test('the normal existing-account link does not classify signup as an existing account', async () => {
  const result = await run('/account-link');
  assert.equal(result.status, 'needs_human');
  assert.match(result.reason, /account creation is unconfirmed/);
});

test('a visible CAPTCHA stops before anything is sent', async () => {
  const r = await run('/captcha');
  assert.equal(r.status, 'needs_human');
  assert.equal(posts['/captcha'], undefined);
});

test('without a given password each site gets a new random one, sent in both boxes and returned for saving', async () => {
  const one = await run('/wd', { password: null });
  const two = await run('/wd', { password: null });
  assert.equal(one.status, 'verified', one.reason);
  assert.equal(one.password.length, 16);
  assert.notEqual(one.password, two.password);
  const sent = posts['/wd/signup'].at(-2);
  assert.deepEqual([sent.get('password'), sent.get('password2')], [one.password, one.password]);
});

test('the rules stated next to the box shape the password', async () => {
  const r = await run('/short', { password: null });
  assert.equal(r.status, 'verified', r.reason);
  assert.ok(r.password.length <= 12, r.password);
  assert.equal(posts['/short'][0].get('password'), r.password);
});

test('a password the site refuses is replaced by one that fits the error, and the new one is kept', async () => {
  const r = await run('/picky', { password: null });
  assert.equal(r.status, 'verified', r.reason);
  assert.equal(posts['/picky'].length, 2);
  assert.match(posts['/picky'][0].get('password'), /[^A-Za-z0-9]/);
  assert.match(r.password, /^[A-Za-z0-9]+$/);
  assert.equal(posts['/picky'][1].get('password'), r.password);
  assert.equal(posts['/picky'][1].get('email'), 'testy@example.com');
});

test('a refusal that names no rule gets a plainer password', async () => {
  const r = await run('/vague', { password: null });
  assert.equal(r.status, 'verified', r.reason);
  assert.equal(posts['/vague'].length, 2);
  assert.match(r.password, /^[A-Za-z0-9]+$/);
});

test('a closed job is skipped before anything is made', async () => {
  const r = await run('/closed', { password: null });
  assert.equal(r.status, 'closed');
  assert.equal(r.password, undefined);
});

test('a site that takes guests needs no account: Apply, then Apply Manually, lands on the form', async () => {
  const r = await run('/job-guest', { password: null });
  assert.equal(r.status, 'not_needed', r.reason);
});

test('a site that wants an account: Apply, Apply Manually, sign-in, then Create Account', async () => {
  const before = posts['/wd/signup'].length;
  const r = await run('/job-account', { password: null });
  assert.equal(r.status, 'verified', r.reason);
  assert.equal(posts['/wd/signup'].length, before + 1);
  assert.equal(posts['/wd/signup'].at(-1).get('password'), r.password);
});

test('an email that already has an account keeps no new password', async () => {
  assert.equal((await run('/exists', { password: null })).password, null);
});

test("Workday's \"An email has been sent to you. Please verify your account.\" is an email step, not a verified account", async () => {
  const r = await run('/wdverify', { password: null });
  assert.equal(r.status, 'needs_human', r.reason);
  assert.match(r.reason, /Gmail/);
  assert.ok(r.password, 'the password is kept: the account exists, waiting for the email');
});

test("a postal, zip or phone code box is not the site's emailed code", () => {
  for (const label of ['Postal Code', 'Zip Code', 'Country Phone Code', 'Promo code', 'Referral code']) assert.equal(isCode({ type: 'text', label }), false, label);
  for (const label of ['Verification code', 'Enter the code we emailed you', 'One-time passcode', 'Code']) assert.equal(isCode({ type: 'text', label }), true, label);
});

test('AI recovery classifies short account consent labels using local context without passwords', async () => {
  let evidence;
  const r = await run('/short-consent', { acceptTerms: true, repair: async field => {
    evidence = field; return { action: 'set', value: 'Yes' };
  } });
  assert.equal(r.status, 'verified', r.reason);
  assert.equal(posts['/short-consent'].at(-1).get('c'), 'on');
  assert.match(evidence.constraints.context, /Terms and privacy/);
  assert.ok(!JSON.stringify(evidence).includes('Test-Only-Pa55!'));
  assert.ok(!JSON.stringify(evidence).includes('testy@example.com'));
});

test('AI cannot bypass disabled consent or turn required personal facts into terms', async () => {
  let calls = 0;
  const repair = async () => { calls++; return { action: 'stop', value: '' }; };
  await run('/short-consent', { repair });
  assert.equal(calls, 0);
  const r = await run('/factual-box', { acceptTerms: true, repair });
  assert.equal(r.status, 'needs_human');
  assert.equal(posts['/factual-box'], undefined);
  assert.equal(calls, 1);
});

test('a signup redirect to sign in is pending rather than confirmed creation', async () => {
  const r = await run('/uncertain');
  assert.equal(r.status, 'verification_pending', r.reason);
  assert.match(r.reason, /unconfirmed/);
});

test("ending on Workday's sign-in choices (no password box) is not signed in", async () => {
  const r = await run('/chooser');
  assert.equal(r.status, 'verification_pending', r.reason);
  assert.match(r.reason, /sign-in choices/);
  assert.ok(r.password, 'the password is kept: the account may exist');
});

test('the sign-up is recorded around the Create Account click, without the password', async () => {
  const { mkdtempSync, readFileSync, readdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'signup-rec-'));
  let asked = null;
  const r = await run('/uncertain', { recordDir: dir, readEmail: async (o) => { asked = o; return null; } });
  assert.equal(r.status, 'verification_pending', r.reason);
  const files = readdirSync(dir);
  const json = files.find((f) => f.endsWith('-signup.json'));
  assert.ok(json, `no recording in ${files}`);
  const text = readFileSync(join(dir, json), 'utf8');
  assert.ok(!text.includes('Test-Only-Pa55!'), 'the password must not be saved');
  const rec = JSON.parse(text);
  assert.deepEqual(rec.stages.map((s) => s.name), ['before-1', 'after-1', 'end']);
  assert.ok(rec.stages.every((s) => files.includes(s.screenshot)), 'a screenshot for every stage');
  assert.equal(rec.stages.at(-1).passwordBoxes, 1, 'back on Sign In');
  assert.ok(rec.responses.some((x) => x.method === 'POST' && x.url.endsWith('/uncertain') && x.status === 200), JSON.stringify(rec.responses));
  assert.equal(rec.result.status, 'verification_pending');
  assert.deepEqual(rec.email, { arrived: false, waitedSeconds: 20 });
  assert.equal(asked.timeoutMs, 20_000);
});

test('recorded text drops the password, secret-looking JSON fields, and URL queries', async () => {
  const { scrub, bareUrl } = await import('../src/diagnose.js');
  assert.equal(scrub('{"error":"Invalid","password":"x","sessionToken":"abc","nested":{"csrf":"t","msg":"ok"}}', ''),
    '{"error":"Invalid","password":"[removed]","sessionToken":"[removed]","nested":{"csrf":"[removed]","msg":"ok"}}');
  assert.equal(scrub('Your password Hunter2!x was refused', 'Hunter2!x'), 'Your password [password] was refused');
  assert.equal(bareUrl('https://a.example.com/wday/create?token=abc#frag'), 'https://a.example.com/wday/create');
});

test("Workday's short terms boxes (Evolent's 'I accept', Copeland's 'I Acknowledge') are ticked from the text beside them", async () => {
  for (const route of ['/wd-accept', '/wd-ack']) {
    let calls = 0;
    const lines = [];
    const r = await run(route, { acceptTerms: true, log: (t) => lines.push(t), repair: async () => { calls++; return { action: 'stop', value: '' }; } });
    assert.equal(posts[route]?.at(-1).get('c'), 'on', `${route}: ${r.status} ${r.reason}`);
    assert.equal(calls, 0, 'decided from the page, without the AI');
    assert.ok(lines.some((t) => /^Accepting the terms box "I (accept|Acknowledge)"/.test(t)), lines.join('\n'));
  }
});

test('a short box about marketing is not taken for the terms, and accepting stays off unless allowed', async () => {
  let calls = 0;
  await run('/wd-marketing', { acceptTerms: true, repair: async () => { calls++; return { action: 'stop', value: '' }; } });
  assert.equal(calls, 1, 'not decided locally: the AI was asked');
  assert.notEqual(posts['/wd-marketing']?.at(-1).get('c'), 'on');
  const before = posts['/wd-accept']?.length || 0;
  const r = await run('/wd-accept', { repair: async () => ({ action: 'set', value: 'Yes' }) });
  assert.notEqual(posts['/wd-accept']?.at(-1)?.get('c') === 'on' && posts['/wd-accept'].length > before, true, `accepting is off: ${r.reason}`);
});

test('a terms box that will not stay ticked stops the sign-up before Create Account', async () => {
  const r = await run('/wd-stuck', { acceptTerms: true });
  assert.equal(r.status, 'needs_human');
  assert.match(r.reason, /Could not tick the box "I accept"/);
  assert.equal(posts['/wd-stuck'], undefined, 'nothing was sent');
});
