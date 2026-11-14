import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:net';

// Where Google Chrome is installed, by system (process.platform). The first one that exists is used.
const CHROME_LOCATIONS = {
  darwin: () => ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
  win32: (env) => [env.PROGRAMFILES ?? env.ProgramFiles, env['PROGRAMFILES(X86)'] ?? env['ProgramFiles(x86)'], env.LOCALAPPDATA]
    .filter(Boolean).map((dir) => join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe')),
  linux: () => ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome'],
};

export function chromePath({ platform = process.platform, env = process.env, exists = existsSync } = {}) {
  const found = (CHROME_LOCATIONS[platform]?.(env) ?? []).find((path) => exists(path));
  if (!found) throw new Error(`Google Chrome wasn't found${CHROME_LOCATIONS[platform] ? '' : ` (the crawler doesn't know where Chrome goes on ${platform})`}. Install it from https://www.google.com/chrome and try again.`);
  return found;
}

const baseArgs = (profileDir) => [`--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check'];

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForDevtools(port, child, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) return;
    } catch {
      // Chrome is not listening yet.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Chrome did not start for the crawler. Is its window still open from an earlier run (the profile can only be used by one Chrome)? Close it and try again.");
}

// Sign-in step: a normal Chrome window with no automation attached, because Google refuses to sign in to browsers that
// tools control. Chrome only gets a local debugging port, which is used to read the list of open tabs (their addresses)
// and, at the end, to ask Chrome to close. Nothing ever attaches to the pages. The session is saved in the profile folder.
// Returns 'signed-in' (a tab left the sign-in pages), 'closed' (the person closed Chrome or every tab) or 'timeout'.
export async function signInChrome({ profileDir, url, isSignedIn, needsLogin, timeoutMs = 15 * 60_000, pollMs = 1500, settleMs = 3000, spawnImpl = spawn, fetchImpl = fetch, chrome }) {
  mkdirSync(profileDir, { recursive: true });
  const port = await freePort();
  const child = spawnImpl(chrome ?? chromePath(), [...baseArgs(profileDir), `--remote-debugging-port=${port}`, url], { stdio: 'ignore' });
  child.once('error', () => {});
  const exited = new Promise((resolve) => (child.exitCode !== null ? resolve() : child.once('exit', resolve)));
  // If the run is stopped from the dashboard, don't leave this Chrome open: it would lock the profile for the next run.
  const onSignal = () => {
    child.kill('SIGTERM');
    process.exit(143);
  };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
  const pause = (ms) => Promise.race([new Promise((r) => setTimeout(r, ms)), exited]);
  try {
    const deadline = Date.now() + timeoutMs;
    let sawPage = false;
    let sawSignIn = false;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) return 'closed';
      let pages = null;
      try {
        pages = (await (await fetchImpl(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === 'page');
      } catch {
        // Chrome is still starting, or just closed.
      }
      if (pages) {
        const urls = pages.map((p) => p.url).filter((u) => /^https?:/.test(u));
        if (urls.some((u) => needsLogin(u))) sawSignIn = true;
        // Only after the sign-in page has shown, so the search page Chrome opens on isn't mistaken for "signed in".
        if (sawSignIn && urls.some((u) => !needsLogin(u) && isSignedIn(u))) {
          await pause(settleMs); // let the site finish setting its cookies
          return 'signed-in';
        }
        if (pages.length) sawPage = true;
        else if (sawPage) return 'closed';
      }
      await pause(pollMs);
    }
    return 'timeout';
  } finally {
    process.off('SIGTERM', onSignal);
    process.off('SIGINT', onSignal);
    await closeChrome(child, port, exited, fetchImpl);
  }
}

// Asks Chrome to close normally, so it saves the session and the next start isn't a "didn't shut down correctly" one.
async function closeChrome(child, port, exited, fetchImpl) {
  if (child.exitCode !== null) return;
  try {
    const { webSocketDebuggerUrl } = await (await fetchImpl(`http://127.0.0.1:${port}/json/version`)).json();
    const socket = new WebSocket(webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = reject;
    });
    socket.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
  } catch {
    child.kill('SIGTERM');
  }
  const done = await Promise.race([exited.then(() => true), new Promise((r) => setTimeout(() => r(false), 10_000))]);
  if (!done) child.kill('SIGKILL');
}

// Crawl step: starts Chrome on the same profile with a local debugging port and attaches Playwright to it.
// close() shuts Chrome down cleanly so the next run does not see a "didn't shut down correctly" state.
export async function openChrome({ profileDir, headless = false }) {
  const { chromium } = await import('playwright-core');
  mkdirSync(profileDir, { recursive: true });
  const port = await freePort();
  const child = spawn(chromePath(), [...baseArgs(profileDir), `--remote-debugging-port=${port}`, ...(headless ? ['--headless=new'] : []), 'about:blank'], { stdio: 'ignore' });
  child.once('error', () => {});
  try {
    await waitForDevtools(port, child);
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const context = browser.contexts()[0] ?? (await browser.newContext());
    return {
      context,
      async close() {
        try {
          await (await browser.newBrowserCDPSession()).send('Browser.close');
        } catch {
          child.kill();
        }
        await new Promise((resolve) => (child.exitCode !== null ? resolve() : child.once('exit', resolve)));
      },
    };
  } catch (e) {
    child.kill();
    throw e;
  }
}
