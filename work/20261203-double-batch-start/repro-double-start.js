// Runs the panel's real startBatch / batchLoop / applyToCurrent (copied from filler/panel/panel.js at run time)
// with Chrome, the page and the server stubbed. The person clicks "Start batch" twice, 50 ms apart.
const fs = require('fs'), vm = require('vm');
const src = fs.readFileSync(process.argv[2], 'utf8');
const batchPart = src.slice(src.indexOf('// ---------- batches ----------'), src.indexOf('async function formState')).replace('setTimeout(r, ms)', 'setTimeout(r, ms / 100)'); // waits 100x shorter, nothing else changed
const applyPart = src.slice(src.indexOf('async function applyToCurrent'), src.indexOf('// Why this job can'));
const shown = [];
const el = () => ({ disabled: false, hidden: false, textContent: '', prepend() {}, set textContent(v) { shown.push(v); } });
const els = {};
let runIds = 110, job = 0;
const ctx = {
  console, setTimeout, setInterval, clearInterval, Promise, Date,
  $: id => (els[id] ||= Object.defineProperty(el(), 'textContent', { set(v) { if (id === 'batchMsg') shown.push(v); }, get() { return ''; } })),
  document: { querySelector: () => ({ value: 'auto' }) },
  h: () => ({}), moved() {}, status() {}, refreshSpend() {}, busy: false, settings: { waitForMe: false },
  ADAPTERS: [], adapterFor: () => null, jobWatch: null, currentJob: null, JAFLimits: { newWatch: () => null, clampPause: () => 0 },
  chrome: { tabs: { query: async () => [{ id: 1 }], create: async () => ({ id: 2 }), update: async () => ({}) } },
  bg: async () => ({}),
  openInBatchTab: async () => ({ id: 1 }),
  // The 1st job is slow to fill (a resume upload); the rest fail fast with the same reason, so the other loop hits "3 in a row".
  fillPage: async () => { const n = ++job; await new Promise(r => setTimeout(r, n === 1 ? 400 : 20));
    if (n === 1) return { resume: { source: 'tailored', ok: true }, blockers: [], hasUpload: false };
    const e = new Error('No form fields found.'); throw e; },
  formState: async () => [], waitForManual: async () => 'auto', autoBlockReason: async () => null, autoSubmit: async () => ({ outcome: 'applied', submitted: true }), items: [],
  jobApi: async (path, body) => {
    if (path === '/batch/start') { await new Promise(r => setTimeout(r, 100)); return { ok: true, runId: runIds++, planned: 50 }; }
    if (path === '/batch/next') return { done: false, position: 1, planned: 50, company: 'Cala Health', title: 'x', platform: 'greenhouse', applyUrl: 'https://job-boards.greenhouse.io/x/jobs/1', applicationId: 1, filler: null };
    if (path === '/batch/stop') return { done: true, reason: 'Stopped.', summary: {} };
    return { ok: true };
  },
};
vm.createContext(ctx);
vm.runInContext(batchPart + applyPart + '\nglobalThis.startBatch = startBatch;', ctx);
process.on('unhandledRejection', e => console.log('Unhandled error after that:', e.message));
(async () => {
  const r = await Promise.allSettled(process.env.ONE ? [ctx.startBatch()] : [ctx.startBatch(), new Promise(r => setTimeout(r, 50)).then(() => ctx.startBatch())]); r.forEach(x => x.status === 'rejected' && console.log('startBatch itself then failed:', x.reason.message));
  console.log('Batch messages shown in the panel:');
  for (const m of shown) console.log('  ' + m);
})();
