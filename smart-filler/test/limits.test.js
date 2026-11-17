// The panel's time limits for one application (filler/lib/limits.js, docs/no-stop-filler.md step 6).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const box = {};
vm.runInNewContext(readFileSync(fileURLToPath(new URL('../../filler/lib/limits.js', import.meta.url)), 'utf8'), { globalThis: box });
const { LIMITS, newWatch, tripReason } = box.JAFLimits;

test('90 seconds with nothing moving, or 8 minutes in all, stops the job', () => {
  assert.deepEqual([LIMITS.quietMs, LIMITS.totalMs], [90000, 480000]);
  const w = newWatch(0);
  assert.equal(tripReason(w, 89999), null);
  assert.match(tripReason(w, 90000), /Nothing moved for 90 seconds/);
  w.last = 400000; // kept moving
  assert.equal(tripReason(w, 470000), null);
  assert.match(tripReason(w, 480000), /longer than 8 minutes/);
});

test('never once Submit is being pressed, and only once', () => {
  const w = newWatch(0);
  w.submitting = true;
  assert.equal(tripReason(w, 10 * 60000), null);
  const v = newWatch(0);
  v.reason = 'already stopped';
  assert.equal(tripReason(v, 10 * 60000), null);
  assert.equal(tripReason(null, 10 * 60000), null);
});
