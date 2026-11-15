import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { serverApi } from '../src/answers.js';
import { MAX_AI_CALLS } from '../src/engine.js';

// A stand-in for the app's server: every AI call reports a big token count, like an answer request with the resume.
async function fakeServer() {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('X-Filler-AI-Usage', JSON.stringify([{ purpose: 'answers', model: 'test', inputTokens: 24000, outputTokens: 700, estimatedUsd: 0.003 }]));
    req.resume();
    req.on('end', () => res.end(JSON.stringify({ ok: true, action: 'stop', target: '', value: '', reason: 'test' })));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test('a job is limited by AI calls, not tokens: big calls go through until the call limit', async () => {
  const { server, base } = await fakeServer();
  try {
    const events = [];
    const api = serverApi(base, { budget: { calls: MAX_AI_CALLS }, onUsage: (e) => events.push(e) });
    for (let i = 0; i < MAX_AI_CALLS; i++) await api.repair({ kind: 'text', question: `Field ${i}` });
    const usage = api.usage();
    assert.equal(usage.requests, MAX_AI_CALLS);
    assert.ok(usage.inputTokens > 25000, 'far more than the old 25,000-token limit went through');
    assert.equal(usage.blockedRequests, 0);
    await assert.rejects(() => api.repair({ kind: 'text', question: 'one too many' }), /call limit/);
    assert.equal(api.usage().blockedRequests, 1);
    assert.ok(events.some((e) => e.type === 'ai.budget_exhausted'));
  } finally {
    server.close();
  }
});

test('every call to the server carries the copy\'s access key', async () => {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.headers['x-job-apply-key']);
    res.setHeader('Content-Type', 'application/json');
    req.resume();
    req.on('end', () => res.end(JSON.stringify({ ok: true, action: 'stop', target: '', value: '', reason: 'test' })));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const before = process.env.JOB_APPLY_KEY;
  process.env.JOB_APPLY_KEY = 'filler-test-key';
  try {
    const api = serverApi(`http://127.0.0.1:${server.address().port}`);
    await api.repair({ kind: 'text', question: 'Field' });
    assert.deepEqual(seen, ['filler-test-key']);
  } finally {
    if (before === undefined) delete process.env.JOB_APPLY_KEY;
    else process.env.JOB_APPLY_KEY = before;
    server.close();
  }
});
