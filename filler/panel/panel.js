const M = globalThis.JAFMatch;
const $ = id => document.getElementById(id);
const DEFAULTS = { resumeMode: 'tailor', tailorUrl: 'http://localhost:5070', accessKey: '', tailorTimeout: 180, threshold: 0.6, autoRun: false, displayResumePath: true, useAi: true, autoDelay: 15, waitForMe: false, waitMinutes: 5, waitSound: true };

let settings = { ...DEFAULTS };
let tabId = null;
let items = []; // fill report items, each with frameId
let busy = false;

// ---------- helpers ----------
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) e.append(k instanceof Node ? k : String(k));
  return e;
}
const bg = msg => chrome.runtime.sendMessage(msg).then(r => { if (r && r.error) throw new Error(r.error); return r; });
// Time limits for the application being filled (lib/limits.js, docs/no-stop-filler.md step 6). Anything the panel
// says counts as movement.
let jobWatch = null;
const moved = () => { if (jobWatch) jobWatch.last = Date.now(); };
// The page reports each field it filled and each agent action that changed it (content.js progressed()).
chrome.runtime.onMessage.addListener(msg => { if (msg && msg.type === 'progress') moved(); return false; });
// Our own server working (tailoring a resume, answering) isn't a stuck page: it counts as movement while it lasts.
async function alive(promise) {
  const beat = setInterval(moved, 10000);
  try { return await promise; } finally { clearInterval(beat); moved(); }
}
const status = t => { moved(); $('status').textContent = t; };

// How long a page has to answer one message. A page that never answers (a frozen frame, a script stuck in a loop) must
// not hold a batch forever: the message counts as unanswered and is recorded in `stalled`.
const PAGE_WAIT_MS = { fill: 120000, upload: 90000, fillAi: 60000 };
const PAGE_WAIT_DEFAULT_MS = 30000;
let stalled = []; // { frameId, type } of messages a page never answered, since the last fillPage started
async function sendFrame(frameId, msg) {
  // pageTimeoutSec: tests only, to stall a page quickly.
  const limit = settings.pageTimeoutSec ? settings.pageTimeoutSec * 1000 : PAGE_WAIT_MS[msg.type] || PAGE_WAIT_DEFAULT_MS;
  let timer;
  try {
    const late = new Promise(resolve => { timer = setTimeout(() => resolve(STALLED), limit); });
    const r = await Promise.race([chrome.tabs.sendMessage(tabId, { ...msg, target: 'content' }, { frameId }), late]);
    if (r === STALLED) { stalled.push({ frameId, type: msg.type }); return null; }
    if (r && r.error) throw new Error(r.error);
    return r;
  } catch (e) { return null; } finally { clearTimeout(timer); }
}
const STALLED = Symbol('stalled');
async function sendAll(msg) {
  const frames = await chrome.webNavigation.getAllFrames({ tabId }) || [{ frameId: 0 }];
  const res = await Promise.all(frames.map(async f => ({ frameId: f.frameId, res: await sendFrame(f.frameId, msg) })));
  return res.filter(r => r.res);
}

