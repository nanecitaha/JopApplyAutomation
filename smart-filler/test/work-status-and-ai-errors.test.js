// Starr Companies, Nov 18: "Work Authorization" offered "...permanently in the United States" and "...permanently in the
// Canada", and the run stopped asking whether you may work in Canada. A failed AI repair said only "The AI could not
// be reached", whatever had gone wrong.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { statusFacts, statusScope, vetChoiceClaims } from '../src/recovery.js';
import { serverApi } from '../src/answers.js';
import { AiCallError, aiErrorOf, runAudit } from '../src/audit.js';

const STARR = ['I am authorized to work permanently in the United States', 'I am authorized to work permanently in the Canada', 'H1-B', 'Student Visa', 'Other'];
const FACTS = { work_authorized: 'yes', needs_sponsorship: 'no' };

test('a list that offers the United States next to another country may use the U.S. answers', () => {
  assert.deepEqual(statusScope('Work Authorization', STARR, 'Atlanta, GA', 'us'), { ok: true });
});

test('a country the question names, or a list with no U.S. option, still stops', () => {
  assert.equal(statusScope('Are you authorized to work in Canada?', STARR, 'Atlanta, GA', 'us').ok, false);
  const noUs = statusScope('Work Authorization', STARR.filter((o) => !/United States/.test(o)), 'Atlanta, GA', 'us');
  assert.equal(noUs.ok, false);
  assert.match(noUs.fact, /Canada/);
  assert.deepEqual(statusScope('Are you authorized to work in the United States?', STARR, '', ''), { ok: true });
});

// What the AI reads each option to claim (it reads; the filler decides from the saved facts).
const claim = (quote, topic, value) => ({ quote, kind: 'fact', topic, value, fact: quote });
const reading = (options) => ({ options: options.map((label) => ({ label, claims: [
  /United States|Canada/.test(label) ? claim(label, 'work_authorized', 'yes')
    : /H1-B|Visa/.test(label) ? claim(label, 'needs_sponsorship', 'yes')
      : { quote: label, kind: 'acknowledgement' },
] })) });

const saved = (extra = {}) => ({ work_auth: { q: 'Legally authorized to work in the US?', answer: 'Yes' }, sponsorship: { q: 'Require visa sponsorship?', answer: 'No' }, ...extra });

test('a saved answer that says permanent U.S. status supports "permanently": the U.S. option is chosen', () => {
  for (const extra of [
    { status: { q: 'Citizenship status', answer: 'Permanent resident (green card holder)' } },
    { citizen: { q: 'Are you a U.S. citizen?', answer: 'Yes' } },
    { status: { q: 'Work status', answer: 'Authorized to work in the United States without restriction' } },
    { either: { q: 'Are you a U.S. citizen or permanent resident?', answer: 'Yes' } },
    { holder: { q: 'Are you a green card holder?', answer: 'Yes, I am' } },
  ]) {
    const facts = statusFacts(saved(extra));
    assert.equal(facts.permanent_us, 'yes', JSON.stringify(extra));
    assert.deepEqual(vetChoiceClaims(reading(STARR), STARR, facts, 'Work Authorization'), { ok: true, label: STARR[0] });
  }
});

test('no saved evidence, a negated one, or one about another country does not support "permanently"', () => {
  for (const extra of [{}, { status: { q: 'Citizenship status', answer: 'I am not a permanent resident' } }, { citizen: { q: 'Are you a citizen of Canada?', answer: 'Yes' } },
    { holder: { q: 'Are you a green card holder?', answer: 'Yes, but not yet issued' } }]) {
    assert.equal(statusFacts(saved(extra)).permanent_us, undefined, JSON.stringify(extra));
  }
  // Authorized "no": evidence of a green card does not make the U.S. option true.
  assert.equal(statusFacts(saved({ work_auth: { q: 'Legally authorized to work in the US?', answer: 'No' }, status: { q: 'Status', answer: 'Green card holder' } })).permanent_us, undefined);
});

