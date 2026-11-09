#!/usr/bin/env node
// node smart-filler/src/cli.js fill <job or apply URL> [--submit] [--no-ai] [--resume file] [--headless] [--server URL]
//
// Fills the application page by page in your Chrome (its own profile, shared with the account creator) and stops at
// Review. Nothing is submitted unless you pass --submit. A site that wants an account gets one from the account creator,
// or is signed in to with the account saved for it.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ROOT, loadConfig } from '../../accounts/src/config.js';
import { createGmail, loadCredentials, waitForVerification } from '../../accounts/src/gmail.js';
import { createAccount } from '../../accounts/src/signup.js';
import { findAccount, openDb, profileFromBank, saveAccount, siteKeyOf } from '../../accounts/src/store.js';
import { classifyUrl } from '../../finder/src/shared/ats.js';
import { loadBank, serverApi } from './answers.js';
import { fillApplication, signInWith } from './engine.js';

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  submit: { type: 'boolean', default: false }, 'no-ai': { type: 'boolean', default: false }, headless: { type: 'boolean', default: false },
  resume: { type: 'string' }, server: { type: 'string', default: 'http://127.0.0.1:5070' }, company: { type: 'string' },
} });
const [command, url] = positionals;

const post = async (base, path, body) => {
  try {
    const r = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return await r.json();
  } catch (e) {
    return { ok: false, message: `the server at ${base} is not answering` };
  }
};