function b64FromBuffer(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function mimeFor(name) {
  if (/\.pdf$/i.test(name)) return 'application/pdf';
  if (/\.docx$/i.test(name)) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (/\.doc$/i.test(name)) return 'application/msword';
  return 'application/octet-stream';
}
async function blobToFile(blob, name) {
  const type = blob.type && blob.type !== 'application/octet-stream' ? blob.type : mimeFor(name);
  return { name, type, b64: b64FromBuffer(await blob.arrayBuffer()) };
}
function nameFromDisposition(res) {
  const cd = res.headers.get('content-disposition') || '';
  const m = cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  return m ? decodeURIComponent(m[1]) : null;
}

// ---------- resume ----------
async function getResume(jd, techStack, page, stackError) {
  if (settings.resumeMode === 'fixed') {
    const { fixedResume } = await chrome.storage.local.get('fixedResume');
    if (!fixedResume) throw new Error('No fixed resume uploaded. Add one in Settings.');
    return fixedResume;
  }
  const base = settings.tailorUrl.replace(/\/+$/, '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), settings.tailorTimeout * 1000);
  let res;
  try {
    res = await alive(fetch(base + '/tailor', { method: 'POST', headers: serverHeaders({ 'Content-Type': 'application/json' }), signal: ctrl.signal,
      body: JSON.stringify({ jd, techStack, stackError, jobUrl: (currentJob && currentJob.jobUrl) || page.url, pageTitle: page.title, copyPath: !!settings.displayResumePath }) }));
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? `Tailor API timed out after ${settings.tailorTimeout}s.` : `Tailor API not reachable at ${base}. Is it running?`);
  } finally { clearTimeout(timer); }
  if (res.status === 401) {
    const message = await SFConnection.noteRefusal(res);
    showSignInIfNeeded();
    throw new Error(message);
  }
  if (!res.ok) throw new Error(`Tailor API returned HTTP ${res.status}.`);

  const ct = res.headers.get('content-type') || '';
  if (/pdf|octet-stream|officedocument|msword/.test(ct)) {
    const file = await blobToFile(await res.blob(), nameFromDisposition(res) || 'resume.pdf');
    return { ...file, source: res.headers.get('X-Resume-Source') || 'tailored', note: res.headers.get('X-Resume-Note') || '', location: res.headers.get('X-Resume-Location') || '' };
  }

  let body = ct.includes('json') ? await res.json() : (await res.text()).trim();
  if (typeof body === 'string') body = { path: body.replace(/^"|"$/g, '') };
  const path = body.path || body.resumePath || '';
  const name = body.fileName || path.split(/[\\/]/).pop() || 'resume.pdf';
  const fileUrl = body.url || (body.id ? `${base}/resume/${encodeURIComponent(body.id)}` : path ? `${base}/file?path=${encodeURIComponent(path)}` : null);
  if (!fileUrl) throw new Error('Tailor response has no id, url or path.');
  // The key goes only to this app's own server, never to an address a response named.
  const fr = await fetch(fileUrl, fileUrl.startsWith(base + '/') ? { headers: serverHeaders() } : {});
  if (!fr.ok) throw new Error(`Couldn't download the resume from ${fileUrl} (HTTP ${fr.status}). The API needs a file endpoint: see README.`);
  return blobToFile(await fr.blob(), name);
}

// The resume attached to the current page, for the download button.
let currentResume = null, currentResumeUrl = null, currentPageUrl = null;
function setCurrentResume(file, url) {
  currentResume = file;
  currentResumeUrl = file ? url : null;
  $('downloadResumeBtn').disabled = !file;
}

function downloadResume() {
  if (!currentResume) return;
  const bin = atob(currentResume.b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([u8], { type: currentResume.type }));
  h('a', { href: url, download: currentResume.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ---------- run ----------
// Fills the given tab and returns what happened, for the batch to decide on.
let fillOverrides = {}; // bank answers replaced for this page only, like the location of an in-person job

async function fillPage(tab) {
  ['blockers', 'resume', 'summary', 'fuzzy', 'ai', 'ask'].forEach(id => { $(id).textContent = ''; });
  items = [];
  stalled = [];
  if (!tab || !/^https?:/.test(tab.url || '')) throw new Error('Open a job application page (http/https) first.');
  tabId = tab.id;
  currentPageUrl = tab.url;
  chrome.runtime.sendMessage({ type: 'agentReset', tabId }).catch(() => {}); // 40 field-agent actions per application (step 5)
  if (currentResumeUrl !== tab.url) setCurrentResume(null); // keep it when you press Fill again on the same page

  status('Scanning the page…');
  await injectScripts();
  let scans = await sendAll({ type: 'scan' });
  // Ashby draws its form with JavaScript after the page has loaded, so give an empty page a few more seconds.
  const empty = list => !list.some(s => s.res.fieldCount || s.res.resumeInput) && !list.some(s => (s.res.blockers || []).some(b => b.level === 'block'));
  for (let i = 0; i < 8 && scans.length && empty(scans); i++) {
    await sleep(1000);
    await injectScripts(); // frames that appeared since
    scans = await sendAll({ type: 'scan' });
  }
  if (!scans.length) throw new Error("Couldn't read this page. Reload it and try again.");

  const blockers = scans.flatMap(s => s.res.blockers || []);
  const fieldCount = scans.reduce((n, s) => n + (s.res.fieldCount || 0), 0);
  // A frame holding the form that stops answering ends this job here: nothing more is filled, and nothing is submitted.
  const formFrames = new Set(scans.filter(s => s.res.fieldCount || s.res.resumeInput || s.res.coverInput).map(s => s.frameId));
  const checkStalled = () => {
    if (stalled.some(x => formFrames.has(x.frameId))) throw Object.assign(new Error('The page stopped answering while it was being filled, so nothing was submitted. Reload it and press Fill to try again.'), { stalled: true });
  };
  const uploadFrame = scans.find(s => s.res.resumeInput);
  if (!fieldCount && !uploadFrame) blockers.push({ level: 'block', text: "No form fields found. Click the site's Apply button first, then press Fill again." });
  renderBlockers(blockers);
  // Don't pay for a resume or AI answers on a page that can't be submitted anyway.
  const blocked = blockers.some(b => b.level === 'block');

  let resume = { attempted: false };
  if (uploadFrame && settings.resumeMode !== 'off' && !blocked) resume = await doResume(uploadFrame.frameId);
  else if (settings.resumeMode !== 'off' && fieldCount && !uploadFrame) $('resume').append(h('div', { class: 'muted' }, 'No resume upload field on this page.'));
  checkStalled();
  const coverFrame = scans.find(s => s.res.coverInput);
  if (coverFrame && !blocked) await doCoverLetter(coverFrame.frameId);
  checkStalled();

  status('Filling fields…');
  // An in-person job's resume shows that job's city; the form's location questions must say the same.
  const place = await jobApi('/job-location', { url: (currentJob && currentJob.jobUrl) || tab.url });
  fillOverrides = place && place.inPerson && place.formLocation ? { location: place.formLocation } : {};
  const fills = await sendAll({ type: 'fill', threshold: Number(settings.threshold) || 0.6, overrides: fillOverrides, agent: !!settings.useAi });
  items = fills.flatMap(f => (f.res.items || []).map(it => ({ ...it, frameId: f.frameId })));
  checkStalled();
  await fillAgainIfNeeded();
  checkStalled();
  // Before paying for AI answers: a form this person can't qualify for gets skipped in a batch.
  if (currentJob) {
    const check = await jobApi('/job-check', { questions: items.map(i => i.question) });
    if (check.skipReason) { renderResults(); return { blockers, fieldCount, resume, hasUpload: !!uploadFrame, skipReason: check.skipReason }; }
  }
  if (settings.useAi && !blocked) {
    await askAi();
    // An answer can reveal a follow-up question, so look once more.
    if (await fillAgainIfNeeded()) await askAi();
    checkStalled();
  }
  renderResults();
  refreshSpend();
  return { blockers, fieldCount, resume, hasUpload: !!uploadFrame };
}

// Bank answers are free, so try them again when the page redrew and wiped the form, or showed a new question.
// Returns whether anything changed.
async function fillAgainIfNeeded() {
  const blanks = (await sendAll({ type: 'blanks' })).flatMap(({ res }) => res.items || []);
  if (!blanks.some(b => b.isNew || ['filled', 'fuzzy'].includes(b.filled))) return false;
  status('The form changed. Filling it again…');
  await sleep(1000);
  const answered = items.filter(i => i.status === 'ai' || i.asked);
  const fills = await sendAll({ type: 'fill', threshold: Number(settings.threshold) || 0.6, overrides: fillOverrides, agent: !!settings.useAi });
  items = fills.flatMap(f => (f.res.items || []).map(it => {
    const known = answered.find(a => a.frameId === f.frameId && a.fid === it.fid);
    return known && it.status !== 'filled' ? known : { ...it, frameId: f.frameId };
  }));
  return true;
}

const injectScripts = () => chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['lib/match.js', 'content.js'] }).catch(() => {});

async function run() {
  if (busy) return;
  busy = true;
  $('runBtn').disabled = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const adapter = adapterFor(tab && tab.url);
    if (adapter) {
      const outcome = await adapter.apply({ applyUrl: tab.url });
      status(`${adapter.name}: ${outcome.outcome === 'applied' ? 'submitted.' : outcome.reason || outcome.outcome}`);
      return;
    }
    await fillPage(tab);
    status('Done. Review the page, answer anything in red, then submit yourself.');
  } catch (e) {
    status(e.message);
  } finally {
    busy = false;
    $('runBtn').disabled = false;
  }
}

// Text aimed at an AI (owner's rule, 2026-11-24): that question is skipped and left blank; the application goes on.
const SKIPPED = 'Skipped: text aimed at an AI. Left blank; the application goes on.';
const skipIt = it => { it.status = 'skipped'; it.reason = SKIPPED; };

// Questions the bank couldn't answer go to the server. Whatever comes back has already passed its safety checks.
async function askAi() {
  const open = [];
  for (const { frameId, res } of await sendAll({ type: 'blanks' })) {
    for (const blank of res.items || []) {
      let it = items.find(i => i.frameId === frameId && i.fid === blank.fid);
      if (!it) { it = { ...blank, frameId, status: 'unknown' }; items.push(it); }
      it.section = blank.section;
      if (it.asked) continue; // once per question, so filling again never pays twice
      if (it.status === 'filled' || it.status === 'fuzzy' || it.status === 'site' || it.status === 'site-fuzzy') it.status = 'failed'; // said it filled, but it's empty
      open.push(it);
    }
  }
  if (!open.length) return;
  status(`Asking the AI about ${open.length} question(s)…`);
  const key = it => `${it.frameId}:${it.fid}`;
  for (const it of open) {
    it.asked = true;
    if (it.kind !== 'combo') continue;
    const read = await sendFrame(it.frameId, { type: 'readOptions', fid: it.fid });
    // A search box with a long list (schools, for example) shows only part of it, so the answer gets typed in instead.
    if (read && read.options.length) it.options = read.options.length >= 100 ? [] : read.options;
  }
  const r = await jobApi('/ai/answer', { url: (currentJob && currentJob.jobUrl) || currentPageUrl, jd: $('jdOverride').value.trim(),
    questions: open.map(it => ({ id: key(it), question: it.question, kind: it.kind, options: it.options, section: it.section })) });
  if (!r.answers || r.ok === false) {
    $('ai').append(h('div', { class: 'blocker warn' }, `⚠ AI: ${r.message || 'no reply.'} These questions need you.`));
    open.forEach(it => { it.aiNote = 'The AI could not be asked.'; });
    return;
  }
  for (const it of open) {
    const a = r.answers[key(it)];
    if (!a) continue;
    if (a.status === 'skipped' || a.status === 'ai_check') { skipIt(it); continue; } // the server read it as aimed at an AI
    if (a.status !== 'answered') { it.aiNote = a.reason; continue; }
    const done = await sendFrame(it.frameId, { type: 'fillAi', fid: it.fid, answer: a.answer, source: a.source, agent: !!settings.useAi, searchBox: it.kind === 'combo' && !(it.options || []).length });
    if (done && done.aiCheck) { skipIt(it); continue; } // the field agent met text aimed at an AI
    if (done && done.ok) { it.status = 'ai'; it.answer = a.answer; it.aiSource = a.source || 'ai'; }
    else it.aiNote = "The AI's answer couldn't be put in this field.";
  }
}

async function refreshSpend() {
  const r = await jobApi('/spend');
  if (r && r.limit !== undefined) $('spendLine').textContent = `AI spending: $${Number(r.spent).toFixed(4)} of $${r.limit}`;
}

async function doResume(frameId) {
  const box = $('resume');
  try {
    status(settings.resumeMode === 'tailor' ? 'Making your resume…' : 'Loading your resume…');
    const top = await sendFrame(0, { type: 'pageText' }) || { text: '', title: '', url: '' };
    const override = $('jdOverride').value.trim();
    let jd = override || top.text;
    let stack = [], stackError = null;
    if (settings.resumeMode === 'tailor') {
      const r = await jobApi('/tech-stack', { url: (currentJob && currentJob.jobUrl) || top.url, jd });
      if (r.ok) {
        stack = r.tools;
        if (!override && r.fullJd) jd = r.fullJd;
        box.append(h('div', { class: 'muted' }, `Tech stack (${stack.length}${r.source === 'ai' ? ', read by the AI' : ''}):`), h('div', { class: 'chips' }, stack.map(t => h('span', { class: 'chip' }, t))));
      } else stackError = r.message || 'No tech stack.';
    }
    const file = await getResume(jd, stack, top, stackError);
    setCurrentResume(file, currentPageUrl);
    if (file.source === 'backup') box.append(h('div', { class: 'blocker warn' }, `⚠ Using your backup resume. ${file.note}`));
    else if (file.location) box.append(h('div', { class: 'muted' }, `Resume location: ${file.location}`));
    status('Uploading the resume and waiting for the site to parse it…');
    const up = await sendFrame(frameId, { type: 'upload', file });
    box.append(h('div', { class: up && up.ok ? 'ok' : 'blocker' }, up ? up.detail : 'Upload failed: attach the resume manually.'));
    return { attempted: true, ok: !!(up && up.ok), source: file.source || null };
  } catch (e) {
    box.append(h('div', { class: 'blocker' }, `Resume: ${e.message} Attach it manually.`));
    return { attempted: true, ok: false, source: null };
  }
}

// The same cover letter for every job, from the app (GET /cover-letter), into the page's cover letter box.
async function doCoverLetter(frameId) {
  const box = $('resume');
  try {
    status('Attaching the cover letter…');
    const base = settings.tailorUrl.replace(/\/+$/, '');
    let res;
    try { res = await fetch(base + '/cover-letter', { headers: serverHeaders() }); } catch (e) { throw new Error(`The app isn't reachable at ${base}.`); }
    if (res.status === 404) {
      const body = await res.json().catch(() => ({}));
      box.append(h('div', { class: 'blocker warn' }, `⚠ Cover letter: ${body.message || 'none is set up.'}`));
      return { attempted: true, ok: false };
    }
    if (!res.ok) throw new Error(`The app returned HTTP ${res.status}.`);
    const file = await blobToFile(await res.blob(), nameFromDisposition(res) || 'Cover_Letter.pdf');
    const up = await sendFrame(frameId, { type: 'upload', file, slot: 'cover' });
    box.append(h('div', { class: up && up.ok ? 'ok' : 'blocker' }, up ? `Cover letter: ${up.detail}` : 'Cover letter upload failed: attach it manually.'));
    return { attempted: true, ok: !!(up && up.ok) };
  } catch (e) {
    box.append(h('div', { class: 'blocker' }, `Cover letter: ${e.message} Attach it manually.`));
    return { attempted: true, ok: false };
  }
}

function renderBlockers(list) {
  const box = $('blockers');
  const seen = new Set();
  for (const b of list) {
    if (seen.has(b.text)) continue;
    seen.add(b.text);
    box.append(h('div', { class: 'blocker' + (b.level === 'warn' ? ' warn' : '') }, (b.level === 'warn' ? '⚠ ' : '⛔ ') + b.text));
  }
}

// Crosshair button that scrolls the page to the item's field.
function locateBtn(it) {
  const b = h('button', { class: 'locate', title: 'Show on page', 'aria-label': 'Show on page',
    onclick: async () => { const r = await sendFrame(it.frameId, { type: 'reveal', fid: it.fid }); if (!r || !r.ok) status((r && r.detail) || 'Field not found on the page.'); } });
  b.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">' +
    '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>';
  return b;
}

const cardTitle = it => h('div', { class: 'qrow' }, h('div', { class: 'q' }, it.question), locateBtn(it));

function renderResults() {
  const count = s => items.filter(i => s.includes(i.status)).length;
  const fuzzy = items.filter(i => (i.status === 'fuzzy' || i.status === 'site-fuzzy') && !i.done);
  const ask = items.filter(i => ['unknown', 'needs', 'failed'].includes(i.status) && !i.done);
  const sens = items.filter(i => i.status === 'sensitive');

  $('summary').textContent = '';
  $('summary').append(h('div', { class: 'summary' },
    h('div', { class: 'stat s-filled' }, h('b', {}, count(['filled', 'manual'])), 'filled'),
    h('div', { class: 'stat s-ai' }, h('b', {}, count(['ai'])), 'by AI'),
    h('div', { class: 'stat s-fuzzy' }, h('b', {}, fuzzy.length), 'to verify'),
    h('div', { class: 'stat s-ask' }, h('b', {}, ask.length), 'need you'),
    h('div', { class: 'stat s-site' }, h('b', {}, count(['site'])), 'kept site value'),
    h('div', { class: 'stat s-failed' }, h('b', {}, count(['failed'])), "couldn't fill"),
    h('div', { class: 'stat s-total' }, h('b', {}, items.length), 'fields')));

  const fz = $('fuzzy');
  fz.textContent = '';
  if (fuzzy.length) {
    fz.append(h('h3', {}, 'Verify these matches (yellow)'));
    for (const it of fuzzy) {
      const value = it.status === 'site-fuzzy' ? it.value : it.answer;
      fz.append(h('div', { class: 'card' },
        cardTitle(it),
        h('div', { class: 'meta' }, (it.topic ? `Same topic (${it.topic}) as "${it.matched}". ` : `Matched to "${it.matched}" (${Math.round((it.score || 0) * 100)}%). `) +
          `${it.status === 'site-fuzzy' ? 'Site filled' : 'Filled'}: ${value}`),
        h('div', { class: 'actions' },
          h('button', { class: 'primary', onclick: () => resolveFuzzy(it, 'confirm') }, '✓ Same question'),
          h('button', { onclick: () => resolveFuzzy(it, 'wrong') }, '✗ Different question'))));
    }
  }

  const aiBox = $('ai');
  [...aiBox.querySelectorAll('.card, h3')].forEach(e => e.remove());
  const byAi = items.filter(i => i.status === 'ai');
  if (byAi.length) {
    aiBox.append(h('h3', {}, 'Answered by the AI (purple)'));
    for (const it of byAi) aiBox.append(h('div', { class: 'card' }, cardTitle(it), h('div', { class: 'meta' }, it.answer)));
  }

  const ak = $('ask');
  ak.textContent = '';
  if (ask.length) {
    ak.append(h('h3', {}, 'Needs your answer (red)'));
    for (const it of ask) {
      let input;
      if (it.options && it.options.length && it.kind !== 'checkbox') input = h('select', {}, h('option', { value: '' }, 'Choose…'), it.options.map(o => h('option', { value: o }, o)));
      else if (it.kind === 'textarea') input = h('textarea', { rows: 4 });
      else if (it.kind === 'check1') input = h('select', {}, h('option', { value: 'Yes' }, 'Check it'), h('option', { value: 'No' }, 'Leave unchecked'));
      else input = h('input', { type: 'text', placeholder: it.kind === 'checkbox' ? 'Options separated by ;  e.g. ' + (it.options || []).slice(0, 2).join('; ') : '' });
      const note = it.status === 'failed' ? "Couldn't fill this field automatically. Fill it on the page; Save will still learn it."
        : it.status === 'needs' ? `Known question "${it.matched}" with no saved answer yet.` : 'New question.';
      const aiNote = it.aiNote ? ` AI: ${it.aiNote}` : '';
      ak.append(h('div', { class: 'card' },
        cardTitle(it),
        h('div', { class: 'meta' }, note + aiNote),
        input,
        h('div', { class: 'actions' },
          h('button', { class: 'primary', onclick: () => answerItem(it, input.value) }, 'Fill & remember'),
          h('button', { onclick: () => { it.done = true; renderResults(); } }, 'Skip'))));
    }
  }
  if (sens.length) ak.append(h('div', { class: 'blocker warn' }, `⚠ ${sens.length} sensitive field(s) (SSN, date of birth, IDs…) left for you. These are never stored.`));
  const skipped = items.filter(i => i.status === 'skipped');
  if (skipped.length) ak.append(h('div', { class: 'blocker warn' }, `⚠ ${skipped.length} question(s) with text aimed at an AI skipped and left blank: ${skipped.map(i => i.question).join('; ').slice(0, 200)}`));
}

async function resolveFuzzy(it, action) {
  const r = await sendFrame(it.frameId, { type: 'resolve', fid: it.fid, action });
  if (!r || !r.ok) { status('That field is no longer on the page.'); return; }
  if (action === 'confirm') {
    await bg({ type: 'addAlias', entryId: it.entryId, question: it.question });
    it.status = it.status === 'site-fuzzy' ? 'site' : 'filled';
  } else {
    await bg({ type: 'addNotAlias', entryId: it.entryId, question: it.question });
    it.status = it.status === 'site-fuzzy' ? 'site' : 'unknown';
    it.entryId = null;
  }
  renderResults();
}

async function answerItem(it, value) {
  value = (value || '').trim();
  if (!value) return;
  const r = await sendFrame(it.frameId, { type: 'answer', fid: it.fid, answer: value });
  if (!r) { status('That field is no longer on the page.'); return; }
  await bg({ type: 'saveItems', items: [{ question: it.question, answer: value, kind: it.kind, options: it.options, entryId: it.status === 'needs' ? it.entryId : null }] });
  if (r.ok) { it.status = 'manual'; it.done = true; }
  else { it.status = 'failed'; status('Saved the answer, but couldn\'t put it in the field. Fill it on the page.'); }
  renderResults();
}

async function savePage() {
  if (!tabId) { status('Run Fill first.'); return; }
  const res = await sendAll({ type: 'save' });
  const all = res.flatMap(r => r.res.items || []);
  if (!all.length) { status('Nothing to save on this page.'); return; }
  const r = await bg({ type: 'saveItems', items: all });
  const skipped = items.filter(i => (i.status === 'fuzzy' || i.status === 'site-fuzzy') && !i.done).length;
  status(`Saved: ${r.created} new, ${r.updated} updated.` + (skipped ? ` ${skipped} unverified match(es) not saved.` : ''));
}

// ---------- bank tab ----------
async function renderBank() {
  const bank = await bg({ type: 'getBank' });
  const q = M.normalize($('bankSearch').value);
  const list = Object.values(bank.entries)
    .filter(e => !q || M.normalize(e.q + ' ' + e.answer + ' ' + e.aliases.join(' ')).includes(q))
    .sort((a, b) => (!a.answer) - (!b.answer) || (b.updatedAt || 0) - (a.updatedAt || 0));
  $('bankCount').textContent = `${Object.keys(bank.entries).length} questions`;
  const box = $('bankList');
  box.textContent = '';
  for (const e of list) {
    const ans = (e.options && e.options.length && !e.verify) ?
      h('input', { type: 'text', list: 'opt-' + e.id, value: e.answer }) :
      h(e.verify ? 'textarea' : 'input', { type: 'text', value: e.answer });
    if (e.verify) ans.value = e.answer;
    const dl = e.options && e.options.length ? h('datalist', { id: 'opt-' + e.id }, e.options.map(o => h('option', { value: o }))) : null;
    const verify = h('input', { type: 'checkbox', ...(e.verify ? { checked: true } : {}) });
    const save = async () => { await bg({ type: 'putEntry', entry: { id: e.id, answer: ans.value.trim(), verify: verify.checked } }); };
    ans.addEventListener('change', save);
    verify.addEventListener('change', save);
    box.append(h('div', { class: 'card entry' },
      h('div', { class: 'q' }, e.q, e.answer ? '' : h('span', { class: 'muted' }, '  · no answer yet')),
      h('div', { class: 'meta', title: e.aliases.join('\n') }, `${e.aliases.length} wording(s) · used ${e.uses || 0}×` +
        (M.isJunkEntry(e) ? ' · not used for matching (its wording is only a placeholder or an id)' :
          (M.topicOf(e.q) ? ` · topic: ${M.topicOf(e.q).name}` : ''))),
      ans, dl,
      h('div', { class: 'actions' },
        h('label', { class: 'check' }, verify, 'Always ask me to verify'),
        h('button', { class: 'danger', onclick: async () => { await bg({ type: 'deleteEntry', id: e.id }); renderBank(); } }, 'Delete'))));
  }
}

async function exportBank() {
  const bank = await bg({ type: 'getBank' });
  const url = URL.createObjectURL(new Blob([JSON.stringify(bank, null, 2)], { type: 'application/json' }));
  h('a', { href: url, download: `answer-bank-${new Date().toISOString().slice(0, 10)}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function importBankFile(file) {
  try {
    const data = JSON.parse(await file.text());
    const r = await bg({ type: 'importBank', data, mode: 'merge' });
    $('bankCount').textContent = `Imported ${r.imported} questions.`;
    renderBank();
  } catch (e) { $('bankCount').textContent = 'Import failed: ' + e.message; }
}

// ---------- settings ----------
// A download from the website (connection.json) says where the server is and carries the key; Settings don't show them.
// Its other settings are kept on the website too, except the fixed resume file (a file on this computer).
const WEBSITE_SETTINGS = ['resumeMode', 'tailorTimeout', 'threshold', 'autoRun', 'useAi', 'displayResumePath'];
let connection = null;
let idHeaders = {};
async function loadSettings() {
  const { settings: s, fixedResume } = await chrome.storage.local.get(['settings', 'fixedResume']);
  settings = { ...DEFAULTS, ...(s || {}) };
  // Chrome blocks port 5060 (SIP) as unsafe, so move settings saved with it.
  settings.tailorUrl = settings.tailorUrl.replace(/:5060(?=\/|$)/, ':5070');
  connection = await SFConnection.load();
  idHeaders = { 'X-Job-Apply-Device': await SFConnection.device(), 'X-Job-Apply-Version': SFConnection.version() };
  if (connection) {
    settings.tailorUrl = connection.server;
    settings.accessKey = connection.key;
    // A linked copy's settings live on the website (its Smart Filler section); the last ones read are kept for offline.
    try {
      const res = await fetch(connection.server + '/crawl/settings', { headers: serverHeaders() });
      if (res.ok) {
        const site = await res.json();
        Object.assign(settings, site);
        await chrome.storage.local.set({ siteSettings: site });
      }
    } catch (e) {
      const { siteSettings } = await chrome.storage.local.get('siteSettings');
      Object.assign(settings, siteSettings || {});
    }
    // The pause typed on the Run screen wins over the website's on this Chrome.
    if (s && s.autoDelayHere) settings.autoDelay = s.autoDelay;
  }
  for (const k of ['resumeMode', 'tailorUrl', 'accessKey', 'tailorTimeout', 'threshold']) $(k).value = settings[k];
  // The Run screen: "Wait for me", its minutes, and the pause between Auto jobs (5 to 60 seconds; an older 1 shows as 5).
  settings.autoDelay = JAFLimits.clampPause(settings.autoDelay);
  settings.waitMinutes = JAFLimits.clampWaitMinutes(settings.waitMinutes);
  $('autoDelay').value = settings.autoDelay;
  $('waitForMe').checked = !!settings.waitForMe;
  $('waitSound').checked = settings.waitSound !== false;
  $('waitMinutes').value = settings.waitMinutes;
  for (const k of WEBSITE_SETTINGS) $(k).closest('label').hidden = !!connection;
  $('websiteSettings').hidden = !connection;
  $('connectionFields').hidden = !!connection;
  $('connectedAs').hidden = !connection;
  if (connection) {
    const { signedIn } = await chrome.storage.local.get('signedIn');
    $('connectedAs').textContent = `Linked to ${connection.site || connection.server}${signedIn && signedIn.name ? ` as ${signedIn.name}` : ''}.`;
  }
  $('workdayWhere').value = workdayWhere();
  $('waitNote').hidden = workdayWhere() !== 'server';
  $('useAi').checked = !!settings.useAi;
  $('autoRun').checked = !!settings.autoRun;
  $('displayResumePath').checked = !!settings.displayResumePath;
  $('fixedName').textContent = fixedResume ? `Stored: ${fixedResume.name}` : 'No fixed resume stored.';
}

async function saveSettings() {
  // A linked copy's address and key come from its download, so they aren't saved from the (hidden) fields.
  settings = { resumeMode: $('resumeMode').value, tailorUrl: connection ? DEFAULTS.tailorUrl : ($('tailorUrl').value.trim() || DEFAULTS.tailorUrl),
    accessKey: connection ? '' : $('accessKey').value.trim(),
    tailorTimeout: Math.max(10, Number($('tailorTimeout').value) || 180),
    threshold: Math.min(0.95, Math.max(0.4, Number($('threshold').value) || 0.6)), autoRun: $('autoRun').checked,
    displayResumePath: $('displayResumePath').checked, useAi: $('useAi').checked,
    autoDelay: settings.autoDelay, autoDelayHere: settings.autoDelayHere, waitForMe: settings.waitForMe, waitMinutes: settings.waitMinutes, waitSound: settings.waitSound, workdayWhere: $('workdayWhere').value === 'server' ? 'server' : 'chrome' };
  const f = $('fixedFile').files[0];
  const toSet = { settings };
  if (f) toSet.fixedResume = await blobToFile(f, f.name);
  await chrome.storage.local.set(toSet);
  $('settingsMsg').textContent = 'Saved.';
  setTimeout(() => { $('settingsMsg').textContent = ''; }, 2000);
  loadSettings();
}

// The Run screen's boxes are saved as soon as they change. pause: the pause box was the one changed.
async function saveRunPrefs(pause) {
  settings.autoDelay = JAFLimits.clampPause($('autoDelay').value);
  settings.waitForMe = $('waitForMe').checked;
  settings.waitSound = $('waitSound').checked;
  settings.waitMinutes = JAFLimits.clampWaitMinutes($('waitMinutes').value);
  if (pause) settings.autoDelayHere = true;
  $('autoDelay').value = settings.autoDelay;
  $('waitMinutes').value = settings.waitMinutes;
  const { settings: saved } = await chrome.storage.local.get('settings');
  await chrome.storage.local.set({ settings: { ...(saved || {}), autoDelay: settings.autoDelay, waitForMe: settings.waitForMe,
    waitMinutes: settings.waitMinutes, waitSound: settings.waitSound, ...(settings.autoDelayHere ? { autoDelayHere: true } : {}) } });
}

// ---------- jobs from the database ----------
// Every request to the app's server carries this copy's access key, and which Chrome and version it is.
const serverHeaders = (headers = {}) => ({ ...headers, ...(settings.accessKey ? { 'X-Job-Apply-Key': settings.accessKey } : {}), ...idHeaders });

let openedJobUrl = null; // the job's Apply URL, in case the site redirects to a different address
let currentJob = null;   // the batch's current job

async function jobApi(path, body) {
  const base = settings.tailorUrl.replace(/\/+$/, '');
  let res;
  try {
    res = await alive(fetch(base + path, body ? { method: 'POST', headers: serverHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(body) } : { headers: serverHeaders() }));
  } catch (e) {
    return { message: `Server not reachable at ${base}. Is it running?` };
  }
  if (res.status === 401) {
    const message = await SFConnection.noteRefusal(res);
    await showSignInIfNeeded();
    return { message };
  }
  SFConnection.noteLatest(res);
  if (!(res.headers.get('content-type') || '').includes('json'))
    return { message: `${base}${path} returned HTTP ${res.status}. Restart server.py so it has this route.` };
  return res.json();
}

// Opens a URL in the tab and waits for it to load and render its form.
// Resolves to the tab, or null when the tab was closed (before or while the page loaded).
function openAndWait(id, url) {
  return new Promise(resolve => {
    let finished = false;
    const finish = async () => {
      if (finished) return;
      finished = true;
      chrome.tabs.onUpdated.removeListener(onUpdate);
      setTimeout(async () => resolve(await chrome.tabs.get(id).catch(() => null)), 3000);
    };
    const onUpdate = (tid, info) => { if (tid === id && info.status === 'complete') finish(); };
    chrome.tabs.onUpdated.addListener(onUpdate);
    chrome.tabs.update(id, { url }).catch(() => finish());
    setTimeout(finish, 30000);
  });
}

// A batch's job, opened in the batch's tab; if that tab was closed, in a new one, which the batch then keeps using.
async function openInBatchTab(url) {
  let tab = await openAndWait(batch.tabId, url);
  if (!tab) {
    batch.tabId = (await chrome.tabs.create({ url: 'about:blank', active: true })).id;
    tab = await openAndWait(batch.tabId, url);
  }
  return tab;
}

async function nextJob() {
  const r = await jobApi('/next-job');
  if (!r.found) { $('jobMsg').textContent = r.message || 'No job found.'; return; }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  openedJobUrl = r.applyUrl;
  $('jobMsg').textContent = `${r.companyAndTitle} · ${r.platform} (${r.remaining} in the queue)`;
  status('Opening the next job…');
  if (!tab || !(await openAndWait(tab.id, r.applyUrl))) { status('The tab was closed before the job opened. Press Next job again.'); return; }
  run();
}

async function markApplied() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let r = await jobApi('/mark-applied', { url: tab && tab.url });
  if (!r.ok && openedJobUrl) r = await jobApi('/mark-applied', { url: openedJobUrl });
  $('jobMsg').textContent = r.ok ? `Marked as applied: ${r.companyAndTitle}` : (r.message || "This job isn't in the database.");
  if (r.ok) openedJobUrl = null;
}

// ---------- adapters: which filler a site gets ----------
// Most application forms are one page and are filled here, in your tab. Multi-page sites that need an account
// (Workday) go to the page-by-page filler: in this Chrome, in your tab (docs/phase-3-workday.md), or for an admin who
// chose it, on the server in its own Chrome window. In an Auto batch it submits once nothing on Review blocks it;
// otherwise it stops at Review: you check it and click Submit, and this panel sees the result.
const ADAPTERS = [
  { name: 'Page-by-page filler', hosts: /\.(myworkdayjobs|myworkdaysite)\.com$/i,
    apply: job => (workdayWhere() === 'chrome' ? applyWorkdayHere(job) : applyWithSmartFiller(job)) },
];

// ---------- Workday in this Chrome ----------
// A copy downloaded from the website fills Workday in its own Chrome; the server's own copy (loaded from the repo) on
// the server, as before. Settings can change it (on the server: admins only).
const workdayWhere = () => settings.workdayWhere || (connection ? 'chrome' : 'server');
let workdayModule = null;
async function workdayFiller() {
  if (!workdayModule) {
    globalThis.SFExtension = true; // the engine's copy then never reaches for the server's own files
    workdayModule = await import('../workday/run.js');
  }
  return workdayModule;
}
const SUBMITTED_TEXT = /application (was |has been )?(submitted|received)|thank you for (applying|your application)|we.ve received your application/i;

async function coverLetterFile() {
  const res = await fetch(settings.tailorUrl.replace(/\/+$/, '') + '/cover-letter', { headers: serverHeaders() });
  if (!res.ok) return null;
  return blobToFile(await res.blob(), nameFromDisposition(res) || 'Cover_Letter.pdf');
}

// After Review, in a batch: waits for you to press Submit on the page (its confirmation shows), or for a batch button.
// A page that can't be read is only "closed" when the tab is gone: right after Submit the page is loading the next one,
// and reading it fails for a moment (C2Q Health Solutions, Nov 17: a submitted application was logged as not sent).
async function waitForSubmit(tabId) {
  let unreadable = 0;
  for (;;) {
    await sleep(2000);
    if (batch && batch.stop) return { outcome: 'stopped' };
    if (manualChoice) return manualChoice;
    let text = '';
    try {
      const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: () => (document.body ? document.body.innerText.slice(0, 5000) : '') });
      text = (res && res.result) || '';
      unreadable = 0;
    } catch (e) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab) return { outcome: 'needs_human', reason: 'Filled to Review; the tab was closed without submitting.' };
      // Open but unreadable for a minute (a Chrome page, a site that blocks extensions): you decide with the buttons.
      if (++unreadable === 30) (batch ? batchMsg : status)('Smart Filler can\'t read this tab. If you submitted, press Applied; otherwise Needs me later or Skip.');
      continue;
    }
    if (SUBMITTED_TEXT.test(text)) return { outcome: 'applied', submitted: true, reason: null };
  }
}

// A question from the Workday filler (job-site accounts, docs/site-accounts.md): kind 'code' (a code the site emailed),
// 'done' (they opened the link the site emailed), 'password' (save the one they use there, optional) or 'wait' ("Wait
// for me": a stop they can fix in the window, shown with a countdown to its deadline). Resolves to { code } |
// { done: true } | { password } | null (Skip, a newer question, or no answer in time: 10 minutes, or a wait's deadline).
// What is typed goes only to the filler, never into the page's history or the panel's own storage.
let askOpen = null;
const soundOn = () => settings.waitSound !== false;
function askInPanel({ kind, text, signal, confirmLabel, deadline }) {
  if (askOpen) askOpen(null);
  return new Promise(resolve => {
    const box = $('askBox'), input = $('askInput'), countdown = $('askCountdown');
    const wait = kind === 'wait';
    let tick = null;
    const done = value => {
      if (askOpen !== finish) return;
      askOpen = null;
      clearTimeout(timer);
      clearInterval(tick);
      JAFAlarm.stopAlarm();
      countdown.hidden = true;
      signal?.removeEventListener('abort', cancel);
      box.hidden = true;
      input.value = '';
      resolve(value);
    };
    const finish = done;
    const cancel = () => done(null);
    askOpen = finish;
    const timer = setTimeout(() => done(null), wait ? Math.max(0, deadline - Date.now()) : 10 * 60 * 1000);
    signal?.addEventListener('abort', cancel, { once: true });
    $('askText').textContent = wait ? `Needs you: ${text} Fix it in the job's window, then continue.` : text;
    countdown.hidden = !wait;
    if (wait) {
      const show = () => {
        const sec = Math.ceil(Math.max(0, deadline - Date.now()) / 1000);
        countdown.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')} left`;
      };
      show();
      tick = setInterval(show, 1000);
    }
    input.hidden = kind === 'done' || wait;
    input.type = kind === 'password' ? 'password' : 'text';
    input.placeholder = kind === 'code' ? 'Code from the email' : kind === 'password' ? 'Your password on this site' : '';
    $('askOk').textContent = confirmLabel ?? (wait ? 'I fixed it, continue' : kind === 'done' ? 'Done' : kind === 'password' ? 'Save it' : 'Use this code');
    $('askSkip').textContent = wait ? 'Skip now' : 'Skip';
    $('askOk').onclick = () => {
      const value = input.value.trim();
      if (kind === 'done' || wait) return done({ done: true });
      if (!value) return;
      done(kind === 'code' ? { code: value } : { password: input.value });
    };
    $('askSkip').onclick = () => done(null);
    box.hidden = false;
    // The alarm rings while the filler waits on the person (work/20261208-wait-for-me-sound).
    if ((wait || kind === 'done') && soundOn()) JAFAlarm.startAlarm();
    if (!input.hidden) input.focus();
  });
}

// Fills one Workday job in this Chrome's tab. Returns { outcome, reason, submitted } like applyWithSmartFiller.
async function applyWorkdayHere(job) {
  const say = t => (batch ? batchMsg : status)(`${job.company ? job.company + ': ' : ''}${t}`);
  // Chrome lets no extension work on its own pages (a new tab, chrome://extensions). A batch's tab can be one of those
  // when the batch starts, so the job is opened in it first, the way a batch opens every other job (in a new tab if
  // that one was closed).
  let tabId;
  if (batch) {
    const opened = await openInBatchTab(job.applyUrl);
    if (!opened) return { outcome: 'needs_human', reason: 'The job could not be opened in a tab.' };
    tabId = opened.id;
  } else {
    tabId = ((await chrome.tabs.query({ active: true, currentWindow: true }))[0] || {}).id;
    if (!tabId) return { outcome: 'needs_human', reason: 'No tab to fill in.' };
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return { outcome: 'needs_human', reason: 'The tab to fill in was closed.' };
    if (!/^https?:/i.test(tab.url || '') && !(await openAndWait(tabId, job.applyUrl))) {
      return { outcome: 'needs_human', reason: 'The tab was closed while the job was opening.' };
    }
  }
  try { await bg({ type: 'syncBank' }); } catch (e) { /* the copy in Chrome is used */ }
  const { bank, fixedResume } = await chrome.storage.local.get(['bank', 'fixedResume']);
  const stop = { stopped: false };
  manualChoice = null;
  if (batch) $('batchManual').hidden = false;
  // Out of time (step 6) stops it too, but never once it's pressing Submit (onSubmit).
  const watch = setInterval(() => { if (batch && (batch.stop || manualChoice)) stop.stopped = true; if (jobWatch && jobWatch.stop.stopped) stop.stopped = true; }, 300);
  try {
    const W = await workdayFiller();
    say('Filling this Workday application in this tab. Keep this panel open. Chrome shows "Smart Filler started debugging this browser" while it fills.');
    let r;
    try {
      r = await W.fillWorkday({ tabId, url: job.applyUrl, base: settings.tailorUrl.replace(/\/+$/, ''), headers: async (extra = {}) => serverHeaders(extra),
        bank: (bank && bank.entries) || {},
        getResume: settings.resumeMode === 'tailor' ? (jd, techStack, page, stackError) => getResume(jd, techStack, page, stackError) : null,
        getCoverLetter: coverLetterFile, fallbackResume: settings.resumeMode === 'off' ? null : fixedResume || null,
        submit: !!(batch && currentMode() === 'auto' && job.applicationId), applicationId: Number.isInteger(job.applicationId) ? job.applicationId : null,
        jobRegion: job.region === 'us' ? 'us' : '', useAi: !!settings.useAi, say, stop, ask: askInPanel, company: job.company || '',
        waitMinutes: settings.waitForMe ? JAFLimits.clampWaitMinutes(settings.waitMinutes) : 0,
        alarm: { start: () => { if (soundOn()) JAFAlarm.startAlarm(); }, stop: () => JAFAlarm.stopAlarm() },
        focus: async () => { const tab = await chrome.tabs.update(tabId, { active: true }); if (tab) await chrome.windows.update(tab.windowId, { focused: true }); },
        onSubmit: () => { if (jobWatch && jobWatch.reason) return false; if (jobWatch) jobWatch.submitting = true; return true; } });
    } catch (e) {
      return { outcome: 'needs_human', reason: `Smart Filler couldn't fill this tab: ${e.message}` };
    }
    if (batch) batch.resumeSource = r.resumeSource || null;
    const todo = (r.needsYou || []).map(n => `${n.page}: ${n.todo}`);
    if (todo.length) $('resume').prepend(h('div', { class: 'blocker warn' }, `What you need to do: ${todo.join(' · ')}`));
    if (batch && batch.stop) return { outcome: 'stopped' };
    if (manualChoice) return manualChoice;
    if (r.status === 'submitted') return { outcome: 'applied', submitted: true, reason: null };
    if (r.status === 'ready') {
      if (!batch) return { outcome: 'ready', reason: 'Filled to Review. Check it and press Submit on the page.' };
      say('Filled to Review. Check it and press Submit on the page, or use the buttons below.');
      return waitForSubmit(tabId);
    }
    const outcome = { closed: 'closed', skipped: 'skipped', stopped: batch ? 'stopped' : 'needs_human' }[r.status] || 'needs_human';
    return { outcome, reason: r.reason };
  } finally {
    clearInterval(watch);
    if (batch) $('batchManual').hidden = true;
  }
}
function adapterFor(url) {
  let host = '';
  try { host = new URL(url).hostname; } catch (e) { return null; }
  return ADAPTERS.find(a => a.hosts.test(host)) || null;
}

const SMART_OUTCOME = { submitted: 'applied', closed: 'closed', skipped: 'skipped', account_issue: 'account_issue' };

// Runs the page-by-page filler on one job and waits for it. Returns { outcome, reason, submitted }.
async function applyWithSmartFiller(job) {
  // A batch job carries its application id: in an Auto batch the server lets the filler submit it. Without one (the
  // Fill button) it stops at Review.
  const body = { url: job.applyUrl, company: job.company || '', ...(job.applicationId ? { applicationId: job.applicationId } : {}) };
  let start = await jobApi('/smart-fill/start', body);
  // The last run may still be closing its window (after Skip, say): give it a moment rather than failing this job.
  for (let i = 0; i < 10 && start.busy; i++) {
    await sleep(2000);
    start = await jobApi('/smart-fill/start', body);
  }
  if (start.busy && batch) {
    // Still busy: this job was never tried, so it goes back in the queue and the batch stops.
    batch.stop = true;
    batchMsg('The page-by-page filler is still busy with an earlier job. Close its window, then start the batch again.');
    return { outcome: 'stopped' };
  }
  if (!start.ok) return { outcome: 'needs_human', reason: start.message || 'The page-by-page filler could not start.' };
  const say = t => (batch ? batchMsg : status)(t);
  manualChoice = null;
  if (batch) $('batchManual').hidden = false;
  try {
    for (;;) {
      await sleep(2000);
      if (batch && (batch.stop || manualChoice)) {
        await jobApi(`/smart-fill/${start.id}/stop`, {});
        return batch.stop ? { outcome: 'stopped' } : manualChoice;
      }
      const s = await jobApi(`/smart-fill/${start.id}`);
      if (s.message) say(`${job.company ? job.company + ': ' : ''}${s.message}`);
      if (s.state !== 'done') continue;
      if (batch) batch.resumeSource = s.resumeSource || null;
      const outcome = SMART_OUTCOME[s.status] || 'needs_human';
      return { outcome, reason: outcome === 'applied' ? null : s.reason, submitted: s.status === 'submitted' };
    }
  } finally {
    $('batchManual').hidden = true;
  }
}

// ---------- batches ----------
let batch = null;
let starting = false; // a start is talking to the server: a second click then must not start a second batch
let manualChoice = null; // set by the Applied, Needs me later and Skip buttons
const sleep = ms => new Promise(r => setTimeout(r, ms));
const currentMode = () => document.querySelector('input[name="mode"]:checked').value;
const batchMsg = t => { moved(); $('batchMsg').textContent = t; };

function setBatchButtons(running) {
  $('batchStart').disabled = running;
  $('batchCount').disabled = running;
  $('batchStop').disabled = !running;
  $('runBtn').disabled = running;
  $('nextJobBtn').disabled = running;
  if (!running) $('batchManual').hidden = true;
}

async function startBatch() {
  if (batch || busy || starting) return;
  starting = true;
  $('batchStart').disabled = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return;
    try { await bg({ type: 'syncBank' }); }
    catch (e) { batchMsg(`Server not reachable at ${settings.tailorUrl}. Is it running?`); return; }
    const start = await jobApi('/batch/start', { count: Number($('batchCount').value), mode: currentMode() });
    if (!start.ok) { batchMsg(start.message || 'Could not start.'); return; }
    batch = { runId: start.runId, planned: start.planned, tabId: tab.id, stop: false, notice: start.notice };
  } finally {
    starting = false;
    if (!batch) $('batchStart').disabled = false; // a failed start leaves the button working
  }
  setBatchButtons(true);
  try {
    await batchLoop();
  } catch (e) {
    batchMsg(`The batch stopped: ${e.message}`);
    await jobApi('/batch/stop', { runId: batch.runId });
  } finally {
    batch = null;
    currentJob = null;
    setBatchButtons(false);
    refreshSpend();
  }
}

