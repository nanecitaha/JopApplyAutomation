import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findAccount, saveAccount } from '../../accounts/src/store.js';
import { ADMIN, openTestDb } from '../../finder/test/helpers.js';

test('a held account skips the filler and clearing it requeues only that site', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'account-hold-'));
  const db = await openTestDb(join(temp, 'jobs.db'));
  const site = 'acme.wd1.myworkdayjobs.com';
  const other = 'other.wd1.myworkdayjobs.com';
  const url = 'https://' + site + '/careers/job/1';
  const otherUrl = 'https://' + other + '/careers/job/2';
  const email = 'test@example.test';
  try {
    const config = join(temp, 'config.json');
    const resume = join(temp, 'resume.pdf');
    writeFileSync(resume, '%PDF fixture');
    writeFileSync(config, JSON.stringify({ accounts: { email }, db_path: join(temp, 'jobs.db'), backup_resume_path: resume }));
    saveAccount(db, { siteKey: site, email, status: 'account_issue', reason: 'Account locked.' });
    saveAccount(db, { siteKey: other, email, status: 'account_issue' });
    saveAccount(db, { siteKey: site, email: 'second@example.test', status: 'account_issue' });
    const insert = (u) => {
      db.prepare("INSERT INTO jobs (url, ats, board, title, first_seen, last_seen) VALUES (?, 'workday', 'fixture', 'Engineer', '2026-01-01', '2026-01-01')").run(u);
      db.prepare("INSERT INTO user_jobs (user_id, url, status, added_at, updated_at) VALUES (?, ?, 'AccountIssue', 'x', 'x')").run(ADMIN, u);
    };
    insert(url);
    insert(otherUrl);
    const run = (relative, args) => execFileSync(process.execPath, [fileURLToPath(new URL(relative, import.meta.url)), ...args], {
      env: { ...process.env, JOB_APPLY_CONFIG: config }, encoding: 'utf8', timeout: 5000,
    });
    assert.match(run('../src/cli.js', ['fill', url, '--headless']), /account_issue: Account locked/);
    assert.match(run('../../accounts/src/cli.js', ['clear-hold', url]), /1 job\(s\) returned to New/);
    assert.equal(findAccount(db, site, email).status, 'exists');
    assert.equal(findAccount(db, site, 'second@example.test').status, 'account_issue');
    assert.equal(findAccount(db, other, email).status, 'account_issue');
    const jobStatus = db.prepare('SELECT status FROM my_jobs WHERE url = ?');
    assert.equal(jobStatus.get(url).status, 'New');
    assert.equal(jobStatus.get(otherUrl).status, 'AccountIssue');
  } finally {
    db.close();
    rmSync(temp, { recursive: true, force: true });
  }
});
