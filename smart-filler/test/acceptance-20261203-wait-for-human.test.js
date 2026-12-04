// Acceptance tests for 20261203-wait-for-human ("Wait for me" on the Workday Smart Filler).
//
// Three kinds of test, as the spec's Real-world check sets out:
// 1. The engine's wait hook (fillApplication's `waitForHuman`), driven on a plain two-page application served from
//    http://test.local by page.route. It is NOT shaped like Workday: CLAUDE.md forbids mock Workday tests, and the
//    owner allowed non-Workday cases for this item (spec, Flagged concern 6). The stop is a required question with no
//    saved answer, the same stop blockers.test.js uses. `waitForHuman` stands in for the person at the panel: it does
//    what the person would do in the window (types the answer, closes the tab) and answers like the panel would. No AI
//    is called (none is given), and Submit is pressed only on the local page.
// 2. The real extension side panel (filler/ loaded into Playwright's Chromium): the Run screen's "Wait for me" switch,
//    minutes box and pause box, and the ask box's "wait" kind with its countdown and buttons.
// 3. The limits helper (filler/lib/limits.js) as plain unit tests, next to limits.test.js.
// What only a real Workday run can show (the window coming to the front, a batch moving on) is the owner's live
// checklist in verification.md and `npm run test:workday-live` (never with --submit).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { chromium } from 'playwright-core';
import { fillApplication } from '../src/engine.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ROOT = fileURLToPath(new URL('../..', import.meta.url));

// ---- 1. The engine's wait hook --------------------------------------------------------------------------------------
let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

const BADGE = '<label for=badge>Badge Number *</label><input id=badge required>';
const BADGE2 = '<label for=locker>Locker Code *</label><input id=locker required>';
const REVIEW = '<p>Step 2 of 2</p><h2>Review</h2><form onsubmit="return false"><button type=button onclick="sessionStorage.submitted=1">Submit</button></form>';
// /form holds `fields` and a Next to /review (or, with next: false, a Submit). Next only moves on when every required
// box has a value, like a real site. With a Next, both pages carry a plain "Step n of 2" line (generic, not Workday
// markup) so the engine reads /review as the last step of the form, as it does on a real multi-step application.
function serve(page, fields, { next = true, review = REVIEW } = {}) {
  return page.route('http://test.local/**', (r) => r.fulfill({ contentType: 'text/html', body: r.request().url().endsWith('/review')
    ? `<!doctype html><meta charset=utf-8>${review}`
    : `<!doctype html><meta charset=utf-8>${next ? '<p>Step 1 of 2</p>' : ''}<h2>Apply</h2><form onsubmit="return false">${fields}${next
      ? `<button type=button onclick="if([...document.querySelectorAll('[required]')].every(e=>e.value)){sessionStorage.next=1;location.href='/review'}">Next</button>`
      : '<button type=button onclick="sessionStorage.submitted=1;document.body.innerHTML=\'<h1>Thank you for applying</h1>\'">Submit</button>'}</form>` }));
}

// One run. `person(reason, page, n)` is the waitForHuman hook's body (n counts from 1); without it no hook is passed,
// which is the switch being off. Returns the result (or the error it threw), the hook's calls, audit events, clicks.
async function run(fields, { person = null, serveOpts = {}, ...opts } = {}) {
  const page = await browser.newPage();
  const calls = [];
  const events = [];
  let settled = false;
  try {
    await serve(page, fields, serveOpts);
    const hook = person ? async (reason) => { calls.push({ reason, at: Date.now(), settledBefore: settled }); return person(reason, page, calls.length); } : undefined;
    let r, error;
    try {
      r = await fillApplication(page, { url: 'http://test.local/form', bank: {}, auditEvent: (e) => events.push(e),
        ...(hook ? { waitForHuman: hook } : {}), ...opts });
    } catch (e) { error = e; }
    settled = true;
    const clicked = page.isClosed() ? { closed: true } : await page.evaluate(() => ({ next: !!sessionStorage.next, submitted: !!sessionStorage.submitted }));
    return { r, error, calls, events, clicked };
  } finally { if (!page.isClosed()) await page.close(); }
}
const why = (x) => JSON.stringify({ status: x.r?.status, reason: x.r?.reason, waits: x.r?.waits, error: x.error?.message,
  calls: x.calls.map((c) => c.reason), clicked: x.clicked }, null, 1);