async function batchLoop() {
  for (;;) {
    if (batch.stop) {
      const why = batch.streak && batch.streak.n >= 3 ? 'same_failure' : undefined;
      showBatchEnd(await jobApi('/batch/stop', { runId: batch.runId, why }));
      return;
    }
    const job = await jobApi('/batch/next', { runId: batch.runId, mode: currentMode() });
    if (job.done !== false) { showBatchEnd(job); return; }
    currentJob = job;
    batchMsg(`${batch.notice ? batch.notice + ' ' : ''}Job ${job.position} of ${job.planned}: ${job.company || ''} - ${job.title} (${job.platform})`);
    const adapter = job.filler === 'smart' ? ADAPTERS[0] : adapterFor(job.applyUrl);
    let outcome;
    // Auto mode only: 90 seconds with nothing moving, or 8 minutes in all, parks the job before Submit (step 6).
    // Manual mode waits for you, so no clock runs. The job's own work ends with its page: the next job opens there.
    // The page-by-page filler on the server (job.filler 'smart') keeps its own limits: it can't be stopped mid-Submit from here.
    jobWatch = currentMode() === 'auto' && job.filler !== 'smart' ? JAFLimits.newWatch() : null;
    const ticker = jobWatch && setInterval(() => {
      // "Wait for me" on: the minutes set are added to both limits.
      const why = JAFLimits.tripReason(jobWatch, Date.now(), JAFLimits.limitsFor(settings.waitForMe ? settings.waitMinutes : 0));
      if (!why) return;
      jobWatch.reason = why;
      jobWatch.stop.stopped = true;
      if (!adapter) chrome.tabs.update(batch.tabId, { url: 'about:blank' }).catch(() => {});
    }, 1000);
    try {
      if (adapter) {
        batchMsg(`Job ${job.position} of ${job.planned}: ${job.company || ''} - ${job.title} goes to the ${adapter.name.toLowerCase()}, ${workdayWhere() === 'chrome' ? 'in this tab' : 'in its own window'}.`);
        outcome = await adapter.apply(job);
      } else {
        const tab = await openInBatchTab(job.applyUrl);
        outcome = tab ? await applyToCurrent(tab) : { outcome: 'needs_human', reason: 'The job could not be opened in a tab.' };
        // A frozen page can't load the next job either: carry on in a new tab, and leave that one for you to look at.
        if (outcome.stalled) batch.tabId = (await chrome.tabs.create({ url: 'about:blank', active: true })).id;
      }
    } finally {
      clearInterval(ticker);
    }
    if (jobWatch && jobWatch.reason && !outcome.submitted) outcome = { outcome: 'needs_human', reason: jobWatch.reason };
    jobWatch = null;
    if (outcome.outcome === 'stopped') continue; // never sent: stopping the batch puts it back in the queue
    await jobApi(`/applications/${job.applicationId}/finish`, { outcome: outcome.outcome, reason: outcome.reason, answers: batch.answers || [], resumeSource: batch.resumeSource });
    batch.answers = null;
    batch.resumeSource = null;
    // Three jobs in a row stuck for the same reason (Nov 17: "Too many pages." 14 times while the window was hidden):
    // the next ones would end the same way, so the batch stops and the rest stay in the queue.
    const stuck = ['needs_human', 'failed'].includes(outcome.outcome) && outcome.reason ? outcome.reason : null;
    batch.streak = stuck ? { reason: stuck, n: batch.streak && batch.streak.reason === stuck ? batch.streak.n + 1 : 1 } : null;
    if (batch.streak && batch.streak.n >= 3) {
      batch.stop = true;
      $('resume').prepend(h('div', { class: 'blocker warn' }, `⚠ The batch stopped: 3 jobs in a row ended with "${stuck}" Check that this Chrome window is on screen and the job opens, then start the batch again.`));
    }
    if (batch.stop) continue;
    if (outcome.reason) {
      batchMsg(`${job.company || ''}: ${outcome.reason}`);
      $('resume').prepend(h('div', { class: 'blocker warn' }, `⚠ ${job.company || ''} - ${job.title}: ${outcome.outcome}. ${outcome.reason}`));
      await sleep(4000); // long enough to read before the next job opens in this tab
    }
    if (outcome.submitted && currentMode() === 'auto') {
      const pause = JAFLimits.clampPause(settings.autoDelay);
      status(`Waiting ${pause}s before the next job…`);
      await sleep(pause * 1000);
    }
  }
}

