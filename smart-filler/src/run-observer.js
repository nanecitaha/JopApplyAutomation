import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const SCREENSHOT_MASK = 'input, textarea, [contenteditable], [role="combobox"], iframe';
const OUTCOMES = new Set([
  'started', 'advanced', 'clicked', 'click failed', 'no progress', 'refused',
  'filled', 'failed', 'unknown', 'left', 'accepted', 'rejected', 'verified',
  'ready', 'needs_human', 'closed', 'account_issue', 'skipped',
]);
const AUDIT_TYPES = new Set([
  'run.started', 'run.finished', 'run.exception', 'fill.attempt', 'field.outcome',
  'page.recorded', 'repair.outcome', 'navigation.outcome', 'ai.request', 'ai.response',
  'ai.error', 'account.verification_unavailable', 'account.hold', 'account.ai_request', 'account.ai_response', 'account.ai_outcome',
  'stop.diagnosis_unavailable',
]);
const MAX_VISIBLE_EVENTS = 200;

// The browser sees only an allowlisted timeline. The server never serves the artifact directory.
const monitorPage = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Smart Filler Run Monitor</title>
<style>
body { margin: 3rem auto; padding: 0 1.5rem; max-width: 60rem; font: 16px/1.5 system-ui, sans-serif; color: #182332; }
h1 { margin-bottom: .5rem; }
p { margin: .4rem 0; }
table { border-collapse: collapse; width: 100%; margin-top: 1.5rem; text-align: left; }
td, th { padding: .5rem; border-bottom: 1px solid #dce3ec; }
</style>
</head>
<body>
<h1>Smart Filler Run Monitor</h1>
<p id="session"></p>
<p id="connection" role="status">Connecting…</p>
<table>
<thead><tr><th>Time (UTC)</th><th>Event</th><th>Outcome</th></tr></thead>
<tbody id="events"></tbody>
</table>
<script src="./monitor.js" defer></script>
</body></html>`;

const monitorScript = `
const session = document.querySelector('#session');
const connection = document.querySelector('#connection');
const events = document.querySelector('#events');
async function refresh() {
  try {
    const response = await fetch('./events.json', { cache: 'no-store' });
    if (!response.ok) throw new Error();
    const run = await response.json();
    session.textContent = 'Session ' + run.id + ' · ' + run.browser;
    connection.textContent = run.state;
    events.replaceChildren(...run.events.toReversed().map(event => {
      const row = document.createElement('tr');
      for (const text of [event.at, event.type, event.outcome || '']) row.insertCell().textContent = text;
      return row;
    }));
  } catch {
    connection.textContent = 'Monitor disconnected. Showing the last received events.';
  } finally {
    setTimeout(refresh, 1000);
  }
}
refresh();`;

export async function startRunObserver(reportsDir, page, jobUrl, warn) {
  const jobOrigin = new URL(jobUrl).origin;
  const id = randomUUID();
  const browser = 'Visible Smart Filler Chrome';
  const parent = join(reportsDir, 'diagnostics');
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const folder = mkdtempSync(join(parent, `${id}-`));
  const tracePath = join(folder, 'events.jsonl');
  const recent = [];
  let state = 'Running';
  let sequence = 0;
  let captureNumber = 0;
  let writeWarning = false;

  function record(type, outcome) {
    const event = { sequence: ++sequence, at: new Date().toISOString(), type, ...(outcome && { outcome }) };
    recent.push(event);
    if (recent.length > MAX_VISIBLE_EVENTS) recent.shift();
    try {
      appendFileSync(tracePath, JSON.stringify(event) + '\n', { mode: 0o600 });
    } catch {
      if (!writeWarning) warn('Could not write the browser event trace.');
      writeWarning = true;
    }
  }

  const prefix = `/${id}/`;
  const server = createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (request.headers.host !== `127.0.0.1:${server.address().port}` || request.method !== 'GET') {
      response.writeHead(403).end();
      return;
    }
    switch (request.url) {
      case prefix:
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(monitorPage);
        break;
      case prefix + 'monitor.js':
        response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(monitorScript);
        break;
      case prefix + 'events.json':
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id, browser, state, events: recent }));
        break;
      default:
        response.writeHead(404).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const onNavigation = (frame) => {
    if (frame === page.mainFrame()) {
      record('browser.navigation', new URL(frame.url()).origin === jobOrigin ? 'target origin' : 'other origin');
    }
  };
  const onConsole = (message) => {
    if (['error', 'warning'].includes(message.type())) record('browser.console', message.type());
  };
  const onPageError = () => record('browser.script_error');
  const onRequestFailed = (request) => {
    if (request.isNavigationRequest()) record('browser.navigation_request_failed');
  };
  const onCrash = () => record('browser.crash');
  page.on('framenavigated', onNavigation);
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  page.on('requestfailed', onRequestFailed);
  page.on('crash', onCrash);
  record('browser.started', 'visible');

  return {
    id, folder, browser, url: `http://127.0.0.1:${server.address().port}${prefix}`,
    audit(event) {
      if (!AUDIT_TYPES.has(event.type)) return;
      const outcome = event.field?.outcome || event.field?.status || event.outcome || event.summary?.status;
      record(event.type, OUTCOMES.has(outcome) ? outcome : undefined);
    },
    async screenshot() {
      try {
        const bytes = await page.screenshot({ timeout: 3000, mask: [page.locator(SCREENSHOT_MASK)] });
        writeFileSync(join(folder, `screenshot-${++captureNumber}.png`), bytes, { mode: 0o600 });
        record('browser.screenshot', 'captured');
      } catch {
        record('browser.screenshot', 'unavailable');
      }
    },
    stop(status, blockers, step) {
      if (blockers?.length) record('run.blockers', blockers.length);
      state = status === 'ready' ? (/^review$/i.test(step || '') ? 'Stopped at Review' : 'Stopped before submission') : 'Filler stopped';
      record('browser.stop', OUTCOMES.has(status) ? status : undefined);
    },
    close() {
      page.off('framenavigated', onNavigation);
      page.off('console', onConsole);
      page.off('pageerror', onPageError);
      page.off('requestfailed', onRequestFailed);
      page.off('crash', onCrash);
      return new Promise(resolve => server.close(resolve));
    },
  };
}