// The reason a job ends with today, with the switch off, on the BADGE page.
let baseline;
async function offRun() { baseline ??= run(BADGE); return baseline; }

test('test_ac2_switch_off_a_stop_ends_as_needs_you_at_once', { timeout: 120000 }, async () => {
  const x = await offRun();
  assert.equal(x.error, undefined, why(x));
  assert.equal(x.r.status, 'needs_human', why(x));
  assert.match(x.r.reason, /Badge Number/, why(x));
  assert.equal(x.clicked.next, false, why(x));
  // The run's report always lists its waits (AC-9): with the switch off there are none.
  assert.deepEqual(x.r.waits, [], 'with the switch off the report lists no waits: ' + why(x));
});

test('test_ac3_switch_on_a_stop_waits_with_the_same_reason_instead_of_ending', { timeout: 120000 }, async () => {
  const off = await offRun();
  const x = await run(BADGE, {
    person: async (reason, page) => {
      await sleep(1500); // the person is still looking at the window; the job must not end meanwhile
      await page.fill('#badge', '4242');
      return { outcome: 'continued' };
    },
  });
  assert.equal(x.calls.length >= 1, true, 'the filler must wait (call waitForHuman) instead of ending: ' + why(x));
  assert.equal(x.calls[0].settledBefore, false, 'the job must not have ended before the wait: ' + why(x));
  assert.equal(x.calls[0].reason, off.r.reason, 'the wait shows the reason the job would have ended with: ' + why(x));
});

test('test_ac4_continue_after_the_person_fixes_it_carries_on_to_review', { timeout: 120000 }, async () => {
  const x = await run(BADGE, {
    person: async (reason, page) => { await page.fill('#badge', '4242'); return { outcome: 'continued' }; },
  });
  assert.equal(x.calls.length, 1, why(x));
  assert.equal(x.r?.status, 'ready', 'after a continue the job goes on to Review: ' + why(x));
  assert.equal(x.clicked.next, true, why(x));
  assert.equal(x.clicked.submitted, false, 'Manual: the filler stops at Review and does not submit: ' + why(x));
});

test('test_ac4_continue_in_auto_goes_through_the_usual_submit', { timeout: 120000 }, async () => {
  const x = await run(BADGE, {
    serveOpts: { next: false }, submit: true,
    person: async (reason, page) => { await page.fill('#badge', '4242'); return { outcome: 'continued' }; },
  });
  assert.equal(x.calls.length, 1, why(x));
  assert.equal(x.clicked.submitted, true, 'Auto: after the fix and continue, the clean page is submitted as today: ' + why(x));
});

test('test_ac5_a_second_stop_after_continue_waits_again', { timeout: 120000 }, async () => {
  // First stop: Badge Number. The person fixes it but a second required question (Locker Code) is still empty, so
  // the run stops again and must wait again (the panel gives that wait a fresh countdown: see the panel test).
  const x = await run(BADGE + BADGE2, {
    person: async (reason, page, n) => {
      if (n === 1) { await page.fill('#badge', '4242'); return { outcome: 'continued' }; }
      await page.fill('#locker', '77'); return { outcome: 'continued' };
    },
  });
  assert.equal(x.calls.length, 2, 'each new stop after a continue waits again: ' + why(x));
  assert.match(x.calls[1].reason, /Locker Code/, why(x));
  assert.equal(x.r?.status, 'ready', why(x));
  assert.equal(x.r.waits.length, 2, why(x));
});

