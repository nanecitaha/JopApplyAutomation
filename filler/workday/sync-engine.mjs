// Copies the page-by-page filler's engine and the account creator into the extension (filler/workday/engine/ and
// filler/workday/accounts/), so Smart Filler fills Workday and makes accounts exactly the way the server does
// (docs/phase-3-workday.md, docs/site-accounts.md). Run after changing any of these files in smart-filler/src or
// accounts/src:
//   node filler/workday/sync-engine.mjs
// smart-filler/test/extension-workday.test.js fails when a copy differs from its source.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ENGINE = ['engine.js', 'page.js', 'recovery.js', 'audit.js', 'answers.js', 'agent.js'];
export const ACCOUNTS = ['signup.js', 'passwords.js'];

const here = dirname(fileURLToPath(import.meta.url));
export const FROM = join(here, '..', '..', 'smart-filler', 'src');
export const TO = join(here, 'engine');
export const ACCOUNTS_FROM = join(here, '..', '..', 'accounts', 'src');
export const ACCOUNTS_TO = join(here, 'accounts');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(TO, { recursive: true });
  mkdirSync(ACCOUNTS_TO, { recursive: true });
  for (const file of ENGINE) copyFileSync(join(FROM, file), join(TO, file));
  for (const file of ACCOUNTS) copyFileSync(join(ACCOUNTS_FROM, file), join(ACCOUNTS_TO, file));
  console.log(`Copied ${ENGINE.length} files into filler/workday/engine and ${ACCOUNTS.length} into filler/workday/accounts.`);
}
