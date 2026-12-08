---
id: 20261208-autosave-overwrites-bank
title: Auto-save on Submit overwrites a saved answer with the filler's own wrong pick
type: bugfix
status: ready
originator: bug-hunt
created: 2026-12-08
---

# Intent: Auto-save on Submit overwrites a saved answer with the filler's own wrong pick

## Problem
When you click Next or Submit, the extension saves what is on the page into the answer bank. For a field it filled
from an exact bank match, it saves the page value even when the filler itself chose a **different** option than the
saved answer. It also counts that fill as `filled` (not `fuzzy`), so nothing marks it for review.

That is how the owner's State answer changed from "CA" to "Cà Mau" on 2026-12-06 08:35 UTC (the database backups
before that date say "CA"; the bank entry's `updatedAt` is 9 seconds before application 769's answer log). Since then
every Workday application has stopped at My Information → State.

Steps to reproduce: a page with a State select (Alabama, California, Cà Mau, Cao Bằng), a fake `chrome` object whose
bank has `state` = "CA", the real `filler/lib/match.js` and `filler/content.js`, run `fill`, then click Submit.
Script (Playwright from `filler/node_modules`):
```js
// repro-save.mjs — node repro-save.mjs <path to filler with node_modules> "$PWD/filler"
import { createRequire } from 'module';
const require = createRequire(process.argv[2] + '/');
const { chromium } = require('playwright');
const ext = process.argv[3];
const b = await chromium.launch({ headless: true });
const p = await b.newPage();
await p.setContent(`<form><label for="st">State</label><select id="st"><option value="">Select</option><option>Alabama</option><option>California</option><option>Cà Mau</option><option>Cao Bằng</option></select><button type="button">Submit</button></form>`);
await p.evaluate(() => {
  window.sent = []; let listener;
  const bank = { entries: { state: { id: 'state', q: 'State', aliases: ['state'], notAliases: [], answer: 'CA', hints: [], verify: false } } };
  window.chrome = { storage: { local: { get: async () => ({ bank }), set: async () => {} } },
    runtime: { sendMessage: (m) => { window.sent.push(m); return Promise.resolve(); }, onMessage: { addListener: (f) => { listener = f; } } } };
  window.callContent = (msg) => new Promise((res) => listener({ target: 'content', ...msg }, {}, res));
});
await p.addScriptTag({ path: ext + '/lib/match.js' });
await p.addScriptTag({ path: ext + '/content.js' });
const r = await p.evaluate(() => window.callContent({ type: 'fill', threshold: 0.6 }));
console.log('fill result:', JSON.stringify(r.items.map(i => ({ q: i.question, status: i.status, saved: i.answer }))));
console.log('page now shows:', await p.$eval('#st', s => s.value));
await p.click('button');
await p.waitForTimeout(200);
console.log('sent to the answer bank on Submit:', JSON.stringify(await p.evaluate(() => window.sent.filter(m => m.type === 'saveItems').map(m => m.items.map(i => ({ question: i.question, answer: i.answer, entryId: i.entryId }))))));
await b.close();
```
Output:
```
fill result: [{"q":"State","status":"filled","saved":"CA"}]
page now shows: Cà Mau
sent to the answer bank on Submit: [[{"question":"State","answer":"Cà Mau","entryId":"state"}]]
```
What should happen: the bank keeps "CA". A value the filler chose itself (not the saved answer's own words) is never
written back over the saved answer; only a value **you** changed on the page is saved.

## Proposed outcome
Auto-save (and the panel's Save) never replace a saved answer with an option the filler picked on its own. A fill
where the chosen option is not the saved answer is shown as needing a look, not as a plain "filled".

## Affected users and systems
Extension filler on every non-Workday site; the shared answer bank that Workday runs also read.

## Constraints
The rule "every invented answer … is never saved to the answer bank without the owner's approval" (CLAUDE.md) is the
behaviour to restore. Changing what you type on the page must still be learned.

## Out of scope
Fixing why "CA" picked "Cà Mau" (20261208-ca-picks-ca-mau). Repairing the owner's bank entry.

## Open questions
None.
