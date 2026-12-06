// Acceptance tests for work item 20261205-close-frees-ports, the dashboard side (AC-5).
// Spec: work/20261205-close-frees-ports/spec.md, requirement 3: when the launcher is gone (status file missing or stale),
// Close app no longer answers 409; it starts `launcher.py --stop` and answers { closing: true }, so the page shows
// "Job Apply is closed". The end-to-end check (real launcher killed, real dashboard, ports checked with a real socket)
// is test_acceptance_20261205_close_frees_ports.py, AC-5.
//
// Here the start of `launcher.py --stop` is replaced by a recorder: running the real one from a unit test would close
// whatever Job Apply copy is running on this computer's usual ports. The thing under test, requestClose, is real.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { requestClose } from '../src/ui.js';

const NOW = Date.parse('2026-12-05T12:00:00Z');

function dataDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'close-frees-ports-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeStatus(dir, updatedAtMs) {
  // The launcher writes this beside the database (launcher.py publish()); updatedAt is in seconds.
  writeFileSync(join(dir, 'app-status.json'), JSON.stringify({
    pid: 37099, startedAt: (updatedAtMs - 3_600_000) / 1000, updatedAt: updatedAtMs / 1000, url: 'http://127.0.0.1:4173/',
    services: [
      { name: 'Server', pid: 37156, state: 'running', port: 5070, restarts: 0 },
      { name: 'Dashboard', pid: 37157, state: 'running', port: 4173, restarts: 0 },
      { name: 'Gateway', pid: 37161, state: 'running', port: 8470, restarts: 0 },
    ],
    checks: [],
  }));
}

function recorder() {
  const calls = [];
  const start = (...args) => { calls.push(args); };
  return { calls, start };
}

test('ac5: Close app with the launcher gone (stale status file) starts launcher.py --stop and answers closing', (t) => {
  const dir = dataDir(t);
  writeStatus(dir, NOW - 2 * 24 * 3_600_000); // as on 2026-12-05: the launcher died two days earlier, its file still says running
  const { calls, start } = recorder();
  let answer;
  assert.doesNotThrow(() => { answer = requestClose(dir, NOW, start); }, 'Close app must not refuse when the launcher is gone');
  assert.deepEqual(answer, { closing: true });
  assert.equal(calls.length, 1, 'launcher.py --stop should be started once, to clear the ports');
});

test('ac5: Close app with no status file at all also starts launcher.py --stop and answers closing', (t) => {
  const dir = dataDir(t);
  const { calls, start } = recorder();
  let answer;
  assert.doesNotThrow(() => { answer = requestClose(dir, NOW, start); }, 'Close app must not refuse when the status file is missing');
  assert.deepEqual(answer, { closing: true });
  assert.equal(calls.length, 1);
});

test('ac5: Close app with the launcher running still asks the launcher to close, as before', (t) => {
  const dir = dataDir(t);
  writeStatus(dir, NOW - 1_000);
  const { calls, start } = recorder();
  assert.deepEqual(requestClose(dir, NOW, start), { closing: true });
  assert.ok(existsSync(join(dir, 'app-close-request')), 'the running launcher watches for this file');
  assert.equal(calls.length, 0, 'with a live launcher, closing works exactly as it does now');
});
