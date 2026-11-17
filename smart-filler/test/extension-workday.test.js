// Workday in Smart Filler (docs/phase-3-workday.md): the engine's copy in filler/workday/ fills the mock Workday site
// through cdp-page.js, the way it does over chrome.debugger in the person's tab. Here the protocol is a real CDP
// session to a headless Chrome page, and the website's server is a stand-in on localhost. No real site is reached.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { startMock } from '../mock/mock-workday.js';

// As in the extension: match.js is loaded first, and the engine's copy is told it isn't on the server.
globalThis.SFExtension = true;
createRequire(import.meta.url)('../../filler/lib/match.js');
const M = globalThis.JAFMatch;
const { fillWorkday, isWorkday } = await import('../../filler/workday/run.js');
const { ENGINE, FROM, TO, ACCOUNTS, ACCOUNTS_FROM, ACCOUNTS_TO } = await import('../../filler/workday/sync-engine.mjs');

function testBank() {
  const bank = M.seedBank().entries;
  const answers = { first_name: 'Testy', last_name: 'Tester', full_name: 'Testy Tester', email: 'testy@example.com', phone: '5555550123',
    city: 'Springfield', state: 'CA', address: '1 Test St', zip: '90000', linkedin: 'https://linkedin.com/in/testy',
    work_auth: 'Yes', sponsorship: 'No', salary: '150000', how_heard: 'Indeed', preferred_name: 'Testy' };
  for (const [id, a] of Object.entries(answers)) if (bank[id]) bank[id].answer = a;
  const q = 'Yes, I have read and consent to the terms and conditions';
  bank.l_consent = { id: 'l_consent', q, aliases: [M.normalize(q)], notAliases: [], answer: 'Yes', hints: [], verify: false, options: [], uses: 1 };
  const no = 'No, I do not have a disability and have not had one in the past';
  bank.l_no_disability = { id: 'l_no_disability', q: no, aliases: [M.normalize(no)], notAliases: [], answer: 'Yes', hints: [], verify: false, options: [], uses: 3 };
  return bank;
}

// The website's server, as Smart Filler sees it through /ext/.
// account: this person's job-site account as the website keeps it (docs/site-accounts.md); null = turned off.
function startSite(account = null) {
  const seen = { paths: [], keys: [], records: [], saves: [] };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const path = new URL(req.url, 'http://x').pathname;
      seen.paths.push(path);
      seen.keys.push(req.headers['x-job-apply-key']);
      const json = (v) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(v)); };
      const data = body ? JSON.parse(body) : {};
      if (path === '/experience') return json({ experience: null });
      if (path === '/accounts/site') return json(account ? { site: new URL(req.url, 'http://x').searchParams.get('site'), ...account } : { enabled: false, email: '', password: null, status: null });
      if (path === '/accounts/save') {
        seen.saves.push(data);
        if (account) Object.assign(account, { status: data.status, ...(data.password ? { password: data.password } : {}) });
        return json({ saved: true });
      }
      if (path === '/tech-stack') return json({ ok: true, tools: ['C#', '.NET'] });
      if (path === '/ai/answer') {
        const answers = {};
        for (const q of data.questions) {
          if (/worked for acme/i.test(q.question)) answers[q.id] = { status: 'answered', answer: 'No' };
          else if (/why are you interested/i.test(q.question)) answers[q.id] = { status: 'answered', answer: 'I build .NET services like the ones this team runs.' };
          else answers[q.id] = { status: 'unknown', reason: 'Not in the resume.' };
        }
        res.setHeader('X-Filler-AI-Usage', JSON.stringify([{ purpose: 'answer', model: 'claude-haiku-5-5', inputTokens: 10, outputTokens: 5, estimatedUsd: 0.0001 }]));
        return json({ ok: true, answers });
      }
      if (path === '/ai/repair' || path === '/ai/choose') return json({ ok: false, message: 'not in this test' });
      if (path === '/job-check') return json({ skipReason: null });
      if (path === '/smart-fill/record') { seen.records.push(data); return json({ ok: true, fields: 1, calls: 0 }); }
      res.statusCode = 404;
      json({ ok: false });
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, base: `http://127.0.0.1:${server.address().port}` })));
}

const headers = async (h = {}) => ({ ...h, 'X-Job-Apply-Key': 'test-key', 'X-Job-Apply-Device': 'ctest' });
const pdf = { name: 'resume.pdf', type: 'application/pdf', b64: Buffer.from('%PDF-1.4 test').toString('base64'), source: 'tailored' };

let browser;
before(async () => { browser = await chromium.launch({ headless: true, channel: 'chrome' }); });
after(async () => { await browser?.close(); });

