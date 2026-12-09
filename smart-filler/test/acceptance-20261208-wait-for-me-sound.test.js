// Acceptance tests for 20261208-wait-for-me-sound (a sound alarm while the Workday filler waits for the person).
//
// As the spec's Real-world check sets out, everything here runs in the real extension side panel (filler/ loaded into
// Playwright's Chromium), the same way acceptance-20261203-wait-for-human.test.js does. Nothing is heard in a test:
// the alarm helper records its state on the panel page (plan, Interface): document.body.dataset.alarm ('on' | 'off'),
// dataset.alarmBeeps (beeps rung by the current or last alarm), dataset.alarmBlocked and the #alarmNote line.
// The repeat time is shortened only on the panel page under test (JAFAlarm.every), never in the app's own code.
//
// No Workday site, saved Workday page or fake AI is used (owner's rule, 2026-11-24). The waits are opened the way the
// Workday filler opens them: through the panel's own askInPanel (kinds 'wait' and 'done'). For the 10-minute sign-in
// wait, the panel's applyWorkdayHere is run with the Workday filler module replaced by a stand-in that only does what
// filler/workday/run.js's sign-in wait does with the panel's `alarm` object (start when the wait begins, stop when it
// ends). That stand-in exists because the real sign-in wait can only be reached on a real Workday sign-in page, which a
// test here may not fake; the real one is covered by the owner's live check after merge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const EXTENSION = join(ROOT, 'filler');
const SERVER = 'http://127.0.0.1:9'; // a closed local port: nothing here needs the server
const FAST = 300; // the shortened repeat time used on the panel page in these tests (the app keeps 30 seconds)

async function openPanel(settings = {}) {
  const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'sf-sound-')), { headless: true, channel: 'chromium',
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`, '--autoplay-policy=no-user-gesture-required'] });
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

// Ticking or unticking a Run-screen box the way a person does (a click, which fires change).
async function setBox(panel, id, on) {
  const now = await panel.evaluate((i) => document.getElementById(i)?.checked ?? null, id);
  assert.notEqual(now, null, `#${id} is not on the panel`);
  if (now !== on) await panel.click('#' + id);
  await sleep(400);
}

// The alarm as the tests can see it.
const alarm = (panel) => panel.evaluate(() => ({ state: document.body.dataset.alarm ?? null, beeps: Number(document.body.dataset.alarmBeeps || 0),
  blocked: document.body.dataset.alarmBlocked ?? null, helper: typeof window.JAFAlarm?.startAlarm === 'function' }));

// Shortens the repeat time on this panel page only.
async function fastAlarm(panel) {
  const ok = await panel.evaluate((ms) => { if (!window.JAFAlarm) return false; window.JAFAlarm.every = ms; return true; }, FAST);
  assert.equal(ok, true, 'the alarm helper (window.JAFAlarm from filler/lib/alarm.js) is not loaded in the panel');
}

// A "Wait for me" stop, opened the way filler/workday/wait.js opens it.
const askWait = (panel, text, ms) => panel.evaluate(({ text, ms }) => {
  window.__ctl = new AbortController();
  window.__answer = undefined;
  askInPanel({ kind: 'wait', text, deadline: Date.now() + ms, signal: window.__ctl.signal }).then((v) => { window.__answer = { value: v }; });
}, { text, ms });
// The email-verification wait, opened the way filler/workday/run.js opens it.
const askVerify = (panel) => panel.evaluate(() => {
  window.__ctl = new AbortController();
  window.__answer = undefined;
  askInPanel({ kind: 'done', signal: window.__ctl.signal, confirmLabel: 'Retry now',
    text: 'Open the verification link example.com emailed to you. Smart Filler will retry sign-in automatically.' })
    .then((v) => { window.__answer = { value: v }; });
});
const answered = (panel) => panel.waitForFunction(() => !!window.__answer, null, { timeout: 8000 });
const boxOpen = (panel) => panel.evaluate(() => !document.getElementById('askBox').hidden);

