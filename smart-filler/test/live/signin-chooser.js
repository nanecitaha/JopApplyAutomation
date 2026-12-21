// The live, read-only look at Workday's sign-in chooser for work item 20261220-wait-signin-chooser (spec.md, AC-1 and
// the Real-world check). `npm run test:workday-live` (run.js) calls it after its postings and puts the result in the run
// record as `signInChooser`; acceptance-20261220-wait-signin-chooser.test.js then checks that record.
//
// It opens one fixed page, the one in the intent, signed out: a new browser with no profile, no account and no saved
// answers. It types nothing, clicks nothing and applies to nothing. The page is not in postings.json because nothing is
// ever filled there. It takes no address, so it can't be pointed at another page.
// Accenture answered headless Chrome with HTTP 429 and a "Security Check" on 2026-12-20, so the look uses a visible
// Chrome window (owner: "Allow the window", 2026-12-20). If a check shows up anyway, the look records it and stops.
//
// On its own (no account, no AI, no server), writing a record with only this look in it:
//   node test/live/signin-chooser.js <record file>
//   WORKDAY_LIVE_RUN=<record file> node --test test/live/acceptance-20261220-wait-signin-chooser.test.js
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CHOOSER_URL = 'https://accenture.wd103.myworkdayjobs.com/accenturecareers/job/Charlotte-1120-S-Tryon-St-Corp/Full-Stack-Engineer-6362140_14496035/apply/applyManually';
const DRAW_MS = 60_000; // Workday draws the page some seconds after it loads

// What a person sees on the page, read without the engine: the intent's own snippet.
const seen = () => {
  const visible = (e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(e).visibility !== 'hidden'; };
  return {
    visiblePasswordBoxes: [...document.querySelectorAll('input[type="password"]')].filter(visible).length,
    chooserButtons: [...document.querySelectorAll('button')].filter(visible).map((b) => b.innerText.trim()).filter((t) => /^sign in with /i.test(t)),
  };
};

// The engine's own answer: true or false, or why there is none.
async function ask(engine, page) {
  try { return { signedIn: await engine.signedIn(page) }; } catch (e) { return { threw: String(e?.message ?? e).split('\n')[0] }; }
}

export async function lookAtSignInChooser() {
  const out = { url: CHOOSER_URL, at: new Date().toISOString() };
  let browser;
  try {
    const engine = await import('../../src/engine.js');
    if (typeof engine.signedIn !== 'function') return { ...out, check: { missing: true } }; // nothing to ask: no site is opened
    const { chromium } = await import('playwright-core');
    browser = await chromium.launch({ headless: false, channel: 'chrome' });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const answer = await page.goto(CHOOSER_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    if (!answer?.ok()) throw new Error(`the site answered HTTP ${answer?.status()} (429 is its "Security Check")`);
    const end = Date.now() + DRAW_MS;
    do {
      await page.waitForTimeout(1000);
      out.before = await page.evaluate(seen);
    } while (!out.before.chooserButtons.length && Date.now() < end);
    out.check = await ask(engine, page);
    out.after = await page.evaluate(seen); // still the chooser: the answers above were about it
    out.finalUrl = page.url();
  } catch (e) {
    out.error = String(e?.message ?? e).split('\n')[0];
  } finally {
    await browser?.close().catch(() => {});
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: node test/live/signin-chooser.js <record file>');
    process.exit(2);
  }
  const signInChooser = await lookAtSignInChooser();
  writeFileSync(file, `${JSON.stringify({ signInChooser }, null, 2)}\n`);
  console.log(JSON.stringify(signInChooser, null, 2));
}