test('test_ac6_skip_now_ends_as_needs_you_with_the_original_reason', { timeout: 120000 }, async () => {
  const off = await offRun();
  const x = await run(BADGE, { person: async () => ({ outcome: 'skipped' }) });
  assert.equal(x.calls.length, 1, why(x));
  assert.equal(x.r?.status, 'needs_human', why(x));
  assert.equal(x.r.reason, off.r.reason, 'Skip now ends with the same reason as today: ' + why(x));
  assert.equal(x.clicked.next, false, why(x));
});

test('test_ac6_countdown_reaching_zero_ends_as_needs_you_and_says_nobody_answered', { timeout: 120000 }, async () => {
  const off = await offRun();
  const x = await run(BADGE, { person: async () => ({ outcome: 'timed_out', note: '(nobody answered in 5 minutes)' }) });
  assert.equal(x.calls.length, 1, why(x));
  assert.equal(x.r?.status, 'needs_human', why(x));
  assert.ok(x.r.reason.includes(off.r.reason), 'the original reason is kept: ' + why(x));
  assert.match(x.r.reason, /nobody answered in 5 minutes/, why(x));
});

test('test_ac7_closing_the_window_while_waiting_ends_the_job', { timeout: 120000 }, async () => {
  const x = await run(BADGE, { person: async (reason, page) => { await page.close(); return { outcome: 'closed' }; } });
  assert.equal(x.calls.length, 1, 'a closed window ends the wait, it does not wait again: ' + why(x));
  assert.notEqual(x.r?.status, 'ready', why(x));
  const ended = x.events.filter((e) => e.type === 'wait.ended');
  assert.deepEqual(ended.map((e) => e.outcome), ['closed'], 'the wait is recorded as closed: ' + JSON.stringify(x.events.map((e) => e.type)));
});

test('test_ac7_pressing_stop_while_waiting_ends_the_job_without_going_on', { timeout: 120000 }, async () => {
  // Stop in the panel: the wait ends as "closed" while the page is still open; the filler must not carry on.
  const x = await run(BADGE, { person: async (reason, page) => { await page.fill('#badge', '4242'); return { outcome: 'closed' }; } });
  assert.equal(x.calls.length, 1, why(x));
  assert.notEqual(x.r?.status, 'ready', why(x));
  assert.equal(x.clicked.next, false, 'after Stop the filler clicks nothing more: ' + why(x));
  assert.ok(x.r?.waits?.some((w) => w.outcome === 'closed') || x.events.some((e) => e.type === 'wait.ended' && e.outcome === 'closed'), why(x));
});

test('test_ac8_continue_without_a_fix_does_not_submit_in_auto', { timeout: 120000 }, async () => {
  // The person presses "I fixed it, continue" without answering the required question. In Auto (submit: true) the
  // checks before Submit still hold: it stops again, and is never submitted.
  const x = await run(BADGE, {
    serveOpts: { next: false }, submit: true,
    person: async (reason, page, n) => ({ outcome: n === 1 ? 'continued' : 'skipped' }),
  });
  assert.equal(x.calls.length, 2, 'the same stop comes back after a continue with nothing fixed: ' + why(x));
  assert.equal(x.clicked.submitted, false, 'never submitted with a required question unanswered: ' + why(x));
  assert.equal(x.r?.status, 'needs_human', why(x));
});