function showBatchEnd(end) {
  const s = end.summary || {};
  const parts = [[s.applied, 'applied'], [s.unconfirmed, 'unconfirmed'], [s.needs_human, 'need you'], [s.skipped, 'skipped'], [s.closed, 'closed']]
    .filter(([n]) => n).map(([n, name]) => `${n} ${name}`);
  const empty = end.remaining === 0 ? ' No unapplied jobs are left: run the scraper before the next batch.' : '';
  batchMsg(`${end.reason} ${parts.join(', ') || 'Nothing was processed'}.${empty}`);
  status('Batch finished.');
}

async function formState() {
  const res = await sendAll({ type: 'state' });
  return res.flatMap(r => (r.res.items || []).map(it => ({ ...it, frameId: r.frameId })));
}

// Fill one job, then submit it (Auto) or wait for you (Manual). Returns { outcome, reason, submitted }.
async function applyToCurrent(tab) {
  let result;
  try { result = await fillPage(tab); }
  catch (e) { return { outcome: 'needs_human', reason: e.message, stalled: !!e.stalled }; }
  batch.resumeSource = result.resume.source;
  batch.answers = await formState();

  if (result.skipReason) return { outcome: 'skipped', reason: result.skipReason };
  const closed = result.blockers.find(b => /looks closed/.test(b.text));
  if (closed) return { outcome: 'closed', reason: closed.text };
  if (currentMode() === 'manual') {
    const choice = await waitForManual(result);
    if (choice !== 'auto') return choice;
    batch.answers = await formState();
  }
  if (batch.stop) return { outcome: 'stopped' };
  if (jobWatch && jobWatch.reason) return { outcome: 'needs_human', reason: jobWatch.reason }; // out of time (step 6)
  const reason = await autoBlockReason(result);
  if (reason) return { outcome: 'needs_human', reason };
  return autoSubmit();
}