// ---- AC-1 ---------------------------------------------------------------------------------------------------------------
test('test_ac1_sound_box_next_to_wait_for_me_is_ticked_and_remembered', { timeout: 120000 }, async () => {
  const { ctx, panel, reopen } = await openPanel();
  try {
    const seen = () => panel.evaluate(() => {
      const s = document.querySelector('#run #waitSound');
      const w = document.getElementById('waitForMe');
      return { box: !!s, checked: s?.checked ?? null, label: s?.closest('label')?.textContent?.trim() ?? null,
        sameRow: !!s && !!w && s.closest('.row') === w.closest('.row') };
    });
    assert.deepEqual(await seen(), { box: true, checked: true, label: 'Sound', sameRow: true },
      'the Run screen shows a ticked "Sound" box in the same row as "Wait for me"');
    await setBox(panel, 'waitSound', false);
    await reopen();
    assert.equal((await seen()).checked, false, 'unticked Sound is still unticked after reopening the panel');
    // Saving the Settings screen must not forget it either.
    await panel.evaluate(() => document.getElementById('saveSettings').click());
    await sleep(800);
    await reopen();
    assert.equal((await seen()).checked, false, 'Sound stays unticked after Save settings and reopening');
    await setBox(panel, 'waitSound', true);
    await reopen();
    assert.equal((await seen()).checked, true, 'ticked again, it is remembered as ticked');
  } finally { await ctx.close(); }
});

// ---- AC-2 ---------------------------------------------------------------------------------------------------------------
test('test_ac2_wait_for_me_stop_starts_the_alarm_and_it_repeats', { timeout: 120000 }, async () => {
  const { ctx, panel } = await openPanel({ waitForMe: true });
  try {
    const before = await alarm(panel);
    assert.equal(before.helper, true, 'the alarm helper is not loaded in the panel');
    assert.equal(before.state, 'off', 'no alarm before any wait');
    assert.equal(await panel.evaluate(() => window.JAFAlarm.every), 30000, 'the app repeats the alarm every 30 seconds');
    await fastAlarm(panel);
    await askWait(panel, 'Badge Number is required and has no saved answer.', 5 * 60000);
    await sleep(150);
    const a = await alarm(panel);
    assert.equal(await boxOpen(panel), true, 'the wait box is open');
    assert.equal(a.state, 'on', 'the alarm starts with the wait box: ' + JSON.stringify(a));
    assert.ok(a.beeps >= 1, 'the first beep plays at once: ' + JSON.stringify(a));
    await sleep(FAST * 4);
    const b = await alarm(panel);
    assert.equal(b.state, 'on', JSON.stringify(b));
    assert.ok(b.beeps >= a.beeps + 2, 'the alarm plays again on each repeat while nobody answers: ' + JSON.stringify({ a, b }));
  } finally { await ctx.close(); }
});

// ---- AC-3 ---------------------------------------------------------------------------------------------------------------
// Each exit closes the wait; the alarm must be off right after, and ring no more.
async function stopsOn(name, exit, ms = 5 * 60000) {
  const { ctx, panel } = await openPanel({ waitForMe: true });
  try {
    await fastAlarm(panel);
    await askWait(panel, 'A stop.', ms);
    await sleep(150);
    assert.equal((await alarm(panel)).state, 'on', `${name}: the alarm is going while the wait box is open`);
    await exit(panel);
    await answered(panel);
    const a = await alarm(panel);
    assert.equal(await boxOpen(panel), false, `${name}: the wait ended`);
    assert.equal(a.state, 'off', `${name}: the alarm stops when the wait ends: ` + JSON.stringify(a));
    await sleep(FAST * 4);
    const b = await alarm(panel);
    assert.equal(b.beeps, a.beeps, `${name}: no more beeps after the wait ended: ` + JSON.stringify({ a, b }));
  } finally { await ctx.close(); }
}

test('test_ac3_alarm_stops_on_i_fixed_it_continue', { timeout: 120000 }, () => stopsOn('I fixed it, continue', (p) => p.click('#askOk')));
test('test_ac3_alarm_stops_on_skip_now', { timeout: 120000 }, () => stopsOn('Skip now', (p) => p.click('#askSkip')));
test('test_ac3_alarm_stops_when_the_countdown_reaches_0', { timeout: 120000 }, () => stopsOn('countdown at 0', () => sleep(1500), 1500));
// Stop in the panel, and a closed job window, both end the wait by aborting the ask's signal (wait.js's finally).
test('test_ac3_alarm_stops_on_stop_or_a_closed_window', { timeout: 120000 }, () => stopsOn('Stop / closed window', (p) => p.evaluate(() => window.__ctl.abort())));

// ---- AC-4 ---------------------------------------------------------------------------------------------------------------
test('test_ac4_a_second_wait_after_continue_starts_the_alarm_again', { timeout: 120000 }, async () => {
  const { ctx, panel } = await openPanel({ waitForMe: true });
  try {
    await fastAlarm(panel);
    await askWait(panel, 'First stop.', 5 * 60000);
    await sleep(FAST * 3);
    await panel.click('#askOk');
    await answered(panel);
    assert.equal((await alarm(panel)).state, 'off', 'the alarm stopped on continue');
    await askWait(panel, 'Second stop.', 5 * 60000);
    await sleep(150);
    const a = await alarm(panel);
    assert.equal(a.state, 'on', 'the next wait starts the alarm again: ' + JSON.stringify(a));
    assert.ok(a.beeps >= 1 && a.beeps <= 2, 'the new alarm counts its own beeps from the start: ' + JSON.stringify(a));
  } finally { await ctx.close(); }
});

