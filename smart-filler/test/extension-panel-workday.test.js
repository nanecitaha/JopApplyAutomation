// Workday in Smart Filler, from the panel down (docs/phase-3-workday.md): the real side panel (panel.html, its scripts,
// and the engine's copy loaded as browser modules) fills a job in another tab through chrome.debugger. Chrome no longer
// loads an unpacked extension from the command line, so Chrome's extension API is a small stand-in here, and
// chrome.debugger is a real CDP session to that tab. The "Workday" tab is the mock site under a myworkdayjobs.com name
// that this Chrome resolves to localhost; the website is a stand-in on localhost. No real site is reached.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startMock } from '../mock/mock-workday.js';

createRequire(import.meta.url)('../../filler/lib/match.js');
const M = globalThis.JAFMatch;
const FILLER = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'filler');
const HOST = 'acme.wd5.myworkdayjobs.com';

function bank() {
  const b = M.seedBank().entries;
  const answers = { first_name: 'Testy', last_name: 'Tester', full_name: 'Testy Tester', email: 'testy@example.com', phone: '5555550123',
    city: 'Springfield', state: 'CA', address: '1 Test St', zip: '90000', linkedin: 'https://linkedin.com/in/testy',
    work_auth: 'Yes', sponsorship: 'No', salary: '150000', how_heard: 'Indeed', preferred_name: 'Testy' };
  for (const [id, a] of Object.entries(answers)) if (b[id]) b[id].answer = a;
  const q = 'Yes, I have read and consent to the terms and conditions';
  b.l_consent = { id: 'l_consent', q, aliases: [M.normalize(q)], notAliases: [], answer: 'Yes', hints: [], verify: false, options: [], uses: 1 };
  const no = 'No, I do not have a disability and have not had one in the past';
  b.l_no_disability = { id: 'l_no_disability', q: no, aliases: [M.normalize(no)], notAliases: [], answer: 'Yes', hints: [], verify: false, options: [], uses: 3 };
  return b;
}

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

// The extension's own files, as Chrome would serve them to the panel.
const files = createServer(async (req, res) => {
  const path = normalize(join(FILLER, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!path.startsWith(FILLER)) { res.statusCode = 403; return res.end(); }
  try { res.setHeader('Content-Type', TYPES[extname(path)] || 'application/octet-stream'); res.end(await readFile(path)); }
  catch { res.statusCode = 404; res.end(); }
});

// The website (through /ext/), with CORS, since the panel here is a page and not an extension.
const seen = { paths: [], records: [] };
const site = createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Expose-Headers', '*');
  if (req.method === 'OPTIONS') return res.end();
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    const path = new URL(req.url, 'http://x').pathname;
    seen.paths.push(path);
    const data = body ? JSON.parse(body) : {};
    const json = (v, status = 200) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(v)); };
    if (path === '/experience') return json({ experience: null });
    if (path === '/cover-letter') return json({ status: 'none' }, 404);
    if (path === '/tech-stack') return json({ ok: true, tools: ['C#'] });
    if (path === '/tailor') {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="Testy_Tester_Resume.pdf"');
      res.setHeader('X-Resume-Source', 'tailored');
      return res.end('%PDF-1.4 tailored');
    }
    if (path === '/ai/answer') {
      const answers = {};
      for (const q of data.questions) {
        answers[q.id] = /worked for acme/i.test(q.question) ? { status: 'answered', answer: 'No' }
          : /why are you interested/i.test(q.question) ? { status: 'answered', answer: 'I build .NET services.' } : { status: 'unknown', reason: 'n/a' };
      }
      return json({ ok: true, answers });
    }
    if (path === '/job-check') return json({ skipReason: null });
    if (path === '/smart-fill/record') { seen.records.push(data); return json({ ok: true }); }
    json({ ok: false }, 404);
  });
});