test('test_ac9_the_report_lists_each_wait_with_reason_start_and_how_it_ended', { timeout: 120000 }, async () => {
  const t0 = Date.now();
  const x = await run(BADGE + BADGE2, {
    person: async (reason, page, n) => {
      if (n === 1) { await page.fill('#badge', '4242'); return { outcome: 'continued' }; }
      return { outcome: 'skipped' };
    },
  });
  const waits = x.r?.waits;
  assert.ok(Array.isArray(waits), 'the result carries a waits list: ' + why(x));
  assert.deepEqual(waits.map((w) => w.outcome), ['continued', 'skipped'], why(x));
  assert.deepEqual(waits.map((w) => w.reason), x.calls.map((c) => c.reason), why(x));
  for (const w of waits) {
    const start = Date.parse(w.startedAt);
    assert.ok(Number.isFinite(start) && start >= t0 - 1000 && start <= Date.now(), 'startedAt is a real time: ' + JSON.stringify(w));
    assert.ok(Date.parse(w.endedAt) >= start, 'endedAt is after startedAt: ' + JSON.stringify(w));
  }
  const started = x.events.filter((e) => e.type === 'wait.started');
  const ended = x.events.filter((e) => e.type === 'wait.ended');
  assert.equal(started.length, 2, 'the audit has wait.started for each wait');
  assert.deepEqual(ended.map((e) => e.outcome), ['continued', 'skipped'], 'the audit has wait.ended with each outcome');
});

// ---- 3. The limits helper (filler/lib/limits.js) --------------------------------------------------------------------
const box = {};
vm.runInNewContext(readFileSync(join(ROOT, 'filler/lib/limits.js'), 'utf8'), { globalThis: box });
const L = box.JAFLimits;

test('test_ac11_limits_get_the_wait_minutes_added_when_the_switch_is_on', () => {
  assert.equal(typeof L.limitsFor, 'function', 'JAFLimits.limitsFor is missing');
  assert.deepEqual({ ...L.limitsFor(5) }, { quietMs: 90000 + 5 * 60000, totalMs: 480000 + 5 * 60000 });
  assert.deepEqual({ ...L.limitsFor(2) }, { quietMs: 90000 + 2 * 60000, totalMs: 480000 + 2 * 60000 });
  // With the minutes added, 3 minutes of no progress is not a stop yet; without them it is.
  const w = L.newWatch(0);
  assert.equal(L.tripReason(w, 3 * 60000, L.limitsFor(5)), null);
  assert.match(L.tripReason(w, 3 * 60000), /Nothing moved for 90 seconds/);
});

test('test_ac11_limits_are_unchanged_when_the_switch_is_off', () => {
  assert.equal(typeof L.limitsFor, 'function', 'JAFLimits.limitsFor is missing');
  for (const off of [0, undefined, null, 'x', NaN]) assert.deepEqual({ ...L.limitsFor(off) }, { quietMs: 90000, totalMs: 480000 }, String(off));
});

test('test_ac10_pause_between_auto_jobs_is_kept_between_5_and_60_seconds', () => {
  assert.equal(typeof L.clampPause, 'function', 'JAFLimits.clampPause is missing');
  assert.equal(L.clampPause(3), 5);
  assert.equal(L.clampPause(90), 60);
  assert.equal(L.clampPause(1), 5, 'an old saved value of 1 shows as 5');
  assert.equal(L.clampPause(15), 15);
  assert.equal(L.clampPause(5), 5);
  assert.equal(L.clampPause(60), 60);
});

test('test_ac1_wait_minutes_are_whole_minutes_from_1_to_30', () => {
  assert.equal(typeof L.clampWaitMinutes, 'function', 'JAFLimits.clampWaitMinutes is missing');
  assert.equal(L.clampWaitMinutes(0), 1);
  assert.equal(L.clampWaitMinutes(45), 30);
  assert.equal(L.clampWaitMinutes(5), 5);
  assert.equal(L.clampWaitMinutes('x'), 5);
});