test('"permanently" without saved evidence: no option is chosen, and the missing fact is named', () => {
  const v = vetChoiceClaims(reading(STARR), STARR, FACTS, 'Work Authorization');
  assert.equal(v.ok, false);
  assert(v.missing.some((m) => /permanently/.test(m)), JSON.stringify(v));
});

test('without a permanence claim the U.S. option is the one supported; the other country never is', () => {
  const options = ['I am authorized to work in the United States', 'I am authorized to work in Canada', 'H1-B', 'Student Visa', 'Other'];
  assert.deepEqual(vetChoiceClaims(reading(options), options, FACTS, 'Work Authorization'), { ok: true, label: options[0] });
  // Saved "authorized: no": the U.S. option says the opposite and the Canada one needs a fact not saved; none is picked.
  const v = vetChoiceClaims(reading(options), options, { work_authorized: 'no', needs_sponsorship: 'yes' }, 'Work Authorization');
  assert.equal(v.ok, false);
  assert(!v.label);
});

// The client's errors, with fetch replaced (no network, no server).
async function failure(fetcher, { budget = null, call = (api) => api.repair({ question: 'Salary' }) } = {}) {
  const real = globalThis.fetch;
  globalThis.fetch = fetcher;
  try {
    await call(serverApi('http://test.invalid', { budget, headers: async (h) => h }));
    return null;
  } catch (e) { return aiErrorOf(e); } finally { globalThis.fetch = real; }
}
const reply = (body, status = 200) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

test('a failed repair keeps a safe category, a code and whether to try again', async () => {
  assert.deepEqual(await failure(reply({ ok: true }), { budget: { calls: 0 } }), { category: 'limit', code: 'call_limit', retry: false, message: 'the AI call limit for this job was reached' });
  assert.equal((await failure(async () => { throw new DOMException('The operation timed out.', 'TimeoutError'); })).category, 'timeout');
  assert.deepEqual(await failure(async () => { throw new TypeError('fetch failed'); }), { category: 'network', code: 'network', retry: true, message: 'the server could not be reached' });
  assert.deepEqual(await failure(reply('<html>Bad gateway</html>', 502)), { category: 'http', code: 'http_502', retry: true, message: 'the server answered with an error (502)' });
  assert.deepEqual(await failure(reply('not json')), { category: 'invalid', code: 'unreadable_reply', retry: false, message: 'the server sent an answer the filler could not read' });
});

test("a server refusal keeps only the server's own fixed messages", async () => {
  const known = await failure(reply({ ok: false, message: 'Field evidence too large.' }));
  assert.deepEqual(known, { category: 'refused', code: 'too_large', retry: false, message: 'the server refused it: Field evidence too large' });
  assert.equal((await failure(reply({ ok: false, message: 'The AI is rate limited right now.' }))).retry, true);
  const other = await failure(reply({ ok: false, message: 'KeyError: jane.doe@example.com at row 12' }));
  assert.deepEqual(other, { category: 'refused', code: 'server_refused', retry: false, message: 'the server refused the request' });
  // The other AI calls report the same way.
  const choose = await failure(reply({ ok: false, message: 'Invalid choice response.' }), { call: (api) => api.choose({}) });
  assert.equal(choose.code, 'invalid_ai_reply');
});

test('the audit records the category of a failed AI call, never its text', async () => {
  const events = [];
  const audit = runAudit((e) => events.push(e));
  const repair = audit.wrap('repair', async () => { throw new AiCallError('timeout', 'timeout', true); }, () => 'Application Questions');
  await assert.rejects(repair({ question: 'Salary' }));
  const error = events.find((e) => e.type === 'ai.error');
  assert.equal(error.category, 'timeout');
  assert.equal(error.retry, true);
  const unknown = audit.wrap('repair', async () => { throw new Error('secret request data'); }, () => 'x');
  await assert.rejects(unknown({ question: 'Salary' }));
  assert(!JSON.stringify(events).includes('secret request data'));
});
