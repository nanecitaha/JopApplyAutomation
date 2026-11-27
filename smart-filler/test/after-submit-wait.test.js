// The wait after the Workday Submit click (20261127-workday-click-submit-applied, owner's answer on PR #45:
// "2.5 seconds"). Plain function tests: page states are plain text objects and the clock is a counter.
// No browser, page or saved Workday page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { watchAfterSubmit, afterSubmit, ERROR_WAIT_MS } from '../src/engine.js';

// A clock that moves forward only when the watch waits.
function clock() {
  let t = 0;
  return { now: () => t, wait: async (ms) => { t += ms; }, get t() { return t; } };
}
// Returns the given page states in turn, then keeps returning the last one.
const pages = (...states) => { let i = 0; return async () => states[Math.min(i++, states.length - 1)]; };

test('the wait is 2.5 seconds', () => assert.equal(ERROR_WAIT_MS, 2500));

test('an error that shows up late, within 2.5 seconds of the click, makes it Needs you', async () => {
  const c = clock();
  const blank = { body: 'Review', errors: '' };
  const late = { body: 'Review Error', errors: 'Error: The field Phone Number is required.' };
  const state = await watchAfterSubmit(pages(blank, blank, blank, late), 0, c);
  assert.equal(state.errors, late.errors);
  assert.equal(afterSubmit(state).status, 'needs_human');
  assert.ok(c.t < ERROR_WAIT_MS);
});

test('with no error and no confirmation, it reads the page until 2.5 seconds after the click, then counts as Applied', async () => {
  const c = clock();
  const state = await watchAfterSubmit(pages({ body: 'Review', errors: '' }), 0, c);
  assert.ok(c.t >= ERROR_WAIT_MS, `stopped after ${c.t} ms`);
  assert.ok(c.t < ERROR_WAIT_MS + 300);
  assert.equal(afterSubmit(state).status, 'submitted');
});

test('when the page already waited 2.5 seconds since the click (the settle wait), it reads once and goes on', async () => {
  const c = clock();
  let reads = 0;
  const state = await watchAfterSubmit(async () => { reads++; return { body: 'Review', errors: '' }; }, -ERROR_WAIT_MS, c);
  assert.equal(reads, 1);
  assert.equal(c.t, 0);
  assert.equal(afterSubmit(state).status, 'submitted');
});

test('a confirmation stops the wait at once and counts as Applied', async () => {
  const c = clock();
  const state = await watchAfterSubmit(pages({ body: 'Thank you for applying!', errors: '' }), 0, c);
  assert.equal(c.t, 0);
  assert.deepEqual(afterSubmit(state), { status: 'submitted', reason: 'The site confirmed the application.' });
});

test('a page that cannot be read keeps the last state it had', async () => {
  const c = clock();
  const first = { body: 'Review', errors: '' };
  const state = await watchAfterSubmit(pages(first, null), 0, c);
  assert.equal(state, first);
});