// ---- 2. The real side panel -----------------------------------------------------------------------------------------
// The extension is loaded as it is shipped. Its server address points at a closed local port: nothing here needs it.
const EXTENSION = join(ROOT, 'filler');
const SERVER = 'http://127.0.0.1:9';
async function openPanel(settings = {}) {
  const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'sf-wait-')), { headless: true, channel: 'chromium',
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`] });
  const worker = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker');
  await worker.evaluate((s) => chrome.storage.local.set({ settings: s }), { tailorUrl: SERVER, accessKey: '', resumeMode: 'off', useAi: false,
    autoRun: false, ...settings });
  const url = `chrome-extension://${new URL(worker.url()).host}/panel/panel.html`;
  const panel = await ctx.newPage();
  const load = async () => {
    await panel.goto(url);
    await panel.waitForFunction((s) => document.getElementById('tailorUrl')?.value === s, SERVER, { timeout: 15000 });
    await sleep(500); // the rest of the panel's start-up settles
  };
  await load();
  return { ctx, worker, panel, reopen: load };
}
// Typing in a box, the way a person does: type, then leave the box.
async function type(panel, id, value) {
  await panel.fill('#' + id, String(value));
  await panel.evaluate((i) => { const e = document.getElementById(i); e.dispatchEvent(new Event('change', { bubbles: true })); e.blur(); }, id);
  await sleep(500);
}

test('test_ac1_run_screen_has_wait_for_me_off_and_5_minutes_and_remembers_them', { timeout: 120000 }, async () => {
  const { ctx, panel, reopen } = await openPanel();
  try {
    const seen = () => panel.evaluate(() => ({
      box: !!document.querySelector('#run #waitForMe'), checked: document.getElementById('waitForMe')?.checked ?? null,
      minutes: document.querySelector('#run #waitMinutes')?.value ?? null }));
    assert.deepEqual(await seen(), { box: true, checked: false, minutes: '5' }, 'the Run screen shows "Wait for me" off and 5 minutes');
    await panel.check('#waitForMe');
    await panel.evaluate(() => document.getElementById('waitForMe').dispatchEvent(new Event('change', { bubbles: true })));
    await type(panel, 'waitMinutes', 2);
    await reopen();
    assert.deepEqual(await seen(), { box: true, checked: true, minutes: '2' }, 'my choices are still there after reopening the panel');
    const label = await panel.evaluate(() => document.getElementById('waitForMe').closest('label')?.textContent || '');
    assert.match(label, /Wait for me/);
  } finally { await ctx.close(); }
});

test('test_ac10_pause_box_is_on_the_run_screen_and_kept_between_5_and_60', { timeout: 120000 }, async () => {
  const { ctx, worker, panel, reopen } = await openPanel();
  try {
    const where = await panel.evaluate(() => ({ run: !!document.querySelector('#run #autoDelay'), settings: !!document.querySelector('#settings #autoDelay'),
      label: document.getElementById('autoDelay')?.closest('label')?.textContent || '' }));
    assert.deepEqual({ run: where.run, settings: where.settings }, { run: true, settings: false }, 'the pause box moved from Settings to the Run screen');
    assert.match(where.label, /Pause between Auto jobs \(seconds\)/);
    const saved = async () => (await worker.evaluate(() => chrome.storage.local.get('settings'))).settings?.autoDelay;
    await type(panel, 'autoDelay', 3);
    assert.equal(await saved(), 5, 'typing 3 saves 5');
    await reopen();
    assert.equal(await panel.inputValue('#autoDelay'), '5');
    await type(panel, 'autoDelay', 90);
    assert.equal(await saved(), 60, 'typing 90 saves 60');
    await reopen();
    assert.equal(await panel.inputValue('#autoDelay'), '60');
  } finally { await ctx.close(); }
});

test('test_ac10_an_old_saved_pause_below_5_shows_as_5', { timeout: 120000 }, async () => {
  const { ctx, panel } = await openPanel({ autoDelay: 1 });
  try {
    assert.equal(await panel.evaluate(() => !!document.querySelector('#run #autoDelay')), true, 'the pause box is on the Run screen');
    assert.equal(await panel.inputValue('#run #autoDelay'), '5');
  } finally { await ctx.close(); }
});

