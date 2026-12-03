// Live acceptance tests for work item 20261128-repair-uses-other-box-dates (work/20261128-repair-uses-other-box-dates/spec.md,
// Real-world check). Owner's rule, 2026-11-24: Workday behaviour is checked only here, on the real postings, with the
// owner's real account and the real AI, stopping at Review (never --submit).
//
// `npm run test:workday-live` fills each posting in postings.json and then runs these tests with WORKDAY_LIVE_RUN set
// to its run record. They only read that record, each posting's report and audit timeline, and the owner's
// experience.json through Job Apply's own config loader. They open no site and start no browser. Without
// WORKDAY_LIVE_RUN every test fails at once.
//
// What they check, for every job or school box field the AI repair step looked at ("Education 1" / "From"):
// - its own experience.json entry has no value for it: no AI call, skipped "not in experience.json; only you can fill
//   it", and the needs-you line never says the AI "changes your saved answer" (AC-1, AC-4);
// - its own entry has a value: every repair request for it starts from that value (alone, or with that entry's other
//   saved details), never the bank's or another box's (AC-2).
// A run in which no box field reached the repair step can't show either: that test is skipped with the reason, so the
// verifier marks the criterion UNVERIFIED, not PASS. Failures name the company, the box and the label, never a value
// from experience.json or the answer bank.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)); // smart-filler/test/live
const REPO = join(HERE, '..', '..', '..');

// The engine's own section headings and box parts (smart-filler/src/engine.js WORK_TITLES, SCHOOL_TITLES, WORK_PARTS,
// SCHOOL_PARTS), so a box label and a field label are read here the way the box fill reads them.
const WORK_TITLES = ['Work Experience', 'Add a Job', 'Employment History', 'Employment', 'Experience', 'Jobs', 'Work History'];
const SCHOOL_TITLES = ['Education', 'Add Education', 'Schools', 'Education History'];
const WORK_PARTS = [
  ['title', /job title|^title|position/i], ['company', /company|employer/i], ['location', /location|city/i],
  ['current', /currently work|current(ly)? (job|employ|position)|i work here/i], ['from', /^from|start/i], ['to', /^to$|^to\b|end date/i],
  ['description', /description|responsibilit|duties|summary/i],
];
const SCHOOL_PARTS = [
  ['school', /school|university|college|institution/i], ['degree', /degree/i], ['field', /field of study|major|discipline/i],
  ['gpa', /gpa|grade average|overall result/i], ['from', /^from|first year|start/i], ['to', /^to$|^to\b|last year|end|graduat/i],
];
const SKIP_REASON = 'not in experience.json; only you can fill it';

function liveRun() {
  const file = process.env.WORKDAY_LIVE_RUN;
  if (!file) {
    throw new Error('WORKDAY_LIVE_RUN is not set, so there is no live run to check: run npm run test:workday-live in smart-filler/. '
      + 'These tests only read that run\'s record; they never open a site or start a browser.');
  }
  if (!existsSync(file)) throw new Error(`The run record named by WORKDAY_LIVE_RUN is missing (${file}): run npm run test:workday-live again.`);
  const run = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(Array.isArray(run.postings), 'the run record has no list of postings');
  return run;
}

// The owner's experience.json, through Job Apply's own loader (the same file the filler read for this run).
async function experience() {
  if (!process.env.JOB_APPLY_CONFIG) {
    throw new Error('JOB_APPLY_CONFIG is not set: run these tests through npm run test:workday-live, which points it at Job Apply\'s own settings.');
  }
  const { loadConfig } = await import(pathToFileURL(join(REPO, 'accounts', 'src', 'config.js')).href);
  const file = loadConfig().experiencePath;
  assert.ok(file && existsSync(file), 'experience.json is missing, so job and school boxes are not filled from it at all');
  return JSON.parse(readFileSync(file, 'utf8'));
}

const readText = (path) => (typeof path === 'string' && existsSync(path) ? readFileSync(path, 'utf8') : null);
const reportOf = (p) => { const text = readText(p.report); return text === null ? null : JSON.parse(text); };
function auditOf(p, report) {
  const text = readText(typeof p.audit === 'string' ? p.audit : report?.auditPath);
  if (text === null) return [];
  return text.split('\n').filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
}

// "Education 1" -> the first school in experience.json; "Work Experience 2" -> the second job. The box fill puts
// experience.json's entries into the numbered boxes in order.
function boxOf(entryLabel, exp) {
  const m = /^(.*\S)\s+(\d{1,2})$/.exec(String(entryLabel || '').trim());
  if (!m) return null;
  const title = m[1].toLowerCase();
  const n = Number(m[2]);
  if (SCHOOL_TITLES.some((t) => t.toLowerCase() === title)) return { parts: SCHOOL_PARTS, item: (exp.education || [])[n - 1] || {} };
  if (WORK_TITLES.some((t) => t.toLowerCase() === title)) return { parts: WORK_PARTS, item: (exp.jobs || [])[n - 1] || {} };
  return null;
}

