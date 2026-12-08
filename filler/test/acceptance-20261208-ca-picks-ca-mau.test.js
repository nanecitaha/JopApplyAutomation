// Acceptance tests for work item 20261208-ca-picks-ca-mau (bug fix).
// The owner's saved State answer "CA" made the extension pick "Cà Mau" (a Vietnamese province) in the
// State/Province list of a Greenhouse form (AtriCure, application 769, 2026-12-06), instead of California.
//
// These call the extension's real option matcher (filler/lib/match.js, JAFMatch.bestOption). Nothing is faked.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

require(path.join(__dirname, '..', 'lib', 'match.js'));
const M = globalThis.JAFMatch;

const pick = (opts, answer) => {
  const i = M.bestOption(opts, answer, []);
  return i === -1 ? null : opts[i];
};

// Bug reproduction, exactly as in the intent's steps.
test('test_ac1_ca_picks_california_not_ca_mau', () => {
  const opts = ['Alabama', 'Alaska', 'Arizona', 'California', 'Cà Mau', 'Cao Bằng', 'Colorado'];
  assert.strictEqual(M.bestOption(opts, 'CA', []), opts.indexOf('California'),
    `saved answer "CA" chose ${JSON.stringify(pick(opts, 'CA'))}, expected "California"`);
});

// Same bug on a list shaped like the real Greenhouse State/Province list: US states and Vietnamese provinces
// mixed together. Hand-made (no saved copy of the real list exists yet).
test('test_ac1_ca_picks_california_in_mixed_state_province_list', () => {
  const opts = ['Alabama', 'Alaska', 'Arizona', 'Arkansas', 'California', 'Colorado', 'Connecticut', 'Delaware',
    'New Jersey', 'New Mexico', 'New York', 'Texas', 'An Giang', 'Bà Rịa–Vũng Tàu', 'Bắc Giang', 'Cà Mau',
    'Cao Bằng', 'Cần Thơ', 'Đà Nẵng', 'Hà Nội', 'Hồ Chí Minh', 'Tây Ninh'];
  assert.strictEqual(pick(opts, 'CA'), 'California');
});

test('test_ac2_ca_with_only_vietnamese_provinces_picks_nothing', () => {
  const opts = ['Cà Mau', 'Cao Bằng'];
  assert.strictEqual(M.bestOption(opts, 'CA', []), -1,
    `saved answer "CA" chose ${JSON.stringify(pick(opts, 'CA'))}, expected no choice`);
});

test('test_ac3_ny_picks_new_york', () => {
  const opts = ['New Jersey', 'New York', 'Nevada'];
  assert.strictEqual(M.bestOption(opts, 'NY', []), opts.indexOf('New York'),
    `saved answer "NY" chose ${JSON.stringify(pick(opts, 'NY'))}, expected "New York"`);
});

test('test_ac4_match_tests_still_pass', () => {
  const script = path.join(__dirname, '..', 'test-harness', 'match-tests.js');
  let out;
  try {
    out = execFileSync(process.execPath, [script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    assert.fail(`match-tests.js failed:\n${e.stdout || ''}${e.stderr || ''}`);
  }
  const m = out.match(/All (\d+) checks passed\./);
  assert.ok(m, `match-tests.js did not report all checks passed:\n${out}`);
  assert.ok(Number(m[1]) >= 79, `expected at least 79 checks, got ${m[1]}`);
});