// The panel's side of a wait: run.js calls the panel's ask with { kind: 'wait', text, deadline, signal } (plan,
// Interface). Here the panel's own askInPanel is called the same way.
const askWait = (panel, text, ms, abortable = false) => panel.evaluate(({ text, ms, abortable }) => {
  window.__waitCtl = abortable ? new AbortController() : null;
  window.__waitAnswer = undefined;
  askInPanel({ kind: 'wait', text, deadline: Date.now() + ms, signal: window.__waitCtl?.signal })
    .then((v) => { window.__waitAnswer = { value: v }; });
}, { text, ms, abortable });
const askSeen = (panel) => panel.evaluate(() => ({ open: !document.getElementById('askBox').hidden, text: document.getElementById('askText').textContent,
  countdown: document.getElementById('askCountdown')?.textContent?.trim() ?? null, countdownShown: !!document.getElementById('askCountdown')?.offsetParent,
  ok: document.getElementById('askOk').textContent.trim(), skip: document.getElementById('askSkip').textContent.trim(), answered: !!window.__waitAnswer }));

test('test_ac3_panel_shows_the_reason_a_countdown_and_the_two_buttons', { timeout: 120000 }, async () => {
  const { ctx, panel } = await openPanel();
  try {
    const reason = 'Badge Number is required and has no saved answer.';
    await askWait(panel, reason, 5 * 60000);
    await sleep(300);
    const a = await askSeen(panel);
    assert.equal(a.open, true, JSON.stringify(a));
    assert.ok(a.text.includes(reason), 'the panel shows the stop\'s reason: ' + JSON.stringify(a));
    assert.equal(a.ok, 'I fixed it, continue', JSON.stringify(a));
    assert.equal(a.skip, 'Skip now', JSON.stringify(a));
    assert.ok(a.countdownShown, 'the countdown is shown: ' + JSON.stringify(a));
    assert.match(a.countdown, /\b0?(5:00|4:5\d)\b/, 'the countdown starts from the minutes set (mm:ss): ' + JSON.stringify(a));
    await sleep(2200);
    const b = await askSeen(panel);
    assert.match(b.countdown, /\b0?4:5\d\b/, 'the countdown ticks: ' + JSON.stringify(b));
    assert.notEqual(b.countdown, a.countdown, 'the countdown ticks');
  } finally { await ctx.close(); }
});

test('test_ac5_panel_each_new_wait_gets_a_fresh_full_countdown', { timeout: 120000 }, async () => {
  const { ctx, panel } = await openPanel();
  try {
    await askWait(panel, 'First stop.', 5 * 60000);
    await sleep(2500);
    assert.equal((await askSeen(panel)).ok, 'I fixed it, continue', 'a wait is showing');
    await panel.click('#askOk');
    await panel.waitForFunction(() => !!window.__waitAnswer, null, { timeout: 5000 });
    assert.equal((await askSeen(panel)).open, false, 'I fixed it, continue closes the box');
    await askWait(panel, 'Second stop.', 5 * 60000); // run.js gives every wait its own full deadline
    await sleep(300);
    const a = await askSeen(panel);
    assert.ok(a.open && a.text.includes('Second stop.'), JSON.stringify(a));
    assert.match(a.countdown, /\b0?(5:00|4:59)\b/, 'back to the full minutes: ' + JSON.stringify(a));
  } finally { await ctx.close(); }
});

test('test_ac6_panel_skip_now_and_the_countdown_end_the_wait', { timeout: 120000 }, async () => {
  const { ctx, panel } = await openPanel();
  try {
    await askWait(panel, 'A stop.', 5 * 60000);
    await sleep(300);
    await panel.click('#askSkip');
    await panel.waitForFunction(() => !!window.__waitAnswer, null, { timeout: 5000 });
    assert.equal((await askSeen(panel)).open, false, 'Skip now closes the box');
    // The wait's own deadline is its time limit (not the fixed 10 minutes of the other questions).
    await askWait(panel, 'Another stop.', 3000);
    await sleep(300);
    const a = await askSeen(panel);
    assert.equal(a.open, true, JSON.stringify(a));
    assert.match(a.countdown, /\b0?0:0[0-3]\b/, JSON.stringify(a));
    await panel.waitForFunction(() => !!window.__waitAnswer, null, { timeout: 8000 });
    assert.equal((await askSeen(panel)).open, false, 'the box closes when the countdown reaches 0');
  } finally { await ctx.close(); }
});

