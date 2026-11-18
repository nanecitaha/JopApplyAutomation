import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startRunObserver } from '../src/run-observer.js';

test('monitor exposes only allowlisted activity and keeps screenshots local', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'sf-observer-test-'));
  const frame = { url: () => 'http://test.local/private?token=example-secret' };
  const page = Object.assign(new EventEmitter(), {
    mainFrame: () => frame,
    locator: selector => selector,
    screenshot: async options => {
      assert.match(options.mask[0], /input/);
      return Buffer.from('test screenshot');
    },
  });

  let observer;
  try {
    observer = await startRunObserver(folder, page, 'http://test.local', assert.fail);
    page.emit('framenavigated', frame);
    page.emit('console', { type: () => 'error', text: () => 'example-secret' });
    observer.audit({ type: 'fill.attempt', field: { outcome: 'failed', value: 'example-secret' } });
    observer.audit({ type: 'field.outcome', field: { status: 'example-secret' } });
    observer.stop('needs_human', [{}]);
    await observer.screenshot();

    assert.match(await (await fetch(observer.url)).text(), /Smart Filler Run Monitor/);
    const body = await (await fetch(observer.url + 'events.json')).text();
    assert.doesNotMatch(body, /example-secret|test\.local/);
    const run = JSON.parse(body);
    assert.equal(run.id, observer.id);
    assert.equal(run.state, 'Filler stopped');
    assert.deepEqual(run.events.map(({ type, outcome }) => [type, outcome]), [
      ['browser.started', 'visible'], ['browser.navigation', 'target origin'],
      ['browser.console', 'error'], ['fill.attempt', 'failed'],
      ['field.outcome', undefined], ['run.blockers', 1],
      ['browser.stop', 'needs_human'], ['browser.screenshot', 'captured'],
    ]);

    assert.equal((await fetch(observer.url + 'screenshot-1.png')).status, 404);
    assert.equal((await fetch(observer.url, { method: 'POST' })).status, 403);
    const foreignHost = await new Promise((resolve, reject) => {
      request(observer.url, { headers: { Host: 'external.test' } }, response => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject).end();
    });
    assert.equal(foreignHost, 403);

    assert.deepEqual((await readdir(observer.folder)).sort(), ['events.jsonl', 'screenshot-1.png']);
    const trace = join(observer.folder, 'events.jsonl');
    assert.doesNotMatch(await readFile(trace, 'utf8'), /example-secret|test\.local/);
    if (process.platform !== 'win32') assert.equal((await stat(trace)).mode & 0o777, 0o600);
  } finally {
    await observer?.close();
    await rm(folder, { recursive: true, force: true });
  }
  assert.equal(page.listenerCount('console'), 0);
});
