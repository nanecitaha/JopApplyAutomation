// How many real form questions the answer bank can answer. Reads files only; changes nothing.
// Usage: node test-harness/measure.js <questions.json from a harness run> <exported answer bank .json> [path/to/match.js]
const path = require('path');
const [questionsFile, bankFile, matchFile = path.join(__dirname, '../lib/match.js')] = process.argv.slice(2);
require(path.resolve(matchFile));
const M = globalThis.JAFMatch;
const questions = require(path.resolve(questionsFile));
const bank = require(path.resolve(bankFile)).entries;

const SENSITIVE = /social security|\bssn\b|date of birth|birth ?date|\bdob\b|driver'?s licen[cs]e|passport/i;
const CHOICE = new Set(['select', 'radio', 'buttons', 'checkbox']);
const rows = {};
const unmatched = {};
for (const q of questions) {
  if (!q.question || SENSITIVE.test(q.question)) continue;
  let m = M.matchQuestion(q.question, bank, 0.6, { options: q.options });
  if (m && !m.entry.answer) m = null;
  // Same rule as content.js: a non-exact answer must fit one of a choice question's options.
  if (m && m.kind !== 'exact' && CHOICE.has(q.kind) && q.options.length &&
    !String(m.entry.answer).split(/\s*;\s*/).every(p => M.bestOption(q.options, p, m.entry.hints) >= 0)) m = null;
  const kind = !m ? 'none' : m.kind === 'exact' ? 'exact' : m.topic ? 'topic' : 'fuzzy';
  for (const key of [q.platform || 'Other', 'ALL']) {
    rows[key] = rows[key] || { questions: 0, exact: 0, fuzzy: 0, topic: 0, none: 0 };
    rows[key].questions++;
    rows[key][kind]++;
  }
  if (kind === 'none') unmatched[q.question] = (unmatched[q.question] || 0) + 1;
}

const pct = (n, d) => d ? Math.round(100 * n / d) + '%' : '-';
console.log('platform'.padEnd(16), 'questions', 'answered', ' exact', ' fuzzy', ' topic', ' none');
for (const [k, r] of Object.entries(rows).sort((a, b) => (a[0] === 'ALL') - (b[0] === 'ALL') || b[1].questions - a[1].questions)) {
  const answered = r.exact + r.fuzzy + r.topic;
  console.log(k.padEnd(16), String(r.questions).padStart(9), pct(answered, r.questions).padStart(8),
    String(r.exact).padStart(6), String(r.fuzzy).padStart(6), String(r.topic).padStart(6), String(r.none).padStart(5));
}
if (process.env.SHOW_UNMATCHED) {
  console.log('\nMost common unanswered questions:');
  Object.entries(unmatched).sort((a, b) => b[1] - a[1]).slice(0, Number(process.env.SHOW_UNMATCHED) || 40)
    .forEach(([q, n]) => console.log(String(n).padStart(3), q.slice(0, 120)));
}