let browser, mock, filesBase, siteBase;
before(async () => {
  mock = await startMock();
  filesBase = await listen(files);
  siteBase = await listen(site);
  browser = await chromium.launch({ headless: true, channel: 'chrome',
    args: [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`, '--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable'] });
});
after(async () => {
  await browser?.close();
  mock?.server.close();
  files.close();
  site.close();
});

test('the side panel fills a Workday job in the person\'s tab through chrome.debugger and stops at Review', async () => {
  const ctx = await browser.newContext();
  const tab = await ctx.newPage();
  const panel = await ctx.newPage();
  const jobUrl = `http://${HOST}:${new URL(mock.base).port}/job`;
  const session = await ctx.newCDPSession(tab);
  for (const event of ['Page.frameNavigated', 'Page.navigatedWithinDocument', 'Page.domContentEventFired', 'Page.loadEventFired']) {
    session.on(event, (params) => panel.evaluate(([m, p]) => window.__cdpEvent(m, p), [event, params]).catch(() => {}));
  }
  await panel.exposeFunction('__cdp', (method, params) => session.send(method, params));
  await panel.exposeFunction('__exec', (src) => tab.evaluate(`(${src})()`));
  await panel.exposeFunction('__goto', (url) => tab.goto(url).then(() => null));
  await panel.addInitScript(({ jobUrl, siteBase, bank }) => {
    const store = { settings: { tailorUrl: siteBase, resumeMode: 'tailor', useAi: true, workdayWhere: 'chrome' }, bank: { entries: bank } };
    const ev = () => { const list = []; return { list, addListener: (f) => list.push(f), removeListener: (f) => { const i = list.indexOf(f); if (i >= 0) list.splice(i, 1); } }; };
    const onEvent = ev();
    const tabsUpdated = ev();
    window.__tabUrl = 'chrome://newtab/';
    window.__debugger = { attached: 0, detached: 0, targets: [] };
    window.__cdpEvent = (m, p) => onEvent.list.slice().forEach((f) => f({ tabId: 2 }, m, p));
    window.chrome = {
      runtime: { getURL: () => '/no-connection.json', getManifest: () => ({ version: '3.1.0' }), sendMessage: async () => ({}), onMessage: ev() },
      storage: { local: {
        get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((k) => k in store).map((k) => [k, store[k]])),
        set: async (v) => { Object.assign(store, v); }, remove: async (k) => { delete store[k]; },
      }, onChanged: ev() },
      // The tab starts on Chrome's new tab page, as a batch's tab can: nothing may attach to it until the job is open.
      // Like Chrome, a tab id that isn't open (closed) is refused.
      tabs: { query: async () => [{ id: 2, url: window.__tabUrl }], create: async () => ({ id: 3 }),
        get: async (id) => { if (id !== 2) throw new Error(`No tab with id: ${id}.`); return { id, url: window.__tabUrl }; },
        update: async (id, { url }) => {
          if (id !== 2) throw new Error(`No tab with id: ${id}.`);
          window.__opened = (window.__opened || []).concat(url);
          await window.__goto(url);
          window.__tabUrl = url;
          tabsUpdated.list.slice().forEach((f) => f(id, { status: 'complete' }));
          return { id, url };
        },
        sendMessage: async () => null, onUpdated: tabsUpdated, onRemoved: ev() },
      webNavigation: { getAllFrames: async () => [{ frameId: 0 }] },
      scripting: { executeScript: async ({ func }) => [{ result: await window.__exec(func.toString()) }] },
      debugger: {
        // Like Chrome: a chrome:// page can't be attached to.
        attach: async (target) => {
          if (/^chrome:/.test(window.__tabUrl)) throw new Error('Cannot access a chrome:// URL');
          window.__debugger.attached++; window.__debugger.targets.push(target.tabId);
        },
        detach: async () => { window.__debugger.detached++; },
        sendCommand: (target, method, params) => window.__cdp(method, params || {}),
        onEvent, onDetach: ev(),
      },
      sidePanel: { setPanelBehavior: async () => {} },
    };
  }, { jobUrl, siteBase, bank: bank() });
  await panel.goto(`${filesBase}/panel/panel.html`);
  await panel.waitForFunction(() => typeof applyWorkdayHere === 'function' && typeof settings === 'object' && settings.tailorUrl);

  // The Fill button on a Workday tab goes to the page-by-page filler, in this Chrome.
  const outcome = await panel.evaluate(async (jobUrl) => {
    const adapter = adapterFor(jobUrl);
    return { name: adapter && adapter.name, where: workdayWhere(), result: await adapter.apply({ applyUrl: jobUrl, company: 'Acme' }) };
  }, jobUrl);
  assert.equal(outcome.name, 'Page-by-page filler');
  assert.equal(outcome.where, 'chrome');
  assert.deepEqual(outcome.result, { outcome: 'ready', reason: 'Filled to Review. Check it and press Submit on the page.' });
  assert.equal(mock.log.submitted, 0, 'nothing was submitted');
  assert.deepEqual(await panel.evaluate(() => window.__opened), [jobUrl], 'the job was opened in the tab, which was on a chrome:// page, before attaching');
  const [info, exp, qs] = mock.log.steps;
  assert.deepEqual([info.firstName, info.lastName, info.countryRegion, info.source], ['Testy', 'Tester', 'California', 'Indeed']);
  assert.equal(exp.resume, 'Testy_Tester_Resume.pdf', 'the resume the website tailored was uploaded');
  assert.match(qs.why, /\.NET services/);
  const dbg = await panel.evaluate(() => window.__debugger);
  assert.deepEqual([dbg.attached, dbg.detached, dbg.targets], [1, 1, [2]], 'the debugger was attached to that tab only, and let go');
  assert.ok(seen.paths.includes('/tailor') && seen.paths.includes('/experience'));
  assert.equal(seen.records.length, 1);
  assert.match(await panel.textContent('#status').catch(() => ''), /./);
  // A tab closed while a job opens in it: no uncaught error in the panel, just nothing back.
  const errors = [];
  panel.on('pageerror', (e) => errors.push(e.message));
  assert.equal(await panel.evaluate((url) => openAndWait(99, url), jobUrl), null);
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(errors, [], 'nothing uncaught');
  await ctx.close();
});