// Chrome's debugger API, played by a CDP session to the page.
async function transportFor(page) {
  const session = await page.context().newCDPSession(page);
  const handlers = [];
  const closers = [];
  for (const event of ['Page.frameNavigated', 'Page.navigatedWithinDocument', 'Page.domContentEventFired', 'Page.loadEventFired']) {
    session.on(event, (params) => { for (const fn of handlers) fn(event, params); });
  }
  page.on('close', () => { for (const fn of closers) fn(); });
  return { send: (m, p) => session.send(m, p), onEvent: (fn) => handlers.push(fn), onClose: (fn) => closers.push(fn) };
}

async function run(path, { account = null, ...opts } = {}, during = null) {
  const mock = await startMock();
  const site = await startSite(account);
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    const said = [];
    const filling = fillWorkday({ transport: await transportFor(page), url: mock.base + path, base: site.base, headers, bank: testBank(),
      getResume: async () => pdf, say: (t) => said.push(t), ...opts });
    if (during) during(page, mock);
    const r = await filling;
    return { r, log: mock.log, site: site.seen, said, account };
  } finally {
    await ctx.close();
    mock.server.close();
    site.server.close();
  }
}

test('Smart Filler fills a Workday application page by page in the tab and stops at Review without submitting', async () => {
  const { r, log, site } = await run('/job');
  assert.equal(r.status, 'ready', `${r.reason}\n${JSON.stringify(r.pages, null, 1)}`);
  assert.equal(log.submitted, 0, 'nothing was submitted');
  assert.equal(r.pages.at(-1).step, 'Review');
  const [info, exp, qs, vol, self] = log.steps;
  assert.deepEqual([info.firstName, info.lastName, info.email, info.phoneNumber, info.city], ['Testy', 'Tester', 'testy@example.com', '5555550123', 'Springfield']);
  assert.equal(info.source, 'Indeed', 'the multiselect search list took real typing and clicks');
  assert.equal(info.countryRegion, 'California', 'a button dropdown was opened and its option clicked');
  assert.equal(exp.resume, 'Testy_Tester_Resume.pdf', 'the tailored resume was uploaded under the person\'s name');
  assert.deepEqual([qs.auth, qs.sponsor, qs.salary], ['Yes', 'No', '150000']);
  assert.match(qs.why, /\.NET services/, 'the AI answered through the website');
  assert.equal(qs.ssn, '', 'a Social Security Number is never filled');
  assert.equal(vol.consent, true);
  assert.match(self.sdDate, /^\d\d\/\d\d\/\d{4}$/, 'the date was typed key by key');
  assert.equal(self.disability, 'No, I do not have a disability and have not had one in the past');
  assert.equal(log.errors.length, 0);
  assert.equal(r.resumeSource, 'tailored');
  assert.ok(site.paths.includes('/tech-stack') && site.paths.includes('/ai/answer'));
  assert.ok(site.keys.every((k) => k === 'test-key'), 'every call carried the extension\'s key');
  assert.equal(site.records.length, 1, 'the run was recorded once');
  assert.equal(site.records[0].report.status, 'ready');
  assert.ok(site.records[0].report.pages.length >= 5);
  assert.ok(site.records[0].events.every((e) => ['ai.request', 'ai.response', 'repair.outcome'].includes(e.type)), 'only the AI timeline is sent');
  assert.ok(!JSON.stringify(site.records[0]).includes('test-key'));
});

test('an Auto batch submits only after the website says yes', async () => {
  const { r, log, site } = await run('/job', { submit: true, applicationId: 7 }, null);
  // The stand-in website has no /applications/7/submitting, so it never says yes: nothing is sent.
  assert.equal(r.status, 'needs_human');
  assert.equal(log.submitted, 0);
  assert.ok(site.paths.includes('/applications/7/submitting'));
});

test('on a sign-in page it waits for the person to sign in themselves, then goes on', async () => {
  const { r, log, said } = await run('/job-account', {}, (page) => {
    // The person, a few seconds later, signs in on the page.
    (async () => {
      await page.waitForSelector('#p', { timeout: 20000 });
      await new Promise((ok) => setTimeout(ok, 2500));
      await page.fill('#e', 'person@example.test');
      await page.fill('#p', 'their-own-password');
      await page.click('button[type=submit]');
    })().catch(() => {});
  });
  assert.ok(said.some((t) => /Sign in or create your account/.test(t)));
  assert.equal(log.signins.length, 1, 'signed in once, by the person');
  assert.equal(r.status, 'ready', r.reason);
  assert.equal(log.submitted, 0);
});

test('nobody signs in: it stops and says so, without typing anything', async () => {
  const { r, log } = await run('/job-account', { signInWait: 3000 });
  assert.equal(r.status, 'needs_human');
  assert.match(r.reason, /Sign in to this site/);
  assert.equal(log.signins.length, 0);
});

