#!/usr/bin/env node
// node accounts/src/cli.js create <sign-up or job URL> [--company Acme] [--headless]
// node accounts/src/cli.js list
// node accounts/src/cli.js gmail-setup --client-id ... --client-secret ...
// node accounts/src/cli.js gmail-check            (prints the subjects of mail from the last hour: tests the connection)
import { parseArgs } from 'node:util';
import { classifyUrl } from '../../finder/src/shared/ats.js';
import { loadConfig } from './config.js';
import { createGmail, loadCredentials, setupGmail, waitForVerification } from './gmail.js';
import { passwordRef, readPassword } from './secrets.js';
import { createAccount } from './signup.js';
import { findAccount, listAccounts, openDb, profileFromBank, saveAccount, siteKeyOf } from './store.js';

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  company: { type: 'string' }, headless: { type: 'boolean', default: false }, force: { type: 'boolean', default: false },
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
  if (known && ['verified', 'created', 'exists'].includes(known.status) && !values.force) {
    console.log(`Already have an account on ${siteKey} (${known.status}). Use --force to try again.`);
    return;
  }
  const password = readPassword(config);
  let gmail = null;
  try { gmail = createGmail(loadCredentials(config.gmailFile)); } catch (e) { console.log(`${e.message}\nContinuing without reading email.`); }
  const { chromium } = await import('playwright-core');
  const ctx = await chromium.launchPersistentContext(config.profileDir, { channel: 'chrome', headless: values.headless, viewport: { width: 1280, height: 900 } });
  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    const result = await createAccount(page, { url, email: config.email, password, profile: profileFromBank(db), acceptTerms: config.acceptTerms,
      readEmail: gmail && ((o) => waitForVerification(gmail, { ...o, company: values.company || '' })), log: (t) => console.log(`  ${t}`) });
    saveAccount(db, { siteKey, site: classifyUrl(url)?.ats ?? null, company: values.company ?? null, email: config.email, passwordRef: passwordRef(config), status: result.status, reason: result.reason, signupUrl: url });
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

async function main() {
  if (command === 'create') return create();
  if (command === 'list') return list();
  if (command === 'gmail-setup') {
    if (!values['client-id'] || !values['client-secret']) throw new Error('Needs --client-id and --client-secret from a Google Cloud "Desktop app" OAuth client.');
    await setupGmail({ clientId: values['client-id'], clientSecret: values['client-secret'], file: config.gmailFile });
    return console.log(`Gmail connected (read-only). Saved to ${config.gmailFile}.`);
  }
  if (command === 'gmail-check') {
    const mails = await createGmail(loadCredentials(config.gmailFile)).recent(new Date(Date.now() - 3600_000));
    return console.log(mails.length ? mails.map((m) => `${new Date(m.date).toLocaleTimeString()}  ${m.subject}`).join('\n') : 'Connected. No mail in the last hour.');
  }
  console.log('Commands: create <url> [--company X] [--headless] [--force], list, gmail-setup --client-id X --client-secret Y, gmail-check');
}

main().catch((e) => { console.error(e.message); process.exit(1); });
