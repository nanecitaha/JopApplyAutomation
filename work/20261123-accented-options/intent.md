---
id: 20261123-accented-options
title: Accented letters are dropped when answers are matched, so the extension can pick the wrong school or place
type: bugfix
status: ready
originator: bug-hunt
created: 2026-11-23
---

# Intent: Accented letters are dropped when answers are matched

## Problem
`normalize` in `filler/lib/match.js:33-45` lowercases text and then turns every character that isn't a plain a–z,
0–9 or a little punctuation into a space:

```js
.replace(/[^a-z0-9#+.\s'/-]/g, ' ')
```

So "Málaga" becomes "m laga", "Montréal" "montr al", "São Paulo" "s o paulo", "Boğaziçi" "bo azi i", and "Sí" "s".
A saved answer and an option that differ only in accents no longer look alike, and a different option that shares the
other words can score higher. The extension's filler (`filler/content.js`) then selects that other option and marks
it filled, with no "to verify".

Lists spelled without accents are common (US forms, alphabetical school lists), and so are names written with them
(schools, cities and countries outside the US).

**Steps to reproduce**
1. Save School as "Universidad de Málaga".
2. Fill a form whose School dropdown lists "Universidad de Madrid", "Universidad de Malaga", "Universidad de Sevilla".

**What happens:** "Universidad de Madrid" is selected and marked filled. The reverse (saved without the accent, list
with it) picks Madrid too.
**What should happen:** "Universidad de Malaga" (or "Universidad de Málaga") is selected. An accent never makes a
different option win.

**Quick check of the chooser alone** (from the repo root):

```bash
node -e "globalThis.window=globalThis; require('./filler/lib/match.js'); const M=JAFMatch;
for (const [o,a] of [[['Universidad de Madrid','Universidad de Malaga','Universidad de Sevilla'],'Universidad de Málaga'],[['Universidad de Málaga','Universidad de Madrid'],'Universidad de Malaga'],[['Montréal','Toronto'],'Montreal'],[['São Paulo','Santos'],'Sao Paulo']])
  console.log(JSON.stringify(a),'->',JSON.stringify(o[M.bestOption(o,a,[])] ?? null));"
```

Output on `main` (e34af1f):

```
"Universidad de Málaga" -> "Universidad de Madrid"
"Universidad de Malaga" -> "Universidad de Madrid"
"Montreal" -> null
"Sao Paulo" -> null
```

**Failing test**, through the extension's own fill code on a local page (no site, no server). Saved as
`smart-filler/test/repro-accents.test.js` and run from `smart-filler/` with
`node --test --test-force-exit test/repro-accents.test.js`:

```js
// Bug hunt 2026-11-23: accented letters are dropped when answers and options are compared, so the extension's filler
// (filler/content.js) chooses a different option. Headless Chrome on page.setContent: no site and no server.
// Run from smart-filler/:  node --test --test-force-exit test/repro-accents.test.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { M } from '../src/answers.js';

const file = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const MATCH = file('../../filler/lib/match.js');
const CONTENT = file('../../filler/content.js');
let browser;
before(async () => { browser = await chromium.launch({ headless: true, channel: 'chrome' }); });
after(async () => { await browser?.close(); });

async function pickSchool(saved, options) {
  const bank = M.seedBank().entries;
  bank.school.answer = saved;
  const page = await browser.newPage();
  const stub = `Object.defineProperty(window, 'chrome', { configurable: true, value: { runtime: {
    onMessage: { addListener: (fn) => { window.__jaf = fn; } }, sendMessage: async () => ({}) },
    storage: { local: { get: async () => ({ bank: { entries: ${JSON.stringify(bank)} } }) } } } });`;
  await page.setContent(`<!doctype html><html><body><form><label for="s">School *</label><select id="s" required><option value="">Select...</option>${options.map((o, i) => `<option value="v${i}">${o}</option>`).join('')}</select></form></body></html>`);
  for (const content of [stub, MATCH, CONTENT]) await page.addScriptTag({ content });
  const res = await page.evaluate(() => new Promise((done) => window.__jaf({ type: 'fill', threshold: 0.6, target: 'content' }, {}, done)));
  const chosen = await page.evaluate(() => document.querySelector('#s').selectedOptions[0]?.textContent || null);
  await page.close();
  return { status: res.items[0]?.status, chosen };
}

test('saved "Universidad de Málaga" on a list spelled without accents picks Universidad de Malaga', async () => {
  const r = await pickSchool('Universidad de Málaga', ['Universidad de Madrid', 'Universidad de Malaga', 'Universidad de Sevilla']);
  console.log(JSON.stringify(r));
  assert.equal(r.chosen, 'Universidad de Malaga');
});
test('saved "Universidad de Malaga" on a list spelled with accents picks Universidad de Málaga', async () => {
  const r = await pickSchool('Universidad de Malaga', ['Universidad de Málaga', 'Universidad de Madrid']);
  console.log(JSON.stringify(r));
  assert.equal(r.chosen, 'Universidad de Málaga');
});
```

Output on `main` (e34af1f):

```
{"status":"filled","chosen":"Universidad de Madrid"}
✖ saved "Universidad de Málaga" on a list spelled without accents picks Universidad de Malaga (324.181416ms)
{"status":"filled","chosen":"Universidad de Madrid"}
✖ saved "Universidad de Malaga" on a list spelled with accents picks Universidad de Málaga (89.362291ms)
ℹ tests 2
ℹ pass 0
ℹ fail 2
```

The Workday engine doesn't pick a wrong option here: its `resolveChoice` (`smart-filler/src/recovery.js:145`) says
"no choice says your saved answer" and stops, so the wrong pick is in the extension only. The engine does stop on
"Montreal" against "Montréal", which the fix would also settle.

## Proposed outcome
Matching treats accented and plain letters as the same letter (á = a, ç = c, ğ = g, ü = u, ñ = n, and so on) on both
sides, so "Málaga" equals "Malaga" and no other option can win because of an accent. Text in other scripts (Greek,
Cyrillic, Chinese) is no longer turned into blanks either.

## Affected users and systems
Anyone whose answers or forms have accented names: schools, cities, countries, names. Code: `normalize` in
`filler/lib/match.js`, used by the extension (`filler/content.js`) and by the Workday engine (`smart-filler/src/`).

## Constraints
- The bank's saved aliases are stored normalized. Entries saved before the fix must still match (an alias saved as
  "m laga" will no longer be what the question normalizes to). The spec must say how old aliases keep working.
- Keep `node filler/test-harness/match-tests.js` passing.

## Out of scope
- Translating questions or answers between languages.

## Open questions
- None.
