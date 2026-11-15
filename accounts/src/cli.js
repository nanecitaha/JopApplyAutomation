#!/usr/bin/env node
// node accounts/src/cli.js create <sign-up or job URL> [--company Acme] [--headless]
// node accounts/src/cli.js list
// node accounts/src/cli.js password <site or URL> [--show]   (copies that site's password to the clipboard)
// node accounts/src/cli.js gmail-setup --client-id ... --client-secret ...
// node accounts/src/cli.js gmail-check            (prints the subjects of mail from the last hour: tests the connection)
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { classifyUrl } from '../../finder/src/shared/ats.js';
import { loadConfig } from './config.js';
import { createGmail, loadCredentials, setupGmail, waitForVerification } from './gmail.js';
import { createAccount } from './signup.js';
import { findAccount, listAccounts, openDb, profileFromBank, saveAccount, siteKeyOf } from './store.js';

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  company: { type: 'string' }, headless: { type: 'boolean', default: false }, force: { type: 'boolean', default: false }, show: { type: 'boolean', default: false },
  'client-id': { type: 'string' }, 'client-secret': { type: 'string' },
} });
const [command, url] = positionals;
const config = loadConfig();

async function create() {
  if (!url) throw new Error('Give the sign-up page (or the job\'s apply page) address.');
  if (!config.email) throw new Error('Set "accounts": { "email": "..." } in private/config.json first.');
  const db = await openDb(config.dbPath);
  const siteKey = siteKeyOf(url);
  const known = findAccount(db, siteKey, config.email);
  if (known && ['verified', 'created', 'exists', 'not_needed'].includes(known.status) && !values.force) {
    console.log(`Already handled ${siteKey} (${known.status}). Use --force to try again.`);
    return;
  }
  let gmail = null;
  try { gmail = createGmail(loadCredentials(config.gmailFile)); } catch (e) { console.log(`${e.message}\nContinuing without reading email.`); }
  const { chromium } = await import('playwright-core');
  const ctx = await chromium.launchPersistentContext(config.profileDir, { channel: 'chrome', headless: values.headless, viewport: { width: 1280, height: 900 } });
  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    const result = await createAccount(page, { url, email: config.email, profile: profileFromBank(db), acceptTerms: config.acceptTerms,
      readEmail: gmail && ((o) => waitForVerification(gmail, { ...o, company: values.company || '' })), log: (t) => console.log(`  ${t}`) });
    saveAccount(db, { siteKey, site: classifyUrl(url)?.ats ?? null, company: values.company ?? null, email: config.email, password: result.password, status: result.status, reason: result.reason, signupUrl: url });
    console.log(`${siteKey}: ${result.status}. ${result.reason}`);
    if (result.status === 'needs_human') console.log('The window stays open for 2 minutes so you can finish it yourself.'), await new Promise((r) => setTimeout(r, 120_000));
  } finally {
    await ctx.close();
  }
}

async function list() {
  const db = await openDb(config.dbPath);
  for (const a of listAccounts(db)) console.log(`${a.status.padEnd(11)} ${a.site_key.padEnd(40)} ${a.company || ''}  ${a.reason || ''}`);
}

async function password() {
  if (!url) throw new Error('Give the site, like acme.wd5.myworkdayjobs.com, or any address on it.');
  const db = await openDb(config.dbPath);
  const siteKey = url.includes('/') ? siteKeyOf(url.startsWith('http') ? url : `https://${url}`) : url.toLowerCase().replace(/^www\./, '');
  const a = findAccount(db, siteKey, config.email);
  if (!a?.password) throw new Error(`No saved password for ${siteKey}.`);
  if (values.show) return console.log(`${siteKey}\n  email:    ${a.email}\n  password: ${a.password}`);
  execFileSync('pbcopy', { input: a.password });
  console.log(`${siteKey} (${a.email}): password copied to the clipboard.`);
}

async function clearHold() {
  if (!url || !config.email) throw new Error('Give the Workday site URL and configure the account email first.');
  const siteKey = siteKeyOf(url);
  const db = await openDb(config.dbPath);
  const account = findAccount(db, siteKey, config.email);
  if (account?.status !== 'account_issue') return console.log('No account hold for that site and configured email.');
  // This person's jobs held for the account (their own status on each shared posting).
  const jobs = db.prepare("SELECT j.url, j.apply_url FROM user_jobs u JOIN jobs j ON j.url = u.url WHERE u.user_id = ? AND u.status = 'AccountIssue'").all(db.uid);
  db.exec('BEGIN IMMEDIATE');
  try {
    saveAccount(db, { siteKey, email: config.email, status: 'exists', reason: 'Account hold cleared by user.' });
    const requeue = db.prepare("UPDATE user_jobs SET status = 'New', updated_at = ? WHERE user_id = ? AND url = ? AND status = 'AccountIssue'");
    let queued = 0;
    for (const job of jobs) if (siteKeyOf(job.apply_url || job.url) === siteKey) queued += Number(requeue.run(new Date().toISOString(), db.uid, job.url).changes);
    db.exec('COMMIT');
    console.log(`Account hold cleared. ${queued} job(s) returned to New.`);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function main() {
  if (command === 'create') return create();
  if (command === 'list') return list();
  if (command === 'clear-hold') return clearHold();
  if (command === 'password') return password();
  if (command === 'gmail-setup') {
    if (!values['client-id'] || !values['client-secret']) throw new Error('Needs --client-id and --client-secret from a Google Cloud "Desktop app" OAuth client.');
    await setupGmail({ clientId: values['client-id'], clientSecret: values['client-secret'], file: config.gmailFile });
    return console.log(`Gmail connected (read-only). Saved to ${config.gmailFile}.`);
  }
  if (command === 'gmail-check') {
    const mails = await createGmail(loadCredentials(config.gmailFile)).recent(new Date(Date.now() - 3600_000));
    return console.log(mails.length ? mails.map((m) => `${new Date(m.date).toLocaleTimeString()}  ${m.subject}`).join('\n') : 'Connected. No mail in the last hour.');
  }
  console.log('Commands: create <url> [--company X] [--headless] [--force], list, clear-hold <site URL>, password <site> [--show], gmail-setup --client-id X --client-secret Y, gmail-check');
}

main().catch((e) => { console.error(e.message); process.exit(1); });