test('test_ac7_panel_stop_while_waiting_closes_the_wait', { timeout: 120000 }, async () => {
  const { ctx, panel } = await openPanel();
  try {
    await askWait(panel, 'A stop.', 5 * 60000, true);
    await sleep(300);
    const a = await askSeen(panel);
    assert.ok(a.open && a.ok === 'I fixed it, continue', 'a wait is showing: ' + JSON.stringify(a));
    await panel.evaluate(() => window.__waitCtl.abort());
    await panel.waitForFunction(() => !!window.__waitAnswer, null, { timeout: 5000 });
    assert.equal((await askSeen(panel)).open, false);
  } finally { await ctx.close(); }
});

// ---- AC-13: the 10-minute sign-in and email-verification waits ------------------------------------------------------
test('test_ac13_sign_in_and_verification_waits_stay_10_minutes_with_the_switch_on', { timeout: 120000 }, async () => {
  // The sign-in wait's limit in filler/workday/run.js is unchanged.
  const src = readFileSync(join(ROOT, 'filler/workday/run.js'), 'utf8');
  assert.match(src, /export const SIGN_IN_WAIT_MS = 10 \* 60 \* 1000;/);
  // The panel's email-verification question ("done", with Retry now) still waits 10 minutes with "Wait for me" on
  // and 2 minutes set: it is not cut short to the wait minutes.
  const { ctx, panel } = await openPanel();
  try {
    assert.equal(await panel.evaluate(() => !!document.querySelector('#run #waitForMe')), true, 'the "Wait for me" switch is on the Run screen');
    await panel.check('#waitForMe');
    await panel.evaluate(() => document.getElementById('waitForMe').dispatchEvent(new Event('change', { bubbles: true })));
    await type(panel, 'waitMinutes', 2);
    await panel.clock.install();
    await panel.evaluate(() => {
      window.__verify = undefined;
      askInPanel({ kind: 'done', confirmLabel: 'Retry now', text: 'Open the verification link the site emailed.' }).then((v) => { window.__verify = { v }; });
    });
    await panel.clock.runFor(9 * 60000 + 50000);
    assert.equal(await panel.evaluate(() => !document.getElementById('askBox').hidden && !window.__verify), true,
      'still waiting at 9:50 (more than the 2 wait minutes)');
    assert.equal(await panel.evaluate(() => document.getElementById('askOk').textContent.trim()), 'Retry now');
    await panel.clock.runFor(15000);
    await panel.waitForFunction(() => !!window.__verify, null, { timeout: 5000 });
  } finally { await ctx.close(); }
});

// ---- AC-12: the rule files --------------------------------------------------------------------------------------------
test('test_ac12_readme_and_no_stop_filler_describe_the_switch', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  const rules = readFileSync(join(ROOT, 'docs/no-stop-filler.md'), 'utf8');
  assert.match(readme, /Wait for me/, 'README.md describes the "Wait for me" switch');
  assert.match(rules, /Wait for me/, 'docs/no-stop-filler.md describes the "Wait for me" switch');
  // Any line that still says the filler never waits for a person must give the switch as the exception.
  for (const [name, text] of [['README.md', readme], ['docs/no-stop-filler.md', rules]]) {
    for (const line of text.split('\n').filter((l) => /never waits for a person/i.test(l))) {
      assert.match(line, /Wait for me/, `${name} still says the filler never waits, with no exception: ${line}`);
    }
  }
});
