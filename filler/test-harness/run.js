// Fill-test the extension on real application pages from a CSV. Never clicks Next/Submit.
//
// Usage (from the job-filler folder):
//   npm i playwright && npx playwright install chromium
//   node test-harness/run.js --csv jobs_by_platform.csv --limit 20 --tiers 1,2 [--bank answer-bank.json] [--resume my.pdf] [--headless]
//
// Output: test-harness/results/<timestamp>/results.csv, questions.json (every question seen) and a screenshot per job.

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => {
  if (v.startsWith('--')) a.push([v.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return a;
}, []));
const CSV = args.csv || 'jobs_by_platform.csv';
const LIMIT = Number(args.limit || 20);
const TIERS = String(args.tiers || '1,2').split(',').map(s => s.trim());
const PLATFORMS = args.platforms ? String(args.platforms).split(',').map(s => s.trim().toLowerCase()) : null;
const EXT = path.resolve(__dirname, '..');
const OUT = path.join(__dirname, 'results', new Date().toISOString().replace(/[:.]/g, '-'));

function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter(r => r.length > 1).map(r => Object.fromEntries(head.map((h, i) => [h, r[i] || ''])));
}
const csvCell = v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  let jobs = parseCsv(fs.readFileSync(CSV, 'utf8'));
  if (jobs[0] && 'Automation Tier' in jobs[0]) jobs = jobs.filter(j => TIERS.includes(j['Automation Tier'].trim()[0]));
  if (PLATFORMS) jobs = jobs.filter(j => PLATFORMS.includes((j.Platform || '').toLowerCase()));
  jobs = jobs.filter(j => /^https?:/.test(j['Apply URL'])).slice(0, LIMIT);
  if (!jobs.length) { console.log('No jobs matched the filters.'); return; }
  fs.mkdirSync(OUT, { recursive: true });

  const ctx = await chromium.launchPersistentContext(path.join(OUT, 'profile'), {
    headless: !!args.headless, channel: 'chromium', viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`]
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extId = sw.url().split('/')[2];
  await sleep(1000);

  const bankData = args.bank ? JSON.parse(fs.readFileSync(args.bank, 'utf8')) : null;
  const fixed = args.resume ? { name: path.basename(args.resume), type: /\.docx$/i.test(args.resume) ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'application/pdf', b64: fs.readFileSync(args.resume).toString('base64') } : null;
  await sw.evaluate(async ({ bankData, fixed }) => {
    if (bankData) await chrome.storage.local.set({ bank: bankData });
    // No server: the panel would load the real answer bank from it over this test bank, and ask the paid AI.
    const s = { resumeMode: fixed ? 'fixed' : 'off', tailorUrl: 'http://127.0.0.1:9', tailorTimeout: 60, threshold: 0.6, autoRun: false, useAi: false };
    await chrome.storage.local.set(fixed ? { settings: s, fixedResume: fixed } : { settings: s });
  }, { bankData, fixed });

  const panel = await ctx.newPage();
  await panel.goto(`chrome-extension://${extId}/panel/panel.html`);
  const results = [];
  const questions = []; // every question seen, for measuring matching offline

  for (const [n, job] of jobs.entries()) {
    const name = (job['Company & Title'] || job['Apply URL']).slice(0, 80);
    const r = { n: n + 1, job: name, platform: job.Platform || '', url: job['Apply URL'] };
    console.log(`[${n + 1}/${jobs.length}] ${name}`);
    const page = await ctx.newPage();
    try {
      await page.goto(job['Apply URL'], { waitUntil: 'domcontentloaded', timeout: 45000 });
      await sleep(4000);
      const tabId = await sw.evaluate(async u => {
        const tabs = await chrome.tabs.query({});
        return (tabs.find(t => t.url === u) || tabs.filter(t => /^https?:/.test(t.url || '')).pop()).id;
      }, page.url());

      const runOnce = async () => {
        await panel.evaluate(id => { chrome.tabs.query = async () => [{ id, url: 'https://x/' }]; }, tabId);
        await panel.evaluate(() => run());
        return panel.evaluate(() => ({ items: items.map(i => ({ s: i.status, q: i.question, k: i.kind, o: i.options || [] })),
          blockers: document.getElementById('blockers').innerText.trim(), resume: document.getElementById('resume').innerText.trim(),
          status: document.getElementById('status').textContent }));
      };
      let res = await runOnce();
      if (!res.items.length) {
        // Many job pages need an Apply click before the form shows.
        const btn = page.locator('a, button').filter({ hasText: /^\s*(apply( for this job| now| to this job)?|i'm interested)\s*$/i }).first();
        if (await btn.count()) { await btn.click({ timeout: 5000 }).catch(() => {}); await sleep(4000); res = await runOnce(); r.clickedApply = 'yes'; }
      }
      const count = s => res.items.filter(i => s.includes(i.s)).length;
      Object.assign(r, { fields: res.items.length, filled: count(['filled']), fuzzy: count(['fuzzy', 'site-fuzzy']), site: count(['site']),
        needs: count(['needs', 'unknown']), failed: count(['failed']),
        blockers: res.blockers.replace(/\s+/g, ' '), resume: res.resume.replace(/\s+/g, ' ').slice(0, 200),
        failedFields: res.items.filter(i => i.s === 'failed').map(i => `${i.k}: ${i.q}`).join(' | ').slice(0, 500),
        unknownFields: res.items.filter(i => i.s === 'unknown').map(i => i.q).join(' | ').slice(0, 800), error: '' });
      questions.push(...res.items.map(i => ({ job: n + 1, platform: r.platform, question: i.q, kind: i.k, options: i.o, status: i.s })));
      await page.screenshot({ path: path.join(OUT, `${String(n + 1).padStart(2, '0')}.png`), fullPage: true }).catch(() => {});
    } catch (e) {
      r.error = String(e.message).split('\n')[0];
    }
    results.push(r);
    await page.close().catch(() => {});
    await sleep(3000);
  }

  const cols = ['n', 'job', 'platform', 'fields', 'filled', 'fuzzy', 'site', 'needs', 'failed', 'blockers', 'resume', 'clickedApply', 'failedFields', 'unknownFields', 'error', 'url'];
  fs.writeFileSync(path.join(OUT, 'results.csv'), [cols.join(','), ...results.map(r => cols.map(c => csvCell(r[c] ?? '')).join(','))].join('\n'));
  fs.writeFileSync(path.join(OUT, 'questions.json'), JSON.stringify(questions, null, 1));
  await ctx.close();
  console.log(`\nDone. Results: ${path.join(OUT, 'results.csv')}`);
})().catch(e => { console.error(e); process.exit(1); });