async function fill() {
  if (!url) throw new Error('Give the job or apply page address.');
  const config = loadConfig();
  const app = JSON.parse(readFileSync(resolve(ROOT, 'private', 'config.json'), 'utf8'));
  let resume = resolve(values.resume || resolve(ROOT, app.backup_resume_path || 'private/resume-backup.pdf'));
  if (!existsSync(resume)) throw new Error(`No resume at ${resume}. Pass --resume <file>.`);
  const db = await openDb(config.dbPath);
  const bank = loadBank(db);
  // Sites show the uploaded file's name to recruiters: send it as First_Last_Resume.pdf, not resume-backup.pdf.
  const nameOf = (id) => String(bank[id]?.answer || '').trim().replace(/[^\p{L}\p{N}-]+/gu, '');
  if (nameOf('first_name') && nameOf('last_name')) {
    const dir = resolve(ROOT, 'data', 'smart-filler', 'upload');
    mkdirSync(dir, { recursive: true });
    const named = resolve(dir, `${nameOf('first_name')}_${nameOf('last_name')}_Resume${extname(resume) || '.pdf'}`);
    copyFileSync(resume, named);
    resume = named;
  }
  const api = serverApi(values.server);
  // Jobs and schools for Work Experience / Education: private/experience.json (see smart-filler/experience.example.json).
  const expFile = resolve(ROOT, 'private', 'experience.json');
  const experience = existsSync(expFile) ? JSON.parse(readFileSync(expFile, 'utf8')) : null;
  if (!experience) console.log('  No private/experience.json: Work Experience and Education will be left for you.');
  let gmail = null;
  try { gmail = createGmail(loadCredentials(config.gmailFile)); } catch { /* sites that email a code will wait for you */ }

  const signIn = async (page, state) => {
    const siteKey = siteKeyOf(page.url());
    const saved = config.email && findAccount(db, siteKey, config.email);
    if (saved?.password) {
      const r = await signInWith(page, state, config.email, saved.password);
      if (!r.verify) return r;
      // Verify first: open the link from the site's email (sent when the account was made), then sign in again.
      const where = { siteKey, site: saved.site, company: saved.company, email: config.email, signupUrl: saved.signup_url };
      if (!gmail) {
        saveAccount(db, { ...where, status: 'needs_human', reason: 'Verify the account with the link in its email.' });
        return { ok: false, reason: `${siteKey} wants the account verified first. Click the link in its email, then run this again (or connect Gmail: node accounts/src/cli.js gmail-setup).` };
      }
      console.log('  The site wants the account verified: looking in Gmail for its email…');
      const since = new Date(new Date(saved.created_at).getTime() - 10 * 60_000);
      const mail = await waitForVerification(gmail, { since, hostHint: siteKey, company: values.company || saved.company || '', want: 'link', timeoutMs: 120_000 });
      if (!mail?.link) return { ok: false, reason: 'No verification email with a link turned up in Gmail.' };
      console.log(`  Opening the link in "${mail.subject}"`);
      await page.goto(mail.link, { waitUntil: 'domcontentloaded' });
      await new Promise((r) => setTimeout(r, 4000));
      saveAccount(db, { ...where, status: 'verified', reason: `Verified with the link in "${mail.subject}".` });
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      return { ok: true };
    }
    if (!config.email) return { ok: false, reason: 'The site wants an account. Set "accounts": { "email": ... } in private/config.json.' };
    console.log(`  No account on ${siteKey} yet: creating one.`);
    const r = await createAccount(page, { url: page.url(), stay: true, email: config.email, profile: profileFromBank(db), acceptTerms: config.acceptTerms,
      readEmail: gmail && ((o) => waitForVerification(gmail, { ...o, company: values.company || '' })), log: (t) => console.log(`    ${t}`) });
    saveAccount(db, { siteKey, site: classifyUrl(url)?.ats ?? null, company: values.company ?? null, email: config.email, password: r.password, status: r.status, reason: r.reason, signupUrl: page.url() });
    console.log(`  Account: ${r.status}. ${r.reason}`);
    return ['verified', 'created', 'not_needed'].includes(r.status) ? { ok: true } : { ok: false, status: r.status === 'closed' ? 'closed' : 'needs_human', reason: `Account: ${r.reason}` };
  };

  const { chromium } = await import('playwright-core');
  const ctx = await chromium.launchPersistentContext(config.profileDir, { channel: 'chrome', headless: values.headless, viewport: { width: 1280, height: 900 } });
  const page = ctx.pages()[0] || (await ctx.newPage());
  // A copy of every page as filled, for checking what the site kept: data/smart-filler/pages/<run>/<n>-<step>.html
  const run = `${new Date().toISOString().replace(/[:.]/g, '-')}-${siteKeyOf(url)}`;
  const pagesDir = resolve(ROOT, 'data', 'smart-filler', 'pages', run);
  let pageNo = 0;
  const snapshot = async (label) => {
    mkdirSync(pagesDir, { recursive: true });
    writeFileSync(join(pagesDir, `${String(++pageNo).padStart(2, '0')}-${label.replace(/[^\w]+/g, '-')}.html`), await page.content().catch(() => ''));
  };
  // The resume tailored to this job, made by the server from the posting (as the extension does); the backup otherwise.
  const onJobPage = async (state) => {
    const jd = await page.evaluate(() => document.body.innerText).catch(() => state.body);
    const stack = await post(values.server, '/tech-stack', { url, jd });
    if (!stack.ok) { console.log(`  Resume: backup (${stack.message || 'no tech stack'})`); return null; }
    const res = await fetch(`${values.server}/tailor`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobUrl: url, techStack: stack.tools, jd, pageTitle: state.title }) });
    if (!res.ok) { console.log(`  Resume: backup (the server could not make one, HTTP ${res.status})`); return null; }
    const source = res.headers.get('X-Resume-Source') || 'tailored';
    const dir = resolve(ROOT, 'data', 'smart-filler', 'upload', run);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, basename(resume));
    writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    const note = res.headers.get('X-Resume-Note') || res.headers.get('X-Resume-Location') || '';
    console.log(`  Resume: ${source}${source === 'tailored' ? ` for ${stack.tools.slice(0, 8).join(', ')}` : ''}${note ? ` (${note})` : ''}`);
    return file;
  };
  const r = await fillApplication(page, { url, bank, resume, experience, snapshot, onJobPage, submit: values.submit, signIn,
    ai: values['no-ai'] ? null : (questions) => api.aiAnswer(questions, url),
    jobCheck: (questions) => api.jobCheck(questions),
    log: (t) => console.log(`  ${t}`) });

  for (const p of r.pages) {
    console.log(`\n${p.step}`);
    for (const f of p.fields) console.log(`  ${f.status.padEnd(8)} ${(f.source || '').padEnd(6)} ${f.question.slice(0, 70)}${f.answer ? ` = ${String(f.answer).slice(0, 50)}` : ''}${f.reason ? `  (${f.reason})` : ''}${f.status === 'unknown' && f.options?.length ? `\n           choices: ${f.options.join(' | ')}` : ''}`);
  }
  console.log(`\n${r.status}: ${r.reason}`);
  const dir = resolve(ROOT, 'data', 'smart-filler');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${siteKeyOf(url)}.json`);
  writeFileSync(file, JSON.stringify({ url, ...r }, null, 2));
  console.log(`Report: ${file}`);
  if (r.status === 'needs_human' || r.status === 'failed') {
    await page.screenshot({ path: file.replace(/\.json$/, '.png'), fullPage: true }).catch(() => {});
    console.log(`Screenshot: ${file.replace(/\.json$/, '.png')}`);
    writeFileSync(file.replace(/\.json$/, '.html'), await page.content().catch(() => ''));
  }
  if (!values.headless && r.status !== 'submitted') {
    console.log('The window stays open so you can look it over or finish it. Close it when you are done.');
    await new Promise((done) => { ctx.on('close', done); setTimeout(done, 30 * 60_000); });
  }
  await ctx.close().catch(() => {});
}

async function main() {
  if (command === 'fill') return fill();
  console.log('Usage: node smart-filler/src/cli.js fill <url> [--submit] [--no-ai] [--resume file] [--headless] [--server URL] [--company X]');
}

main().catch((e) => { console.error(e.message); process.exit(1); });
