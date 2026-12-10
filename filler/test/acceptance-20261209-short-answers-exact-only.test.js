// Acceptance tests for work item 20261209-short-answers-exact-only (bug fix).
// After PR #69, a saved "No" picked the town "Séno" and "N" picked "Hà Nội", because short answers were compared
// against options with their accented letters turned into spaces. A one- or two-character answer must now match
// only exactly, or through the saved short-form list (CA = California, N = No); otherwise nothing (-1).
//
// These call the extension's real option matcher (filler/lib/match.js, JAFMatch.bestOption). Nothing is faked.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const MATCH = path.join(__dirname, '..', 'lib', 'match.js');
require(MATCH);
const M = globalThis.JAFMatch;

const pick = (opts, answer) => {
  const i = M.bestOption(opts, answer, []);
  return i === -1 ? null : opts[i];
};

test('test_ac1_no_does_not_pick_seno', () => {
  const opts = ['Séno', 'Bamako', 'Kayes'];
  assert.strictEqual(M.bestOption(opts, 'No', []), -1, `"No" chose ${JSON.stringify(pick(opts, 'No'))}`);
});

test('test_ac2_n_does_not_pick_ha_noi', () => {
  const opts = ['Hà Nội', 'Hồ Chí Minh'];
  assert.strictEqual(M.bestOption(opts, 'N', []), -1, `"N" chose ${JSON.stringify(pick(opts, 'N'))}`);
});

test('test_ac3_yes_no_short_forms', () => {
  assert.strictEqual(M.bestOption(['Yes', 'No'], 'No', []), 1);
  assert.strictEqual(M.bestOption(['Yes', 'No'], 'N', []), 1);
  assert.strictEqual(M.bestOption(['Yes', 'No'], 'Y', []), 0);
});

test('test_ac4_ca_picks_california', () => {
  const opts = ['Alabama', 'Alaska', 'Arizona', 'California', 'Cà Mau', 'Cao Bằng', 'Colorado'];
  assert.strictEqual(M.bestOption(opts, 'CA', []), 3);
});

test('test_ac5_ca_with_only_provinces_picks_nothing', () => {
  assert.strictEqual(M.bestOption(['Cà Mau', 'Cao Bằng'], 'CA', []), -1);
});

test('test_ac6_ny_picks_new_york', () => {
  assert.strictEqual(M.bestOption(['New Jersey', 'New York', 'Nevada'], 'NY', []), 1);
});

test('test_ac7_exact_match_ignores_case', () => {
  assert.strictEqual(M.bestOption(['CA', 'NY'], 'ca', []), 0);
});

test('test_ac8_longer_answers_unchanged', () => {
  assert.strictEqual(M.bestOption(['Bachelor of Science', 'Master of Science'], 'Bachelor', []), 0);
});

test('test_ac9_match_tests_all_pass', () => {
  const out = execFileSync('node', [path.join(__dirname, '..', 'test-harness', 'match-tests.js')], { encoding: 'utf8' });
  const m = out.match(/All (\d+) checks passed\./);
  assert.ok(m, `match-tests did not print "All N checks passed.":\n${out.slice(-2000)}`);
  assert.ok(Number(m[1]) >= 79, `only ${m[1]} checks`);
});

test('test_ac10_best_option_does_not_call_legacy_normalize', () => {
  const src = fs.readFileSync(MATCH, 'utf8');
  const start = src.indexOf('function bestOption(');
  assert.ok(start >= 0, 'bestOption not found');
  const end = src.indexOf('\n  function ', start + 1);
  const body = src.slice(start, end === -1 ? undefined : end);
  assert.ok(!/legacyNormalize\s*\(/.test(body), 'bestOption still calls legacyNormalize');
});