// Every box field the repair step looked at in this run, with whether its own experience.json entry has a value.
async function boxFields() {
  const run = liveRun();
  const exp = await experience();
  const out = [];
  for (const p of run.postings) {
    const report = reportOf(p);
    if (!report) continue;
    const audit = auditOf(p, report);
    const repairs = audit.filter((ev) => ev.type === 'ai.request' && ev.kind === 'repair' && ev.request && typeof ev.request === 'object');
    for (const e of report.recovery || []) {
      const box = boxOf(e.entry, exp);
      if (!box) continue;
      const part = (box.parts.find(([, re]) => re.test(e.question || '')) || [])[0];
      if (!part || part === 'location' || part === 'current') continue;
      if (part === 'to' && box.item.current) continue; // a current job has no end date to fill
      const own = box.item[part];
      const has = !(own === undefined || own === null || String(own).trim() === '');
      out.push({ company: p.company, entry: e.entry, question: e.question, page: e.page, e, has, own: has ? String(own) : '',
        sent: repairs.filter((ev) => (ev.step ?? '') === (e.page ?? '') && ev.request.question === String(e.question).slice(0, 400)) });
    }
  }
  return out;
}

const where = (f) => `${f.company}: "${f.question}" in ${f.entry}`;

test('test_ac1_live_box_field_missing_from_experience_json_gets_no_ai_call_and_names_experience_json', async (t) => {
  const missing = (await boxFields()).filter((f) => !f.has);
  if (!missing.length) {
    t.skip('No job or school box field missing from experience.json reached the repair step in this run '
      + '(the Summit Racing posting, R007072, shows it: its Education From/To are required).');
    return;
  }
  for (const f of missing) {
    assert.equal(f.e.attempts.length, 0, `${where(f)}: the AI was asked to repair a box value experience.json does not have`);
    assert.equal(f.e.eligible, false, `${where(f)}: it was eligible for AI repair`);
    assert.equal(f.e.ineligible, SKIP_REASON, `${where(f)}: the reason it was not sent to the AI should name experience.json`);
  }
  // The audit timeline agrees: no repair request for that label on that page unless a box with a value of its own
  // shares the label (checked in AC-2).
  for (const f of missing) {
    const siblings = (await boxFields()).filter((g) => g.has && g.company === f.company && g.page === f.page && g.question === f.question);
    if (!siblings.length) assert.equal(f.sent.length, 0, `${where(f)}: the audit timeline shows a repair request for it`);
  }
});

test('test_ac2_live_box_field_with_its_own_value_is_repaired_from_that_value_only', async (t) => {
  const fields = await boxFields();
  const withValue = fields.filter((f) => f.has && f.e.attempts.length);
  // Every repair request for a box label on a page must start from the value of a box on that page that has it.
  const groups = new Map();
  for (const f of fields) {
    const k = `${f.company}\u0000${f.page}\u0000${f.question}`;
    if (!groups.has(k)) groups.set(k, { f, owns: new Set(), sent: f.sent });
    if (f.has) groups.get(k).owns.add(f.own);
  }
  const checked = [...groups.values()].filter((g) => g.sent.length);
  if (!withValue.length && !checked.length) {
    t.skip('No job or school box value from experience.json failed to stick and reached the repair step in this run.');
    return;
  }
  // A list the box fill could not match asks the AI to pick with the entry's own value plus that school's other saved
  // details ("<school> (school: ...; degree: ...)"), so the request has to carry the box's own value, not equal it.
  for (const g of checked) {
    for (const ev of g.sent) {
      const original = String(ev.request.original ?? '');
      assert.ok([...g.owns].some((own) => original === own || original.includes(own)),
        `${where(g.f)}: a repair request started from a value that is not this box's own experience.json value`);
    }
  }
});

test('test_ac4_live_needs_you_line_for_a_missing_box_value_never_says_changes_your_saved_answer', async (t) => {
  const missing = (await boxFields()).filter((f) => !f.has && f.e.todo);
  if (!missing.length) {
    t.skip('No needs-you line for a job or school box field missing from experience.json in this run.');
    return;
  }
  for (const f of missing) {
    assert.doesNotMatch(f.e.todo, /changes your saved answer/i, `${where(f)}: the owner was told the AI's fix "changes your saved answer"`);
    assert.match(f.e.todo, /not in experience\.json/i, `${where(f)}: the needs-you line does not say the value is missing from experience.json`);
  }
});
