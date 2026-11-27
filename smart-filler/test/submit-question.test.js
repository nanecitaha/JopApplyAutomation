// The typed-submit question (work item 20261123-workday-real-url-tests, review Important 1): an application is sent
// only when the owner types `submit` after its own question is shown. Anything typed before the question appears
// (for example an early `submit` meant for a different posting) is thrown away and never sends anything.
// These use plain in-memory streams in place of the keyboard and the terminal: no browser, no site, nothing Workday.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { askToSubmit } from '../src/confirm.js';

const LABEL = 'Acme Corp — Senior Analyst (acme.wd5.myworkdayjobs.com)';

// A keyboard and a terminal. `shown()` resolves once the question naming the label has been printed.
function terminal() {
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  let wake = () => {};
  output.on('data', (chunk) => { text += chunk.toString(); wake(); });
  const shown = () => new Promise((resolve) => {
    const check = () => { if (text.includes(LABEL)) resolve(text); };
    wake = check;
    check();
  });
  return { input, output, shown, text: () => text };
}

// Fails the test instead of hanging when the question never settles.
function within(promise, ms, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} did not happen within ${ms} ms`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

test('test_submit_typed_before_the_question_is_shown_sends_nothing', async () => {
  const t = terminal();
  t.input.write('submit\n'); // typed early, before this posting's question exists
  const answer = askToSubmit({ input: t.input, output: t.output, label: LABEL, drainMs: 100 });
  await within(t.shown(), 2000, 'the question being shown');
  t.input.end(); // nothing more is typed after the question
  assert.equal(await within(answer, 2000, 'the answer'), false, 'a "submit" typed before the question was shown must not send the application');
});

test('test_submit_typed_after_the_question_is_shown_sends', async () => {
  const t = terminal();
  const answer = askToSubmit({ input: t.input, output: t.output, label: LABEL, drainMs: 50 });
  await within(t.shown(), 2000, 'the question being shown');
  t.input.write('submit\n');
  assert.equal(await within(answer, 2000, 'the answer'), true, '"submit" typed after the question must send the application');
  t.input.end();
});

test('test_any_other_answer_sends_nothing', async () => {
  for (const typed of ['yes\n', 'Submit please\n', '\n', 'y\n']) {
    const t = terminal();
    const answer = askToSubmit({ input: t.input, output: t.output, label: LABEL, drainMs: 50 });
    await within(t.shown(), 2000, 'the question being shown');
    t.input.write(typed);
    assert.equal(await within(answer, 2000, 'the answer'), false, `typing ${JSON.stringify(typed)} must not send the application`);
    t.input.end();
  }
});

test('test_input_ending_without_an_answer_sends_nothing', async () => {
  const t = terminal();
  const answer = askToSubmit({ input: t.input, output: t.output, label: LABEL, drainMs: 50 });
  await within(t.shown(), 2000, 'the question being shown');
  t.input.end();
  assert.equal(await within(answer, 2000, 'the answer'), false, 'when the input ends with no answer, nothing must be sent');
});

test('test_the_question_names_the_posting', async () => {
  const t = terminal();
  const answer = askToSubmit({ input: t.input, output: t.output, label: LABEL, drainMs: 50 });
  const text = await within(t.shown(), 2000, 'the question naming the posting being shown');
  assert.ok(text.includes(LABEL), 'the question must name the posting it is about');
  assert.match(text, /submit/i, 'the question must tell the owner to type submit');
  t.input.end();
  await within(answer, 2000, 'the answer');
});