// Why this job can't be sent without you, or null if it can.
async function autoBlockReason(result) {
  const block = result.blockers.find(b => b.level === 'block');
  if (block) return block.text;
  if (result.hasUpload && settings.resumeMode !== 'off' && !result.resume.ok) return 'The resume could not be attached.';
  const fields = batch.answers || [];
  const sensitive = fields.find(f => f.sensitive);
  if (sensitive) return `Sensitive question: ${sensitive.question}`;
  // A question skipped as text aimed at an AI is left blank on purpose and doesn't hold the job (owner, 2026-11-24).
  const skipped = new Set(items.filter(i => i.status === 'skipped').map(i => `${i.frameId}:${i.fid}`)); // that field, not its label
  const blank = fields.filter(f => f.required && !f.answer && !f.skipped && !skipped.has(`${f.frameId}:${f.fid}`));
  if (blank.length) return `Required question(s) with no answer: ${blank.map(f => f.question).join('; ').slice(0, 300)}`;
  return null;
}

async function pageChecks() {
  await injectScripts(); // a new page after Submit has no content script yet
  return (await sendAll({ type: 'pageCheck' })).map(r => ({ frameId: r.frameId, ...r.res }));
}
const anyConfirmed = checks => checks.some(c => c.confirmed);

// The site flagged fields after Submit (docs/no-stop-filler.md, step 5): each flagged question is answered by the
// answer ladder and put in by the known ways or the field agent. Returns how many were fixed. A flagged question aimed
// at an AI stays blank.
async function repairFlagged() {
  const flagged = (await sendAll({ type: 'errorFields' })).flatMap(({ frameId, res }) => (res.items || []).map(it => ({ ...it, frameId })))
    .filter(it => !it.aiCheck);
  if (!flagged.length || !settings.useAi) return { fixed: 0 };
  status(`The site flagged ${flagged.length} field(s). Fixing them…`);
  const key = it => `${it.frameId}:${it.key}`;
  const r = await jobApi('/ai/answer', { url: (currentJob && currentJob.jobUrl) || currentPageUrl, jd: $('jdOverride').value.trim(),
    questions: flagged.map(it => ({ id: key(it), question: it.question, kind: it.kind, options: it.options })) });
  if (!r.answers || r.ok === false) return { fixed: 0 };
  let fixed = 0;
  for (const it of flagged) {
    const a = r.answers[key(it)];
    if (!a || a.status !== 'answered') continue;
    const done = await sendFrame(it.frameId, { type: 'agentAnswer', key: it.key, answer: a.answer });
    if (done && done.ok) fixed++;
  }
  return { fixed };
}

