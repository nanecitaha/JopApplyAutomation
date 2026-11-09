// Probe: tries the real filler on many job pages without applying anywhere, to find layouts it can't handle yet.
//
// For each job it runs the filler in a fresh headless browser (no saved sign-ins) with a made-up test person:
// - a sign-up or sign-in page: it stops there and reads the form (email, password boxes, password rules, terms box,
//   Create Account button). Nothing is typed into it and no account is made.
// - a guest application: it fills the first page as the test person (dry run) and stops before Next. Nothing is sent.
// No AI is used and the app's server isn't needed.
//
// Usage (from the project folder):
//   node smart-filler/probe/probe.mjs --csv <file with job URLs> [--match myworkdayjobs] [--limit 65] [--parallel 3]
// Writes data/smart-filler/probe/<time>/results.json and summary.md.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';
import { readRules } from '../../accounts/src/passwords.js';
import { M } from '../src/answers.js';
import { fillApplication } from '../src/engine.js';

const ROOT = resolve(import.meta.dirname, '../..');
const { values } = parseArgs({ options: {
  csv: { type: 'string' }, match: { type: 'string', default: 'myworkday' }, limit: { type: 'string', default: '100' },
  parallel: { type: 'string', default: '3' }, out: { type: 'string' },
} });
if (!values.csv) { console.log('Usage: node smart-filler/probe/probe.mjs --csv <file> [--match myworkdayjobs] [--limit 65] [--parallel 3]'); process.exit(1); }

