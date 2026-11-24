// npm run test:workday-live -- --list : every test account and submission. Never prints a password.
import { existsSync } from 'node:fs';
import { liveDir } from './settings.js';
import { openDb } from '../../../accounts/src/store.js';
import { listAll, listSubmissions } from './ledger.js';

const dir = liveDir();
const dbPath = `${dir}/accounts.db`;
if (!existsSync(dbPath)) {
  console.log(`No accounts.db in ${dir} yet. Nothing has been made or submitted.`);
  process.exit(0);
}
const db = await openDb(dbPath, 'live-test');
console.log('Accounts (test email only):');
for (const a of listAll(db)) {
  console.log(`  ${a.company || '-'} | ${a.site || a.site_key} | ${a.email} | made ${a.created_at} | ${a.status}`);
}
console.log('Submissions:');
for (const s of listSubmissions(db)) {
  console.log(`  ${s.company || '-'} | ${s.url} | ${s.email} | submitted ${s.submitted_at} | ${s.confirmation}`);
}
