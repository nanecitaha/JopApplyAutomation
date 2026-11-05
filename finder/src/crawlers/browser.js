import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';

export const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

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

// Sign-in step: a completely normal Chrome window, with no automation attached, because Google refuses to sign in
// to browsers that tools control. The session is saved in the profile folder and reused by crawls.
// Resolves when you close the window.
export function loginChrome({ profileDir, url }) {
  mkdirSync(profileDir, { recursive: true });
  const child = spawn(CHROME_PATH, [...baseArgs(profileDir), url], { stdio: 'ignore' });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
  });
}

// Crawl step: starts Chrome on the same profile with a local debugging port and attaches Playwright to it.
// close() shuts Chrome down cleanly so the next run does not see a "didn't shut down correctly" state.
export async function openChrome({ profileDir, headless = false }) {
  const { chromium } = await import('playwright-core');
  mkdirSync(profileDir, { recursive: true });
  const port = await freePort();
  const child = spawn(CHROME_PATH, [...baseArgs(profileDir), `--remote-debugging-port=${port}`, ...(headless ? ['--headless=new'] : []), 'about:blank'], { stdio: 'ignore' });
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