test('Workday addresses are told apart from others', () => {
  assert.ok(isWorkday('https://acme.wd5.myworkdayjobs.com/en-US/careers/job/x'));
  assert.ok(isWorkday('https://wd3.myworkdaysite.com/recruiting/acme/x'));
  assert.ok(!isWorkday('https://job-boards.greenhouse.io/acme/jobs/1'));
  assert.ok(!isWorkday('https://myworkdayjobs.com.evil.test/x'));
});

test('the extension\'s copy of the engine matches smart-filler/src', () => {
  for (const file of ENGINE) assert.equal(readFileSync(join(TO, file), 'utf8'), readFileSync(join(FROM, file), 'utf8'), `${file}: run node filler/workday/sync-engine.mjs`);
});

// Job-site accounts (docs/site-accounts.md): the account creator in the person's tab, with the website's account.
test('with job-site accounts on, a Workday Create Account page gets an account with the person\'s email, and the password is saved', async () => {
  const asked = [];
  const { r, log, site, account } = await run('/job-wdaccount', { account: { enabled: true, email: 'person@example.test', password: null, status: null },
    ask: async (q) => { asked.push(q.kind); return null; } });
  assert.equal(r.status, 'ready', r.reason);
  assert.equal(log.signups?.length, 1, 'one account was made');
  assert.equal(log.signups[0].e, 'person@example.test');
  assert.match(log.signups[0].p, /^.{16}$/, 'a new strong password');
  assert.equal(site.saves[0].password, log.signups[0].p, 'the password the site got is the one saved');
  assert.equal(account.password, log.signups[0].p);
  assert.ok(!JSON.stringify(site.records).includes(log.signups[0].p), 'the password is never in the run record');
  assert.deepEqual(asked, [], 'nothing was asked: the site wanted no code or link');
  assert.equal(log.submitted, 0);
});

test('with a saved password it signs in by itself', async () => {
  const { r, log, said } = await run('/job-account', { account: { enabled: true, email: 'person@example.test', password: 'Saved-Pass1!', status: 'verified' },
    ask: async () => null });
  assert.equal(r.status, 'ready', r.reason);
  assert.deepEqual(log.signins, [{ e: 'person@example.test', p: 'Saved-Pass1!' }]);
  assert.ok(!said.some((t) => /Sign in or create your account/.test(t)), 'the person was not asked to sign in');
  assert.equal(log.submitted, 0);
});

test('new-account link verification resumes without pressing Done', async () => {
  let mockSite;
  let dismissed = false;
  const { r, log, site } = await run('/job-wdaccount-email', {
    account: { enabled: true, email: 'person@example.test', password: null, status: null },
    signInWait: 1000,
    ask: async ({ kind, signal, confirmLabel }) => {
      assert.equal(kind, 'done');
      assert.equal(confirmLabel, 'Retry now');
      await fetch(mockSite.base + '/verify-test-account');
      return new Promise((resolve) => signal.addEventListener('abort', () => { dismissed = true; resolve(null); }, { once: true }));
    },
  }, (_page, mock) => { mockSite = mock; });
  assert.equal(r.status, 'ready', r.reason);
  assert.equal(log.signups.length, 1);
  assert.equal(log.signins.length, 1);
  assert.equal(log.signins[0].p, log.signups[0].p);
  assert.deepEqual(site.saves.map((account) => account.status), ['verification_pending', 'verified']);
  assert.equal(dismissed, true);
  assert.equal(log.submitted, 0);
});

for (const failed of [false, true]) test(`verification return to the job ${failed ? 'reports a failed navigation' : 'resumes at the application'}`, async () => {
  let tab;
  const { r, log, site } = await run('/wdaccount?unverified=1', {
    account: { enabled: true, email: 'person@example.test', password: 'Saved-Pass1!', status: 'verification_pending' },
    ask: async () => {
      await tab.route('**/wdaccount?unverified=1', (route) => failed ? route.abort('failed') : route.fulfill({
        status: 302, headers: { location: '/job' },
      }));
      return { done: true };
    },
  }, (page) => { tab = page; });
  assert.equal(r.status, failed ? 'needs_human' : 'ready', r.reason);
  if (failed) assert.match(r.reason, /could not reopen the application/i);
  assert.equal(site.saves.some((account) => account.status === 'verified'), false);
  assert.equal(log.submitted, 0);
});

test('with job-site accounts off it never makes an account: the person signs in', async () => {
  const { r, log, said } = await run('/job-wdaccount', { account: { enabled: false, email: 'person@example.test', password: null, status: null },
    ask: async () => null, signInWait: 3000 });
  assert.equal(r.status, 'needs_human');
  assert.ok(said.some((t) => /Sign in or create your account/.test(t) && /\/#smart-filler, in the Smart Filler section tick "Let Smart Filler create and sign in to job-site accounts for me"/.test(t)),
    'it says where to switch account making on');
  assert.equal(log.signups, undefined);
  assert.equal(log.signins.length, 0);
});
