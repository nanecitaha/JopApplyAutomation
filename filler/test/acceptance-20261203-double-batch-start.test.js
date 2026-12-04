// Acceptance tests for work item 20261203-double-batch-start (bug fix).
// Two quick clicks on "Start batch" ran two batches at once; one then crashed with
// "Cannot set properties of null (setting 'resumeSource')" on a Greenhouse job.
//
// Built from work/20261203-double-batch-start/repro-double-start.js. The panel's real startBatch, batchLoop and
// applyToCurrent are copied from filler/panel/panel.js at run time and run in a sandbox. Only what a test can't
// reach is faked: Chrome's tab API, the page being filled, and the Job Apply server's replies. Waits inside the panel
// code are shortened 100x; nothing else in the panel code is changed.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PANEL = path.join(__dirname, '..', 'panel', 'panel.js');

function loadPanel({ batchStart, batchNext }) {
  const src = fs.readFileSync(PANEL, 'utf8');
  const batchPart = src
    .slice(src.indexOf('// ---------- batches ----------'), src.indexOf('async function formState'))
    .replace('setTimeout(r, ms)', 'setTimeout(r, ms / 100)');
  const applyPart = src.slice(src.indexOf('async function applyToCurrent'), src.indexOf('// Why this job can'));
  const shown = [];
  const calls = [];
  const els = {};
  const el = id => {
    const o = { disabled: false, hidden: false, value: '50', prepend() {} };
    Object.defineProperty(o, 'textContent', { set(v) { if (id === 'batchMsg') shown.push(v); }, get() { return ''; } });
    return o;
  };
  let job = 0;
  const ctx = {
    console, setTimeout, setInterval, clearInterval, Promise, Date,
    $: id => (els[id] ||= el(id)),
    document: { querySelector: () => ({ value: 'auto' }) },
    h: () => ({}), moved() {}, status() {}, refreshSpend() {}, busy: false, settings: { waitForMe: false },
    ADAPTERS: [], adapterFor: () => null, jobWatch: null, currentJob: null,
    JAFLimits: { newWatch: () => null, clampPause: () => 0 },
    chrome: { tabs: { query: async () => [{ id: 1 }], create: async () => ({ id: 2 }), update: async () => ({}) } },
    bg: async () => ({}),
    openInBatchTab: async () => ({ id: 1 }),
    // Fake page: the 1st job is slow to fill (a resume upload); the rest fail fast with the same reason,
    // so a batch reaches "3 jobs in a row ended the same way".
    fillPage: async () => {
      const n = ++job;
      await new Promise(r => setTimeout(r, n === 1 ? 400 : 20));
      if (n === 1) return { resume: { source: 'tailored', ok: true }, blockers: [], hasUpload: false };
      throw new Error('No form fields found.');
    },
    formState: async () => [], waitForManual: async () => 'auto', autoBlockReason: async () => null,
    autoSubmit: async () => ({ outcome: 'applied', submitted: true }), items: [],
    // Fake Job Apply server (the test can't reach the real one from inside the extension).
    jobApi: async (p, body) => {
      calls.push(p);
      if (p === '/batch/start') return batchStart(body);
      if (p === '/batch/next') return batchNext(body);
      if (p === '/batch/stop') return { done: true, reason: 'Stopped.', summary: {} };
      return { ok: true };
    },
  };
  vm.createContext(ctx);
  vm.runInContext(batchPart + applyPart + '\nglobalThis.startBatch = startBatch;', ctx);
  return { ctx, shown, calls, els };
}

let runIds = 110;
const okStart = async () => { await new Promise(r => setTimeout(r, 100)); return { ok: true, runId: runIds++, planned: 50 }; };
const greenhouseJob = async () => ({
  done: false, position: 1, planned: 50, company: 'Cala Health', title: 'x', platform: 'greenhouse',
  applyUrl: 'https://job-boards.greenhouse.io/x/jobs/1', applicationId: 1, filler: null,
});

async function withUnhandled(fn) {
  const errs = [];
  const on = e => errs.push(e && e.message);
  process.on('unhandledRejection', on);
  try { return { result: await fn(), errs }; }
  finally { await new Promise(r => setTimeout(r, 50)); process.off('unhandledRejection', on); }
}

test('test_ac1_two_clicks_start_one_batch_and_no_null_crash', async () => {
  const p = loadPanel({ batchStart: okStart, batchNext: greenhouseJob });
  const { result, errs } = await withUnhandled(() => Promise.allSettled([
    p.ctx.startBatch(),
    new Promise(r => setTimeout(r, 50)).then(() => p.ctx.startBatch()),
  ]));
  const problems = [];
  for (const x of result) if (x.status === 'rejected') problems.push(`startBatch itself failed: ${x.reason.message}`);
  for (const e of errs) problems.push(`unhandled error: ${e}`);
  for (const m of p.shown) if (m.includes('Cannot set properties of null')) problems.push(`panel showed: ${m}`);
  const starts = p.calls.filter(c => c === '/batch/start').length;
  if (starts !== 1) problems.push(`/batch/start was called ${starts} times; the second click must not start a second batch`);
  assert.deepStrictEqual(problems, []);
});

test('test_ac2_failed_start_lets_a_later_start_run', async () => {
  let n = 0;
  const p = loadPanel({
    batchStart: async () => (++n === 1 ? { ok: false, message: 'No jobs in the queue.' } : okStart()),
    batchNext: async () => ({ done: true, reason: 'Done.', summary: { applied: 0 } }),
  });
  await p.ctx.startBatch();
  assert.ok(p.shown.includes('No jobs in the queue.'), `panel showed: ${p.shown.join(' | ')}`);
  assert.strictEqual(p.ctx.$('batchStart').disabled, false, 'Start button must work again after a failed start');
  await p.ctx.startBatch();
  assert.strictEqual(p.calls.filter(c => c === '/batch/start').length, 2, 'the later start must reach the server');
  assert.ok(p.calls.includes('/batch/next'), 'the later start must run the batch');
  assert.ok(p.shown.some(m => m.startsWith('Done.')), `panel showed: ${p.shown.join(' | ')}`);
});

test('test_ac3_single_click_batch_unchanged', async () => {
  const p = loadPanel({ batchStart: okStart, batchNext: greenhouseJob });
  const { errs } = await withUnhandled(() => p.ctx.startBatch());
  assert.deepStrictEqual(errs, []);
  // The messages today's code shows for the one-click run of the reproduction (captured 2026-12-03).
  assert.deepStrictEqual(p.shown, [
    'Job 1 of 50: Cala Health - x (greenhouse)',
    'Job 1 of 50: Cala Health - x (greenhouse)',
    'Cala Health: No form fields found.',
    'Job 1 of 50: Cala Health - x (greenhouse)',
    'Cala Health: No form fields found.',
    'Job 1 of 50: Cala Health - x (greenhouse)',
    'Stopped. Nothing was processed.',
  ]);
  assert.strictEqual(p.calls.filter(c => c === '/batch/start').length, 1);
});
