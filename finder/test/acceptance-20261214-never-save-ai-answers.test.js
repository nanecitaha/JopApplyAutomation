// Acceptance tests for work item 20261214-never-save-ai-answers (dashboard side).
// The real dashboard (createApp with the real ui.html) runs on a temporary in-memory database and is opened in a real
// headless browser. The questions and answers are made up. Only the parts that start programs on the computer (the
// runner and the daily schedule) are stand-ins.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { createRunner } from '../src/runner.js';
import { createApp } from '../src/ui.js';
import { HEADER } from '../src/shared/accessKey.js';
import { ADMIN, KEY, openTestDb } from './helpers.js';

const BUTTONS = /^\s*(approve|save my correction|reject)\s*$/i;
const ANSWERS = [
  { id: 1, question: 'Why this role?', kind: 'textarea', answer: 'AI words', source: 'ai', label: 'AI' },
  { id: 2, question: 'Willing to work weekends?', kind: 'radio', answer: 'Yes', source: 'ai_generic', label: 'AI, generic answer' },
  { id: 3, question: 'Preferred shift?', kind: 'text', answer: 'Day', source: 'default', label: 'Generic answer (no AI)' },
];

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

async function dashboard(t) {
  const dir = mkdtempSync(join(tmpdir(), 'never-save-ai-'));
  const db = await openTestDb(':memory:');
  db.prepare(`INSERT INTO applications (id, user_id, job_url, company, title, mode, status, started_at)
    VALUES (1, ?, 'https://job-boards.greenhouse.io/acme/jobs/1', 'Acme', 'Test Engineer', 'auto', 'applied', '2026-12-01T10:00:00Z')`).run(ADMIN);
  // 'pending' is how the rows already in the owner's database look.
  for (const a of ANSWERS) {
    db.prepare(`INSERT INTO application_answers (id, user_id, application_id, question, kind, options, answer, source, review, created_at)
      VALUES (?, ?, 1, ?, ?, '[]', ?, ?, 'pending', '2026-12-01T10:00:00Z')`).run(a.id, ADMIN, a.question, a.kind, a.answer, a.source);
  }
  const config = { root: join(dir, 'finder'), dbPath: join(dir, 'data', 'jobs.db'), crawl: { maxJobs: 200 } };
  const runner = createRunner({ config, cliPath: join(dir, 'cli.js'), historyPath: join(dir, 'runs.jsonl'), spawnImpl: () => { throw new Error('nothing is started in this test'); } });
  const app = createApp({ db, config, runner, accessKey: KEY, schedule: async () => 'Daily discovery: OFF (time 07:30)\nLast run: none logged yet',
    fetchImpl: async () => { throw new Error('no internet in this test'); } });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  t.after(() => { app.closeAllConnections(); app.close(); rmSync(dir, { recursive: true, force: true }); });
  const call = (path, body) => fetch(base + path, { headers: { [HEADER]: KEY, 'Content-Type': 'application/json' },
    ...(body && { method: 'POST', body: JSON.stringify(body) }) });
  const open = async () => {
    const page = await browser.newPage({ extraHTTPHeaders: { [HEADER]: KEY } });
    page.setDefaultTimeout(10_000);
    t.after(() => page.close());
    await page.goto(base);
    await page.locator('#applications tr', { hasText: 'Acme' }).waitFor(); // the page has loaded its data
    return page;
  };
  const bank = () => db.prepare('SELECT id, q, answer, data FROM answer_bank WHERE user_id = ? ORDER BY q').all(ADMIN).map((r) => ({ ...r, data: JSON.parse(r.data) }));
  return { db, call, open, bank };
}

test('test_ac2_dashboard_has_no_review_section_or_buttons', async (t) => {
  const page = await (await dashboard(t)).open();
  await page.waitForLoadState('networkidle');
  assert.doesNotMatch(await page.locator('body').textContent(), /AI answers to review/i);
  assert.equal(await page.locator('[data-section="review"], #review, #review-count').count(), 0);
  assert.equal(await page.locator('button', { hasText: BUTTONS }).count(), 0);
  // Nor in an application's details, where its AI answers are listed.
  await page.locator('#applications tr', { hasText: 'Acme' }).click();
  await page.locator('#detail .answer-row').first().waitFor();
  assert.equal(await page.locator('button', { hasText: BUTTONS }).count(), 0);
});

test('test_ac3_review_addresses_are_gone', async (t) => {
  const { call, bank } = await dashboard(t);
  assert.equal((await call('/api/applications')).status, 200); // signed in, so a 404 means the address is gone
  assert.equal((await call('/api/review')).status, 404);
  for (const body of [{ id: 1, action: 'approve' }, { id: 2, action: 'correct', answer: 'Mine' }, { id: 3, action: 'reject' }]) {
    assert.equal((await call('/api/review', body)).status, 404, body.action);
  }
  assert.deepEqual(bank(), []);
});

test('test_ac6_details_list_ai_answers_and_saving_one_makes_it_mine', async (t) => {
  const { open, bank } = await dashboard(t);
  const page = await open();
  await page.locator('#applications tr', { hasText: 'Acme' }).click();
  const row = (a) => page.locator('#detail .answer-row', { hasText: a.question });
  for (const a of ANSWERS) {
    await row(a).waitFor();
    assert.equal(await row(a).locator('textarea, input').inputValue(), a.answer);
    assert.equal(await row(a).getByText(a.label, { exact: true }).count(), 1, `${a.question} shows its source`);
  }
  assert.deepEqual(bank(), [], 'looking at the answers saves nothing');

  const save = async (a) => {
    await row(a).getByRole('button', { name: 'Save', exact: true }).click();
    await row(a).getByText('Your answer', { exact: true }).waitFor();
  };
  await save(ANSWERS[0]); // kept the AI's words
  await row(ANSWERS[2]).locator('input').fill('Evenings');
  await save(ANSWERS[2]); // changed
  const saved = bank();
  assert.deepEqual(saved.map((e) => [e.q, e.answer, e.data.answer]), [['Preferred shift?', 'Evenings', 'Evenings'], ['Why this role?', 'AI words', 'AI words']]);
  for (const e of saved) {
    assert.ok(!e.data.auto, `${e.id} is not marked as the AI's`);
    // "reviewed_" marks the approved AI answers this change deletes. The person's own answer must not look like one.
    assert.doesNotMatch(e.id, /^reviewed_/);
  }
});