async function autoSubmit(again = false) {
  const before = await pageChecks();
  const target = before.find(c => c.hasSubmit);
  if (!target) return { outcome: 'needs_human', reason: 'No Submit button on this page. It may have more steps.' };
  const wasConfirmed = anyConfirmed(before);
  const startUrl = (await chrome.tabs.get(batch.tabId)).url;
  // From here on the clock never stops it: the application may be sent (step 6).
  if (jobWatch && jobWatch.reason) return { outcome: 'needs_human', reason: jobWatch.reason };
  if (jobWatch) jobWatch.submitting = true;
  await jobApi(`/applications/${currentJob.applicationId}/submitting`, {});
  status('Submitting…');
  const sent = await sendFrame(target.frameId, { type: 'submit' });
  if (!sent || !sent.ok) return { outcome: 'needs_human', reason: 'Could not click the Submit button.' };

  for (let waited = 0; waited < 30000; waited += 2000) {
    await sleep(2000);
    const checks = await pageChecks();
    if (!wasConfirmed && anyConfirmed(checks)) return { outcome: 'applied', reason: null, submitted: true };
    const block = checks.flatMap(c => c.blockers || []).find(b => b.level === 'block');
    if (block) return { outcome: 'needs_human', reason: `After Submit: ${block.text}`, submitted: true };
    if (waited >= 2000 && checks.some(c => c.formBlank && c.hasSubmit && !c.alerts)) // visible errors mean the site rejected it, handled below
      // Real applications have come through after a page like this, so it's never reported as not sent.
      return { outcome: 'unconfirmed', reason: "The page reloaded a blank form after Submit. It may still have gone through, so check your email before submitting again.", submitted: true };
    const url = (await chrome.tabs.get(batch.tabId)).url;
    if (waited >= 6000 && url === startUrl && checks.some(c => c.errors > 0 && c.hasSubmit)) {
      // Once: fix what the site flagged, then Submit again.
      if (!again) {
        const repair = await repairFlagged().catch(() => ({ fixed: 0 }));
        if (repair.fixed) { batch.answers = await formState(); return autoSubmit(true); }
      }
      return { outcome: 'needs_human', reason: 'The site rejected the form: it shows errors.', submitted: true };
    }
  }
  // Enough detail to tell later what the page actually did.
  const end = (await pageChecks()).filter(c => c.text).map(c => `${c.url} : ${c.text}`).join(' | ').replace(/\s+/g, ' ').slice(0, 400);
  return { outcome: 'unconfirmed', reason: `Submit was clicked, but no confirmation appeared. It may still have gone through, so check your email before submitting again. Page: ${end}`, submitted: true };
}