const urls = [...new Set(readFileSync(values.csv, 'utf8').match(/https?:\/\/[^\s",]+/g) || [])]
  .filter((u) => u.includes(values.match)).slice(0, Number(values.limit));
const outDir = values.out || resolve(ROOT, 'data', 'smart-filler', 'probe', new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(outDir, { recursive: true });

// The made-up test person. Nothing here is anyone's real detail.
function testBank() {
  const bank = M.seedBank().entries;
  const fake = { first_name: 'Testy', last_name: 'Tester', full_name: 'Testy Tester', email: 'testy.tester@example.com', phone: '(555) 555-0123',
    city: 'Springfield', state: 'CA', address: '1 Test St', zip: '90000', how_heard: 'Indeed', work_auth: 'Yes', sponsorship: 'No' };
  for (const [id, a] of Object.entries(fake)) if (bank[id]) bank[id].answer = a;
  const add = (id, q, answer) => { bank[id] = { id, q, aliases: [M.normalize(q)], notAliases: [], answer, hints: [], verify: false, options: [], uses: 1 }; };
  add('t_device', 'Phone Device Type', 'Mobile');
  add('t_country', 'Country', 'United States of America');
  add('t_before', 'Have you ever worked for this company before?', 'No');
  return bank;
}

// What a sign-up or sign-in page offers the account creator. Reads only.
async function readAccountPage(page, state) {
  const body = state.body || '';
  const rules = readRules(body);
  const email = state.fields.some((f) => f.kind === 'text' && (f.type === 'email' || /e-?mail/i.test(f.question)));
  const terms = state.fields.find((f) => f.kind === 'checkbox' && /agree|terms|privacy|policy|consent|read and understood/i.test(f.question));
  const create = state.buttons.find((b) => /^create account$|^create my account$|^sign up$|^register$/i.test(b.label) || /createAccountSubmitButton/.test(b.auto));
  const signIn = state.buttons.find((b) => /signInSubmitButton/.test(b.auto) || /^sign ?in$/i.test(b.label));
  const captcha = state.captcha;
  return {
    kind: state.passwords.length >= 2 ? 'sign_up' : 'sign_in',
    email, passwords: state.passwords.length, rules: JSON.stringify(rules), terms: !!terms, termsText: terms?.question?.slice(0, 120) || '',
    create: create?.label || '', signIn: signIn?.label || '', captcha,
    ready: state.passwords.length >= 2 ? email && !!create && !captcha : email && !!signIn,
  };
}

async function probe(browser, url) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  page.setDefaultNavigationTimeout(30000);
  const out = { url, host: new URL(url).hostname, started: Date.now() };
  const log = [];
  try {
    const r = await fillApplication(page, {
      url, bank: testBank(), ai: null, dryRun: true, log: (t) => log.push(t),
      signIn: async (p, state) => { out.account = await readAccountPage(p, state); return { ok: false, status: 'probe_account', reason: 'Probe: stopped at the account page.' }; },
    });
    Object.assign(out, { status: r.status, reason: r.reason, finalUrl: r.url,
      pages: r.pages.map((p) => ({ step: p.step, filled: p.fields.filter((f) => f.status === 'filled').length, left: p.fields.filter((f) => f.required && f.status !== 'filled').map((f) => f.question.slice(0, 70)), fields: p.fields.length })) });
  } catch (e) {
    Object.assign(out, { status: 'crashed', reason: e.message.split('\n')[0] });
  }
  out.seconds = Math.round((Date.now() - out.started) / 1000);
  out.log = log;
  if (!['probe_account', 'dry_run'].includes(out.status) || (out.account && !out.account.ready)) {
    await page.screenshot({ path: join(outDir, `${out.host}.png`) }).catch(() => {});
    writeFileSync(join(outDir, `${out.host}.html`), await page.content().catch(() => ''));
  }
  await ctx.close().catch(() => {});
  return out;
}

// The verdict for one job: works (the filler got to where it should), closed, or a problem to look at.
function verdict(r) {
  if (r.status === 'closed') return 'closed';
  if (r.status === 'probe_account') return r.account?.ready ? 'ok_account' : 'problem_account';
  if (r.status === 'dry_run') return 'ok_guest';
  if (r.status === 'needs_human' && r.pages?.length && /required field/.test(r.reason) && r.pages[0].filled >= 3) return 'ok_guest_some_left';
  return 'problem';
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
const queue = [...urls];
console.log(`Probing ${urls.length} job page(s), ${values.parallel} at a time. Output: ${outDir}`);
await Promise.all(Array.from({ length: Number(values.parallel) }, async () => {
  while (queue.length) {
    const url = queue.shift();
    const r = await probe(browser, url);
    r.verdict = verdict(r);
    results.push(r);
    console.log(`${String(results.length).padStart(3)}/${urls.length} ${r.verdict.padEnd(18)} ${r.host}  ${r.status}: ${(r.reason || '').slice(0, 90)} (${r.seconds}s)`);
    writeFileSync(join(outDir, 'results.json'), JSON.stringify(results, null, 2));
  }
}));
await browser.close();

const by = (v) => results.filter((r) => r.verdict === v);
const line = (r) => `- ${r.host}: ${r.status}. ${(r.reason || '').slice(0, 160)}${r.account ? ` (account: ${r.account.kind}, email ${r.account.email}, button "${r.account.create || r.account.signIn}", captcha ${r.account.captcha})` : ''}`;
const summary = [
  `# Probe of ${results.length} job pages`, '',
  `- Works, account page read: ${by('ok_account').length}`,
  `- Works, guest form filled (dry run): ${by('ok_guest').length + by('ok_guest_some_left').length} (${by('ok_guest_some_left').length} with required questions the test person couldn't answer)`,
  `- Closed: ${by('closed').length}`,
  `- Account page the account creator may not handle: ${by('problem_account').length}`,
  `- Other problems: ${by('problem').length}`, '',
  '## Problems', ...by('problem').map(line), '',
  '## Account pages to check', ...by('problem_account').map(line), '',
  '## Guest forms with questions left', ...by('ok_guest_some_left').map((r) => `- ${r.host}: ${r.pages[0].left.join('; ').slice(0, 200)}`), '',
].join('\n');
writeFileSync(join(outDir, 'summary.md'), summary);
console.log(`\n${summary}`);