// ---- AC-5 ---------------------------------------------------------------------------------------------------------------
test('test_ac5_email_verification_wait_rings_with_wait_for_me_off_and_stops_when_it_ends', { timeout: 120000 }, async () => {
  const { ctx, panel } = await openPanel({ waitForMe: false });
  try {
    assert.equal(await panel.evaluate(() => document.getElementById('waitForMe').checked), false, 'Wait for me is off');
    await fastAlarm(panel);
    // Ended by the person pressing Retry now.
    await askVerify(panel);
    await sleep(150);
    assert.equal(await panel.evaluate(() => document.getElementById('askOk').textContent.trim()), 'Retry now');
    assert.equal((await alarm(panel)).state, 'on', 'the email-verification wait starts the alarm even with Wait for me off');
    await panel.click('#askOk');
    await answered(panel);
    assert.equal((await alarm(panel)).state, 'off', 'the alarm stops on Retry now');
    // Ended by the filler (signed in, timed out, Stop or the page closing all abort the question: run.js's finally).
    await askVerify(panel);
    await sleep(150);
    assert.equal((await alarm(panel)).state, 'on');
    await panel.evaluate(() => window.__ctl.abort());
    await answered(panel);
    const a = await alarm(panel);
    assert.equal(a.state, 'off', 'the alarm stops when the filler ends the verification wait');
    await sleep(FAST * 3);
    assert.equal((await alarm(panel)).beeps, a.beeps, 'no more beeps after the verification wait ended');
  } finally { await ctx.close(); }
});

// The panel's Workday fill in this Chrome, with the Workday filler module replaced by a stand-in whose sign-in wait
// calls the `alarm` object the way filler/workday/run.js's waitForPerson does (plan, Interface). See the file header.
const signInWait = (panel) => panel.evaluate(async () => {
  const seen = { passed: false };
  workdayModule = { fillWorkday: async (opts) => {
    seen.passed = !!opts.alarm && typeof opts.alarm.start === 'function' && typeof opts.alarm.stop === 'function';
    if (!seen.passed) return { status: 'needs_human', reason: 'no alarm given' };
    opts.alarm.start(); // the 10-minute sign-in wait begins
    await new Promise((r) => setTimeout(r, 200));
    seen.during = document.body.dataset.alarm ?? null;
    opts.alarm.stop(); // signed in, timed out, Stop or page closed
    seen.after = document.body.dataset.alarm ?? null;
    return { status: 'needs_human', reason: 'Sign in to this site, then press Fill again.' };
  } };
  batch = { stop: false };
  openInBatchTab = async () => ({ id: 1 });
  try { await applyWorkdayHere({ applyUrl: 'https://example.com/job', company: 'Example' }); } finally { batch = null; }
  return seen;
});

test('test_ac5_sign_in_wait_rings_with_wait_for_me_off_and_stops_when_it_ends', { timeout: 120000 }, async () => {
  const { ctx, panel } = await openPanel({ waitForMe: false, workdayWhere: 'chrome' });
  try {
    await fastAlarm(panel);
    const seen = await signInWait(panel);
    assert.equal(seen.passed, true, 'the panel gives the Workday filler an alarm { start, stop } for its sign-in wait: ' + JSON.stringify(seen));
    assert.equal(seen.during, 'on', 'the sign-in wait starts the alarm with Sound on, even with Wait for me off: ' + JSON.stringify(seen));
    assert.equal(seen.after, 'off', 'the alarm stops when the sign-in wait ends: ' + JSON.stringify(seen));
  } finally { await ctx.close(); }
});