// Waits while you check the form. You submit it yourself; a confirmation page counts as Applied.
async function waitForManual() {
  manualChoice = null;
  $('batchManual').hidden = false;
  status('Check the form, then click Submit on the page.');
  const wasConfirmed = anyConfirmed(await pageChecks());
  try {
    for (;;) {
      await sleep(1500);
      if (batch.stop) return { outcome: 'stopped' };
      if (manualChoice) return manualChoice;
      if (currentMode() === 'auto') return 'auto';
      const checks = await pageChecks();
      if (!wasConfirmed && anyConfirmed(checks)) return { outcome: 'applied', reason: null };
      const fields = await formState();
      if (fields.length) batch.answers = fields; // keep the latest: the form is gone once it's submitted
    }
  } finally {
    $('batchManual').hidden = true;
  }
}

// ---------- wiring ----------
document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => {
  document.querySelectorAll('.tab, .view').forEach(x => x.classList.remove('active'));
  t.classList.add('active');
  $(t.dataset.tab).classList.add('active');
  if (t.dataset.tab === 'bank') renderBank();
}));
// A click lets later beeps play (Chrome may refuse sound that no click started).
const unlockSound = () => { if (soundOn()) JAFAlarm.unlock(); };
$('runBtn').addEventListener('click', () => { unlockSound(); run(); });
$('batchStart').addEventListener('click', () => { unlockSound(); startBatch(); });
$('waitSound').addEventListener('change', () => {
  if ($('waitSound').checked) JAFAlarm.unlock(); else JAFAlarm.stopAlarm();
  saveRunPrefs(false);
});
$('waitForMe').addEventListener('change', () => saveRunPrefs(false));
$('waitMinutes').addEventListener('change', () => saveRunPrefs(false));
$('autoDelay').addEventListener('change', () => saveRunPrefs(true));
$('batchStop').addEventListener('click', () => { if (batch) { batch.stop = true; batchMsg('Stopping after this step…'); } });
$('batchApplied').addEventListener('click', () => { manualChoice = { outcome: 'applied', reason: 'Marked applied by you.' }; });
$('batchNeeds').addEventListener('click', () => { manualChoice = { outcome: 'needs_human', reason: 'You set this aside.' }; });
$('batchSkip').addEventListener('click', () => { manualChoice = { outcome: 'skipped', reason: 'Skipped by you.' }; });
document.querySelectorAll('input[name="mode"]').forEach(r => r.addEventListener('change', () => {
  if (!batch) batchMsg(currentMode() === 'auto' ? 'Auto submit: each job is filled and sent without you, unless something needs you.' : 'Manual: each job is filled, then you check it and click Submit.');
}));
$('saveBtn').addEventListener('click', savePage);
$('nextJobBtn').addEventListener('click', nextJob);
$('downloadResumeBtn').addEventListener('click', downloadResume);
$('markAppliedBtn').addEventListener('click', markApplied);
$('bankSearch').addEventListener('input', renderBank);
$('exportBtn').addEventListener('click', exportBank);
$('importFile').addEventListener('change', e => e.target.files[0] && importBankFile(e.target.files[0]));
$('saveSettings').addEventListener('click', saveSettings);
$('resetBank').addEventListener('click', async () => {
  if (!confirm('Replace your answer bank with the defaults? Export it first if you want a backup.')) return;
  await bg({ type: 'resetBank' });
  renderBank();
});

