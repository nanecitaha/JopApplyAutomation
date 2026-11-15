// Takes the pictures for the website's Download Smart Filler page (gateway/static/extension/*.png), with test data only:
// Chrome's own extensions page with Smart Filler loaded, Smart Filler's panel on its sign-in screen (pointed at an address
// where nothing listens), and a dashboard on a throwaway test database. Run again when those screens change:
//   node filler/test-harness/screenshots.mjs
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const url = (...parts) => pathToFileURL(join(...parts)).href;
const root = join(here, '..', '..');
const out = join(root, 'gateway', 'static', 'extension');
mkdirSync(out, { recursive: true });
const { chromium } = await import(url(root, 'finder', 'node_modules', 'playwright-core', 'index.mjs'));

// A copy of the extension, linked to nowhere (127.0.0.1:9), so its panel shows the one-time sign-in and calls nobody.
const copy = mkdtempSync(join(tmpdir(), 'smart-filler-shots-'));
cpSync(join(root, 'filler'), copy, { recursive: true, filter: (p) => !/test-harness|node_modules/.test(p) });
writeFileSync(join(copy, 'connection.json'), JSON.stringify({ site: 'https://weapplywise.com', server: 'http://127.0.0.1:9/ext', key: 'example-key-for-pictures' }));

// chrome://extensions needs a real profile: a throwaway one.
const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'smart-filler-shots-profile-')), { channel: 'chrome', headless: true,
  args: ['--hide-scrollbars', `--load-extension=${copy}`, `--disable-extensions-except=${copy}`, '--disable-features=DisableLoadExtensionCommandLineSwitch'],
  ignoreDefaultArgs: ['--disable-extensions'], viewport: { width: 1100, height: 640 }, deviceScaleFactor: 1, colorScheme: 'light' });
const page = context.pages()[0] ?? await context.newPage();

// Rings an element (also inside Chrome's own pages' shadow DOM) so the picture shows where to click.
const ring = (selectorPath) => page.evaluate((path) => {
  let node = document;
  for (const part of path) node = (node.shadowRoot ?? node).querySelector(part);
  if (node) { node.style.outline = '3px solid #e11d48'; node.style.outlineOffset = '3px'; node.style.borderRadius = '6px'; }
  return Boolean(node);
}, selectorPath);
const shot = async (name) => { await page.waitForTimeout(400); await page.screenshot({ path: join(out, `${name}.png`) }); console.log('saved', name); };

