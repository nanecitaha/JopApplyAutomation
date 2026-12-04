// "Wait for me" in Chrome: the hook filler/workday/run.js gives the engine (filler/workday/wait.js), with a fake panel
// ask and a fake clock. Review finding on PR #55 (owner picked "Add the small test", 2026-12-04).
import test from 'node:test';
import assert from 'node:assert/strict';
import { waitHook } from '../../filler/workday/wait.js';

// A clock that moves only when the hook sleeps.
function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, sleep: async (ms) => { t += ms; await null; } };
}

test('no hook when the switch is off or there is no panel', () => {
  assert.equal(waitHook({ ask: async () => null, waitMinutes: 0 }), null);
  assert.equal(waitHook({ ask: null, waitMinutes: 5 }), null);
});

test('asks the panel with kind wait and a fresh deadline each stop, after bringing the window to the front', async () => {
  const c = clock();
  const asks = [];
  let focused = 0;
  const hook = waitHook({ waitMinutes: 2, focus: () => { focused++; }, now: c.now, sleep: c.sleep,
    ask: async (q) => { asks.push({ ...q, at: c.now() }); return { done: true }; } });
  assert.deepEqual(await hook('A CAPTCHA is on the page.'), { outcome: 'continued' });
  await c.sleep(3 * 60000); // the person took a while before the next stop
  assert.deepEqual(await hook('Next did not move on.'), { outcome: 'continued' });
  assert.equal(focused, 2, 'the tab and window come to the front on each stop');
  assert.deepEqual(asks.map((a) => [a.kind, a.text]), [['wait', 'A CAPTCHA is on the page.'], ['wait', 'Next did not move on.']]);
  for (const a of asks) assert.equal(a.deadline - a.at, 2 * 60000, 'each wait gets the full minutes set');
  assert.ok(asks.every((a) => a.signal instanceof AbortSignal));
});

test('Stop pressed while waiting ends it as closed and takes the question away', async () => {
  const c = clock();
  const stop = { stopped: false };
  let signal;
  const hook = waitHook({ waitMinutes: 5, stop, now: c.now, sleep: async (ms) => { await c.sleep(ms); if (c.now() > 1_010_000) stop.stopped = true; },
    ask: (q) => { signal = q.signal; return new Promise(() => {}); } });
  assert.deepEqual(await hook('A stop.'), { outcome: 'closed' });
  assert.equal(signal.aborted, true, 'the panel question is closed');
});

test('a closed window ends it as closed', async () => {
  const c = clock();
  let closed = false;
  const hook = waitHook({ waitMinutes: 5, isClosed: () => closed, now: c.now, sleep: async (ms) => { await c.sleep(ms); closed = true; },
    ask: () => new Promise(() => {}) });
  assert.deepEqual(await hook('A stop.'), { outcome: 'closed' });
});

test('no answer before the deadline is timed_out, with "(nobody answered in N minutes)"', async () => {
  const c = clock();
  const hook = waitHook({ waitMinutes: 3, now: c.now, sleep: c.sleep, ask: () => new Promise(() => {}) });
  assert.deepEqual(await hook('A stop.'), { outcome: 'timed_out', note: '(nobody answered in 3 minutes)' });
});

test('Skip now is skipped', async () => {
  const c = clock();
  const hook = waitHook({ waitMinutes: 3, now: c.now, sleep: c.sleep, ask: async () => null });
  assert.deepEqual(await hook('A stop.'), { outcome: 'skipped' });
});