// ---------- Smart Filler: the one-time sign-in, a newer version, and the searches it runs ----------
// A linked copy (from the website) signs in once per Chrome; until then, only the sign-in screen shows.
async function showSignInIfNeeded() {
  const { signedIn } = await chrome.storage.local.get('signedIn');
  const needed = !!connection && !signedIn;
  $('signin').hidden = !needed;
  document.querySelector('nav').hidden = needed;
  document.querySelectorAll('.view').forEach(v => { v.style.display = needed ? 'none' : ''; });
  return needed;
}
$('signinForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('signinBtn').disabled = true;
  $('signinMsg').textContent = 'Signing in…';
  const r = await SFConnection.signIn(settings, $('signinEmail').value.trim(), $('signinPassword').value);
  $('signinPassword').value = '';
  $('signinBtn').disabled = false;
  $('signinMsg').textContent = r.ok ? '' : r.message;
  if (r.ok) {
    await showSignInIfNeeded();
    await loadSettings();
    try { await bg({ type: 'syncBank' }); } catch (err) { /* tried again later */ }
    refreshSpend();
  }
});

async function showNewerVersion() {
  const { newerVersion } = await chrome.storage.local.get('newerVersion');
  const box = $('newerVersion');
  box.hidden = !(newerVersion && SFConnection.isNewer(newerVersion));
  if (!box.hidden) {
    box.textContent = '';
    const site = connection && (connection.site || connection.server.replace(/\/ext$/, ''));
    box.append(`Smart Filler ${newerVersion} is ready. `, site ? h('a', { href: `${site}/gateway/extension`, target: '_blank' }, 'Download it') : 'Download it from the website',
      ', put its files in this folder, and press Reload on chrome://extensions.');
  }
}

// What the searches running in this Chrome are doing (crawl/runner.js writes crawlStatus).
async function showCrawl() {
  const { crawlStatus } = await chrome.storage.local.get('crawlStatus');
  const line = $('crawlLine');
  line.hidden = !crawlStatus || !crawlStatus.text || (!crawlStatus.running && Date.now() - (crawlStatus.at || 0) > 30 * 60_000);
  line.textContent = crawlStatus ? crawlStatus.text : '';
}
chrome.storage.onChanged.addListener(changes => {
  if (changes.crawlStatus) showCrawl();
  if (changes.newerVersion) showNewerVersion();
  if (changes.signedIn) showSignInIfNeeded();
});

loadSettings().then(async () => {
  showNewerVersion();
  showCrawl();
  if (await showSignInIfNeeded()) return;
  try { await bg({ type: 'syncBank' }); } catch (e) { /* the copy in the extension still works */ }
  refreshSpend();
  if (settings.autoRun) run();
});
