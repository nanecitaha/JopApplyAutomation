// Acceptance tests for 20261123-accented-options (bug fix): the matcher turned accented letters into spaces, so
// "Universidad de Málaga" was filled as "Universidad de Madrid" by the extension's filler (filler/content.js).
//
// The end-to-end tests run the extension's own fill code (filler/lib/match.js and filler/content.js, unchanged) in
// headless Chrome on a local page made with page.setContent: no site and no server is reached, nothing is sent.
// Only the chrome.* extension API is stood in for, because a plain page has none: storage hands the content script the
// test bank, and sendMessage (the AI and the server) answers with nothing.
//
// Real input: the School and city examples from intent.md (the bug hunt's reproduction). The bank is the seed bank
// with made-up answers, never the owner's.
//
// Run: .claude/scripts/run-one-test.sh smart-filler/test/acceptance-20261123-accented-options.test.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { M } from '../src/answers.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const file = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const MATCH = file('../../filler/lib/match.js');
const CONTENT = file('../../filler/content.js');

let browser;
before(async () => { browser = await chromium.launch({ headless: true, channel: 'chrome' }); });
after(async () => { await browser?.close(); });

// Fills a required School dropdown with the content script's own "fill" and says which option ended up chosen
// (the failing test in intent.md, unchanged).
async function pickSchool(saved, options) {
  const bank = M.seedBank().entries;
  bank.school.answer = saved;
  const page = await browser.newPage();
  // Stand-in for the chrome.* extension API, which a plain page doesn't have. The bank is read from storage; any
  // message to the background page (the AI, the server) gets an empty reply.
  const stub = `Object.defineProperty(window, 'chrome', { configurable: true, value: { runtime: {
    onMessage: { addListener: (fn) => { window.__jaf = fn; } }, sendMessage: async () => ({}) },
    storage: { local: { get: async () => ({ bank: { entries: ${JSON.stringify(bank)} } }) } } } });`;
  await page.setContent(`<!doctype html><html><body><form><label for="s">School *</label><select id="s" required><option value="">Select...</option>${options.map((o, i) => `<option value="v${i}">${o}</option>`).join('')}</select></form></body></html>`);
  for (const content of [stub, MATCH, CONTENT]) await page.addScriptTag({ content });
  const res = await page.evaluate(() => new Promise((done) => window.__jaf({ type: 'fill', threshold: 0.6, target: 'content' }, {}, done)));
  const chosen = await page.evaluate(() => document.querySelector('#s').selectedOptions[0]?.textContent || null);
  await page.close();
  return { status: res.items[0]?.status, chosen };
}

// ---- AC-1: the failing test in intent.md passes (the bug, through the extension's fill code) ----
test('test_ac1_saved_malaga_with_accent_on_plain_list_picks_universidad_de_malaga', async () => {
  const r = await pickSchool('Universidad de Málaga', ['Universidad de Madrid', 'Universidad de Malaga', 'Universidad de Sevilla']);
  console.log(JSON.stringify(r));
  assert.equal(r.chosen, 'Universidad de Malaga');
});
test('test_ac1_saved_malaga_without_accent_on_accented_list_picks_universidad_de_malaga', async () => {
  const r = await pickSchool('Universidad de Malaga', ['Universidad de Málaga', 'Universidad de Madrid']);
  console.log(JSON.stringify(r));
  assert.equal(r.chosen, 'Universidad de Málaga');
});

// ---- AC-2: the quick check in intent.md, run exactly as written from the repo root ----
test('test_ac2_quick_check_prints_malaga_montreal_and_sao_paulo', () => {
  const script = `globalThis.window=globalThis; require('./filler/lib/match.js'); const M=JAFMatch;
for (const [o,a] of [[['Universidad de Madrid','Universidad de Malaga','Universidad de Sevilla'],'Universidad de Málaga'],[['Universidad de Málaga','Universidad de Madrid'],'Universidad de Malaga'],[['Montréal','Toronto'],'Montreal'],[['São Paulo','Santos'],'Sao Paulo']])
  console.log(JSON.stringify(a),'->',JSON.stringify(o[M.bestOption(o,a,[])] ?? null));`;
  const run = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(run.status, 0, `the quick check should run: ${run.stderr}`);
  console.log(run.stdout.trim());
  assert.deepEqual(run.stdout.trim().split('\n'), [
    '"Universidad de Málaga" -> "Universidad de Malaga"',
    '"Universidad de Malaga" -> "Universidad de Málaga"',
    '"Montreal" -> "Montréal"',
    '"Sao Paulo" -> "São Paulo"',
  ]);
});

// ---- AC-3: accents fold to their plain letters ----
test('test_ac3_normalize_folds_turkish_and_spanish_accents', () => {
  assert.equal(M.normalize('Boğaziçi Üniversitesi'), 'bogazici universitesi');
  assert.equal(M.normalize('Sí'), 'si');
});

// ---- AC-4: entries saved by the old normalize still match the question they were saved for ----
// The aliases below are exactly what the old normalize stored for each question (checked on main, 4b7a0cf), and on
// main each question matched its entry exactly (score 1). That must stay so after the fix. These pass today on
// purpose: they guard the requirement that the owner's existing bank keeps working.
test('test_ac4_alias_saved_by_old_normalize_still_matches_its_question', () => {
  for (const [question, oldAlias] of [
    ['Did you attend Universidad de Málaga?', 'did you attend universidad de m laga'],
    ['Are you willing to work in Montréal, Québec?', 'are you willing to work in montr al qu bec'],
    ['Did you graduate from Boğaziçi Üniversitesi?', 'did you graduate from bo azi i niversitesi'],
  ]) {
    const entry = { id: 'saved_before_fix', q: question, aliases: [oldAlias], notAliases: [], answer: 'Yes', hints: [],
      verify: false, options: [], uses: 1, createdAt: 1, updatedAt: 1 };
    const m = M.matchQuestion(question, [entry], 0.6);
    assert.equal(m?.entry?.id, 'saved_before_fix', `"${question}" should still match its entry saved as "${oldAlias}"`);
    assert.equal(m.kind, 'exact', `"${question}" matched only as ${m.kind} (score ${m.score}); it was an exact match before`);
  }
});

// ---- AC-5: the match checks still pass (the full Smart Filler suite, `npm test`, includes this file) ----
test('test_ac5_match_tests_still_pass', () => {
  const run = spawnSync(process.execPath, ['filler/test-harness/match-tests.js'], { cwd: ROOT, encoding: 'utf8' });
  const out = `${run.stdout}${run.stderr}`;
  assert.equal(run.status, 0, `match-tests.js failed:\n${out}`);
  assert.match(out, /^All \d+ checks passed\.$/m);
});