// Smart Filler's id is fixed by its manifest key.
const { createHash } = await import('node:crypto');
const { readFileSync } = await import('node:fs');
const key = JSON.parse(readFileSync(join(copy, 'manifest.json'), 'utf8')).key;
const id = [...createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');

// 2: the extensions page (Developer mode still off, as a person first sees it).
await page.goto('chrome://extensions');
await page.evaluate(() => {
  const toggle = document.querySelector('extensions-manager').shadowRoot.querySelector('extensions-toolbar').shadowRoot.querySelector('#devMode');
  if (toggle.checked) toggle.click();
});
await shot('step-2-extensions');

// 3: Developer mode, switched on.
await page.evaluate(() => {
  const toggle = document.querySelector('extensions-manager').shadowRoot.querySelector('extensions-toolbar').shadowRoot.querySelector('#devMode');
  if (!toggle.checked) toggle.click();
});
await ring(['extensions-manager', 'extensions-toolbar', '#devMode']);
await shot('step-3-developer-mode');

// 4: Load unpacked, and Smart Filler in the list (loaded at start here; a person picks the folder).
await page.evaluate(() => {
  const toolbar = document.querySelector('extensions-manager').shadowRoot.querySelector('extensions-toolbar').shadowRoot;
  const button = toolbar.querySelector('#loadUnpacked');
  if (button) { button.style.outline = '3px solid #e11d48'; button.style.outlineOffset = '3px'; }
});
await shot('step-4-load-unpacked');

// 6: the panel's one-time sign-in, at the side panel's width: its own page from the folder, with a small stand-in for
// Chrome's extension API (this Chrome won't load an unpacked extension from the command line).
await page.setViewportSize({ width: 400, height: 560 });
await page.addInitScript((connection) => {
  const store = {};
  const noop = () => {};
  const event = { addListener: noop, removeListener: noop };
  window.chrome = {
    runtime: { getURL: (p) => (p === 'connection.json' ? `data:application/json,${encodeURIComponent(JSON.stringify(connection))}` : p),
      getManifest: () => ({ version: '3.0.0' }), sendMessage: async () => ({}), onMessage: event },
    storage: { local: { get: async (keys) => Object.fromEntries([].concat(keys).filter((k) => k in store).map((k) => [k, store[k]])),
      set: async (v) => Object.assign(store, v), remove: async (k) => { delete store[k]; } }, onChanged: event },
    tabs: { query: async () => [], onUpdated: event, onActivated: event, get: async () => ({}) },
    webNavigation: { onCompleted: event, onCommitted: event },
    scripting: { executeScript: async () => [] },
  };
}, { site: 'https://weapplywise.com', server: 'http://127.0.0.1:9/ext', key: 'example-key-for-pictures' });
await page.goto(pathToFileURL(join(copy, 'panel', 'panel.html')).href);
await page.waitForSelector('#signin:not([hidden])', { timeout: 10_000 });
await page.fill('#signinEmail', 'you@example.com');
await shot('step-6-sign-in');

// 7: the dashboard's Find new jobs, on a test database with made-up jobs.
const { createApp } = await import(url(root, 'finder', 'src', 'ui.js'));
const { createRunner } = await import(url(root, 'finder', 'src', 'runner.js'));
const { recordCrawled, saveSearch } = await import(url(root, 'finder', 'src', 'db.js'));
const { addPerson, OTHER, OTHER_KEY, KEY, openTestDb } = await import(url(root, 'finder', 'test', 'helpers.js'));
const db = await openTestDb(':memory:');
const person = addPerson(db, OTHER, { key: OTHER_KEY, name: 'Sam Example' });
const now = new Date();
saveSearch(person, { label: 'Software engineer, remote', url: 'https://www.linkedin.com/jobs/search/?keywords=software%20engineer&f_WT=2', maxJobs: 50 }, now);
recordCrawled(person, Array.from({ length: 6 }, (_, i) => ({ url: `https://job-boards.greenhouse.io/example/jobs/${100 + i}`, title: ['Software Engineer', 'Backend Engineer', 'Full Stack Developer', 'Platform Engineer', 'Senior Software Engineer', 'API Engineer'][i],
  company: ['Example Co', 'Sample Labs', 'Demo Inc', 'Acme', 'Test Systems', 'Placeholder Ltd'][i], location: 'Remote, US', source: 'linkedin', searchUrl: null, postedAt: now.toISOString() })), { now, bigTech: [] });
const dir = mkdtempSync(join(tmpdir(), 'smart-filler-shots-db-'));
writeFileSync(join(dir, 'bigTech.json'), '[]');
const runner = createRunner({ config: { root: '/proj' }, cliPath: '/proj/src/cli.js', historyPath: join(dir, 'runs.jsonl'), spawnImpl: () => { throw new Error('no runs'); } });
const app = createApp({ db: db.raw, config: { root: '/proj', dbPath: join(dir, 'jobs.db'), bigTechFile: join(dir, 'bigTech.json') }, runner, schedule: async () => '', accessKey: KEY });
await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
const dash = await context.newPage();
await dash.setExtraHTTPHeaders({ 'X-Job-Apply-Key': OTHER_KEY });
await dash.setViewportSize({ width: 1100, height: 640 });
await dash.goto(`http://127.0.0.1:${app.address().port}/`);
await dash.waitForTimeout(1500);
await dash.evaluate(() => {
  const button = document.querySelector('#find-jobs');
  button.style.outline = '3px solid #e11d48';
  button.style.outlineOffset = '3px';
  button.closest('details').scrollIntoView();
  window.scrollBy(0, -20);
});
await dash.waitForTimeout(400);
await dash.screenshot({ path: join(out, 'step-7-search.png') });
console.log('saved step-7-search');

app.close();
await context.close();
