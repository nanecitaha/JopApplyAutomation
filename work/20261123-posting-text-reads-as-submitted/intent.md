---
id: 20261123-posting-text-reads-as-submitted
title: A Workday job whose posting text mentions a submitted application is recorded as Applied without applying
type: bugfix
status: parked
originator: bug-hunt
created: 2026-11-23
---

# Intent: A Workday posting that mentions a submitted application is recorded as Applied

## Problem
The Workday engine decides the site has confirmed an application by looking for words like "application has been
submitted" or "thank you for applying" anywhere on a page with no form fields (`smart-filler/src/engine.js:23` and
`:1998`):

```js
export const DONE = /application (was |has been )?(submitted|received)|thank you for (applying|your application)|we.ve received your application/i;
...
if (DONE.test(state.body) && !state.fields.length) return result('submitted', 'The site confirmed the application.');
```

That check runs on every page, starting with the job posting itself, before Apply is pressed. A real Workday job page
has no form fields (NVIDIA's, read on 2026-11-23: `fields: []`). So a posting whose description says, for example,
"Once your application has been submitted, a recruiter will review it" ends the run at once as **submitted**. The
extension (`filler/panel/panel.js:824`, and `:843` for the server-started filler) turns that into **Applied**, and the
server records it as sent (`server/store.py:580-589`: `submitted_at` set, job status `Applied`). The job is never
offered again, and nothing was filled or sent.

How often: none of 51 public Workday postings read on 2026-11-23 (NVIDIA, Salesforce, Capital One, Adobe) had these
words in their description, so it is rare. But when it happens it is silent: the run says "The site confirmed the
application."

**Steps to reproduce**
1. A Workday job page with no fields whose text includes "Once your application has been submitted, …".
2. Fill it (Manual or Auto).

**What happens:** after about a second the run ends with status `submitted`, "The site confirmed the application.",
0 pages filled, nothing sent to the site.
**What should happen:** the run goes on to Apply and the application, as for any other posting. Only a page reached
after Submit (or a page that is clearly a confirmation, not the posting) counts as confirmed.

**Failing test** (mock Workday site on localhost; nothing is submitted). Saved as
`smart-filler/test/repro-posting-done.test.js` and run from `smart-filler/` with
`node --test --test-force-exit test/repro-posting-done.test.js`:

```js
// Bug hunt 2026-11-23: a Workday job posting whose text says what happens after you apply is reported as "submitted"
// before anything is filled. Mock Workday site on localhost; nothing is submitted. Run from smart-filler/:
//   node --test --test-force-exit test/repro-posting-done.test.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { M } from '../src/answers.js';
import { fillApplication } from '../src/engine.js';
import { startMock } from '../mock/mock-workday.js';

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

// The mock's job page without its header language picker (a real Workday posting, such as NVIDIA's, has no fields on
// its job page), plus one line of posting text.
async function runOn(extra) {
  const mock = await startMock();
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    await page.route('**/job', async (route) => {
      const res = await route.fetch();
      const html = (await res.text()).replace(/<header>[\s\S]*?<\/header>/, '').replace('<p>Remote, United States</p>', `<p>Remote, United States</p>${extra}`);
      await route.fulfill({ response: res, body: html });
    });
    const r = await fillApplication(page, { url: `${mock.base}/job`, bank: M.seedBank().entries, submit: false, log: () => {} });
    return { status: r.status, reason: r.reason, pagesFilled: r.pages.length, stepsSentToSite: mock.log.steps.filter(Boolean).length, submitsToSite: mock.log.submitted };
  } finally {
    await ctx.close();
    mock.server.close();
  }
}

test('control: a plain posting goes on to the application', async () => {
  const r = await runOn('');
  console.log(JSON.stringify(r));
  assert.notEqual(r.status, 'submitted');
});
test('a posting that says "Once your application has been submitted, ..." is not reported as submitted', async () => {
  const r = await runOn('<p>Once your application has been submitted, a recruiter will review it within two weeks.</p>');
  console.log(JSON.stringify(r));
  assert.notEqual(r.status, 'submitted');
});
```

Output on `main` (e34af1f), with the first reason shortened:

```
{"status":"needs_human","reason":"My Information: required field(s) left for you: …","pagesFilled":1,"stepsSentToSite":0,"submitsToSite":0}
✔ control: a plain posting goes on to the application
{"status":"submitted","reason":"The site confirmed the application.","pagesFilled":0,"stepsSentToSite":0,"submitsToSite":0}
✖ a posting that says "Once your application has been submitted, ..." is not reported as submitted (1072.912625ms)
ℹ tests 2
ℹ pass 1
ℹ fail 1
```

(The test removes the mock's header language picker, because the mock job page has one and a real NVIDIA one has no
fields. With the picker, the engine sees a field and goes on, which is why the mock never showed this.)

The extension's Manual-batch watcher has the same words (`SUBMITTED_TEXT`, `filler/panel/panel.js:704`) but only runs
after Review, so it isn't part of this bug.

## Proposed outcome
A posting is never taken for a confirmation. "Submitted" is reported only when Submit was clicked in this run, or the
page is a confirmation page reached after the application started (not the job posting).

## Affected users and systems
Anyone with Workday jobs in a batch, Manual or Auto. Code: `smart-filler/src/engine.js` (`fillRun`), synced into
`filler/workday/engine/engine.js` with `node filler/workday/sync-engine.mjs`.

## Constraints
- **Touches what counts as "Applied" (Rules for Auto Submit: "`Applied` means a confirmation was seen").** The spec
  must flag it. The fix makes that rule stricter, never looser.
- Keep the existing case where a run opens straight onto a real confirmation page after the application was sent
  (for example, a rerun after Submit), if a test covers it.

## Out of scope
- Changing the confirmation words themselves.

## Open questions
- None.
