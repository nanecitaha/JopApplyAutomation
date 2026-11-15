// Fill-only test of the AI on real application forms. NEVER clicks Submit, Next or Apply.
// It works on a copy of the database, so job statuses and your answer bank don't change. Resumes aren't uploaded, because
// attaching one sends the file to the site. It makes real, paid AI calls and reports what they cost.
// Run from the project folder: node --no-warnings filler/test-harness/ai-fill-test.js [--limit 10] [--url <apply url>]... [--standard "text"]
const { chromium } = require('playwright');
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '../..');
const EXT = path.join(ROOT, 'filler');
const PORT = 5973;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const argv = process.argv.slice(2);
const opt = name => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : null; };
const urls = argv.flatMap((a, i) => (a === '--url' ? [argv[i + 1]] : []));
const LIMIT = Number(opt('limit') || 10);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jobapply-fill-'));
const OUT = path.join(ROOT, 'data', 'fill-tests', new Date().toISOString().replace(/[:.]/g, '-'));
fs.mkdirSync(OUT, { recursive: true });

const dbPath = path.join(TMP, 'jobs.db');
execFileSync('sqlite3', [path.join(ROOT, 'data/jobs.db'), `.backup '${dbPath}'`]);
const settings = JSON.parse(fs.readFileSync(path.join(ROOT, 'private/config.json'), 'utf8'));
const configPath = path.join(TMP, 'config.json');
fs.writeFileSync(configPath, JSON.stringify({ ...settings, output_dir: path.join(TMP, 'resumes'), db_path: dbPath }));
const copy = new DatabaseSync(dbPath);
if (opt('standard') !== null) copy.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('standard_answers', ?)").run(JSON.stringify(opt('standard')));
const include = JSON.parse(copy.prepare("SELECT value FROM settings WHERE key = 'title_include'").get()?.value || '[]');
const jobs = urls.length ? urls.map(u => ({ apply_url: u, company: '', title: '' })) : copy.prepare(`
  SELECT j.apply_url, j.company, j.title FROM jobs j JOIN job_details d ON d.url = j.url
  WHERE j.closed_at IS NULL AND j.manual_only = 0 AND j.region = 'us' AND j.status = 'New' AND d.description <> '' ORDER BY j.first_seen`).all()
  .filter(j => include.some(t => j.title.toLowerCase().includes(t.toLowerCase()))).slice(0, LIMIT);
copy.close();

(async () => {
  const server = spawn(path.join(ROOT, 'server/venv/bin/python'), ['server/server.py'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), JOB_APPLY_CONFIG: configPath, JOB_APPLY_KEY: 'e2e-test-key' }, stdio: 'ignore' });
  process.on('exit', () => server.kill());
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`http://localhost:${PORT}/test`)).ok) break; } catch (e) { /* not up yet */ }
    await sleep(200);
  }
  const ctx = await chromium.launchPersistentContext(path.join(TMP, 'profile'), { headless: !argv.includes('--headed'), channel: 'chromium', viewport: { width: 1280, height: 1000 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extId = sw.url().split('/')[2];
  await sw.evaluate(async base => { await chrome.storage.local.set({ settings: { tailorUrl: base, accessKey: 'e2e-test-key', resumeMode: 'off', useAi: true, autoRun: false, threshold: 0.6, tailorTimeout: 60, displayResumePath: false, autoDelay: 15 } }); }, `http://localhost:${PORT}`);
  // --unfocused acts like the real side panel: it holds the focus, so the page never gets real focus events.
  if (argv.includes('--unfocused')) await ctx.addInitScript(() => {
    for (const type of ['focus', 'blur', 'focusin', 'focusout']) window.addEventListener(type, e => { if (e.isTrusted) e.stopImmediatePropagation(); }, true);
  });
  const panel = await ctx.newPage();
  await panel.goto(`chrome-extension://${extId}/panel/panel.html`);
  await sleep(1500);

  const report = [];
  for (const job of jobs) {
    const form = await ctx.newPage();
    const entry = { url: job.apply_url, company: job.company, title: job.title };
    try {
      await form.goto(job.apply_url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await sleep(4000);
      await form.bringToFront();
      await panel.evaluate(() => { document.getElementById('status').textContent = ''; document.getElementById('runBtn').click(); });
      for (let i = 0; i < 300; i++) {
        await sleep(500);
        if (await panel.evaluate(() => !document.getElementById('runBtn').disabled && !!document.getElementById('status').textContent && !/…/.test(document.getElementById('status').textContent))) break;
      }
      entry.status = await panel.evaluate(() => document.getElementById('status').textContent);
      entry.blockers = await panel.evaluate(() => document.getElementById('blockers').innerText);
      entry.aiMessage = await panel.evaluate(() => [...document.querySelectorAll('#ai .blocker')].map(e => e.innerText).join(' '));
      entry.items = await panel.evaluate(() => items.map(i => ({ question: i.question, kind: i.kind, status: i.status, required: i.required, answer: i.answer || i.value || '', note: i.aiNote || '', options: (i.options || []).length })));
      const menus = await form.evaluate(() => [...document.querySelectorAll('[role="option"], [class*="__option" i]')].filter(e => e.getClientRects().length).map(e => e.innerText.slice(0, 30)));
      entry.openMenus = menus.length;
      entry.menuText = menus.slice(0, 4);

      entry.finalValues = (await panel.evaluate(async () => (await sendAll({ type: 'state' })).flatMap(r => r.res.items || []))).map(f => ({ q: f.question, a: f.answer, source: f.source, required: f.required, sensitive: f.sensitive }));
      await form.screenshot({ path: path.join(OUT, `${report.length + 1}.png`), fullPage: true }).catch(() => {});
    } catch (e) { entry.error = e.message; }
    report.push(entry);
    await form.close();
    const t = entry.finalValues || [];
    const blank = t.filter(f => f.required && !f.a);
    console.log(`${String(report.length).padStart(2)}. ${job.company} | ${job.title}: ${t.length} fields, ${t.filter(f => f.source === 'ai').length} AI, ${blank.length} required blank, ${entry.openMenus || 0} menus open${entry.error ? ` ERROR ${entry.error}` : ''}`);
  }
  await ctx.close();
  const d = new DatabaseSync(dbPath);
  const cost = d.prepare("SELECT COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS total FROM ai_usage WHERE created_at > '2026-11-05T18:30'").get();
  const all = d.prepare('SELECT COALESCE(SUM(cost_usd), 0) AS total FROM ai_usage').get().total;
  d.close();
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ all }, null, 0).slice(0, 0) + JSON.stringify(report, null, 2));
  console.log(`\nReport: ${OUT}/report.json\nAI calls this copy's total cost: $${all.toFixed(4)} (includes $ already spent before this run). ${cost.calls} calls.`);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