// ---- AC-6 ---------------------------------------------------------------------------------------------------------------
test('test_ac6_sound_off_no_wait_makes_a_sound', { timeout: 120000 }, async () => {
  const { ctx, panel } = await openPanel({ waitForMe: true, workdayWhere: 'chrome' });
  try {
    await setBox(panel, 'waitSound', false);
    await fastAlarm(panel);
    await askWait(panel, 'A stop.', 5 * 60000);
    await sleep(FAST * 3);
    assert.equal(await boxOpen(panel), true, 'with Sound off the wait box still opens as before');
    let a = await alarm(panel);
    assert.deepEqual({ state: a.state, beeps: a.beeps }, { state: 'off', beeps: 0 }, 'Wait for me stop: no sound');
    await panel.click('#askOk');
    await answered(panel);
    assert.deepEqual((await panel.evaluate(() => window.__answer)).value, { done: true }, 'the wait still ends on continue as before');
    await askVerify(panel);
    await sleep(FAST * 3);
    a = await alarm(panel);
    assert.deepEqual({ state: a.state, beeps: a.beeps }, { state: 'off', beeps: 0 }, 'email-verification wait: no sound');
    await panel.click('#askSkip');
    await answered(panel);
    const seen = await signInWait(panel);
    assert.equal(seen.passed, true, 'the panel gives the Workday filler an alarm object: ' + JSON.stringify(seen));
    assert.equal(seen.during, 'off', 'sign-in wait: no sound with Sound off: ' + JSON.stringify(seen));
    assert.equal((await alarm(panel)).beeps, 0, 'no beep at all with Sound off');
  } finally { await ctx.close(); }
});

test('test_ac6_turning_sound_off_during_an_alarm_stops_it_at_once', { timeout: 120000 }, async () => {
  const { ctx, panel } = await openPanel({ waitForMe: true });
  try {
    await fastAlarm(panel);
    await askWait(panel, 'A stop.', 5 * 60000);
    await sleep(FAST * 2);
    assert.equal((await alarm(panel)).state, 'on', 'the alarm is going');
    await panel.click('#waitSound');
    await sleep(50);
    const a = await alarm(panel);
    assert.equal(a.state, 'off', 'unticking Sound stops the alarm at once: ' + JSON.stringify(a));
    await sleep(FAST * 4);
    assert.equal((await alarm(panel)).beeps, a.beeps, 'no more beeps after Sound was turned off');
    assert.equal(await boxOpen(panel), true, 'the wait itself goes on');
  } finally { await ctx.close(); }
});

// ---- AC-7 ---------------------------------------------------------------------------------------------------------------
test('test_ac7_refused_sound_leaves_the_wait_working_and_the_panel_says_so', { timeout: 120000 }, async () => {
  const { ctx, panel } = await openPanel({ waitForMe: true });
  try {
    await fastAlarm(panel);
    // Chrome refusing audio, as far as the page can see it: making the AudioContext fails.
    await panel.evaluate(() => {
      const refuse = function () { throw new DOMException('The AudioContext was not allowed to start.', 'NotAllowedError'); };
      window.AudioContext = refuse;
      window.webkitAudioContext = refuse;
    });
    await askWait(panel, 'A stop.', 5 * 60000);
    await sleep(FAST * 2);
    assert.equal(await boxOpen(panel), true, 'the wait box opens as before');
    const a = await alarm(panel);
    assert.equal(a.blocked, '1', 'the helper records that the sound could not play: ' + JSON.stringify(a));
    const note = await panel.evaluate(() => { const n = document.getElementById('alarmNote'); return n ? { shown: !n.hidden && !!n.offsetParent, text: n.textContent.trim() } : null; });
    assert.ok(note, 'the Run screen has the #alarmNote line');
    assert.equal(note.shown, true, 'the panel shows that the sound could not play: ' + JSON.stringify(note));
    assert.equal(note.text, 'The alarm sound could not play in this Chrome.');
    await panel.click('#askOk');
    await answered(panel);
    assert.deepEqual((await panel.evaluate(() => window.__answer)).value, { done: true }, 'the wait still ends on continue as before');
    assert.equal((await alarm(panel)).state, 'off');
  } finally { await ctx.close(); }
});

// ---- AC-8 ---------------------------------------------------------------------------------------------------------------
test('test_ac8_readme_wait_for_me_section_describes_the_sound_switch', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  const section = readme.split(/\n## /).find((s) => s.startsWith('Page-by-page filler'));
  assert.ok(section, 'README.md has the "Page-by-page filler" section');
  const paras = section.split(/\n\s*\n/).filter((p) => /Wait for me/.test(p));
  assert.ok(paras.length, 'that section describes Wait for me');
  const about = paras.find((p) => /\*\*Sound\*\*/.test(p));
  assert.ok(about, 'the Wait for me part of README.md names the **Sound** switch');
  assert.match(about, /alarm|beep/i, 'it says the Sound switch plays an alarm');
  assert.match(about, /30 seconds/, 'it says the alarm repeats about every 30 seconds');
  assert.match(about, /sign-in/i, 'it says the sign-in wait rings too');
  assert.match(about, /verification/i, 'it says the email-verification wait rings too');
});
