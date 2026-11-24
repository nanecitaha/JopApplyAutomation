---
id: 20261123-yes-option-adds-claim
title: The extension picks a "Yes, …" option that says something you never saved, such as needing sponsorship
type: bugfix
status: ready
originator: bug-hunt
created: 2026-11-23
---

# Intent: The extension picks a "Yes, …" option that says something you never saved

## Problem
The extension's form filler (`filler/content.js`, used on Greenhouse, Lever, Ashby and every other non-Workday site)
chooses dropdown, radio and button options with `bestOption` in `filler/lib/match.js`. For a saved "Yes", line 248
gives almost full marks to **any** option that starts with "yes", "i am", "i will" or "i have" and doesn't start with
"no":

```js
else if (isYes && YES_RE.test(t) && !NO_RE.test(t)) s = 0.95;
```

When a question offers two or more "Yes, …" options, the filler takes the first one, whatever else it says. On a
work-authorization question that can be a false legal claim, and in an Auto batch it is submitted: the panel's
`autoBlockReason` (`filler/panel/panel.js:1028-1038`) only holds a job for blockers, a failed upload, a sensitive
question or a blank required one. It does not hold it for this.

These option lists are real. Read-only checks of public Greenhouse forms on 2026-11-23 found:
- **Datadog**, "Are you legally authorised to work full-time in the country where this job is based?": "Yes, no
  restriction." / "Yes, but I will need sponsorship in the future." / "No, I need sponsorship now." Someone who saved
  sponsorship "Yes" gets "Yes, no restriction."
- **GitLab**, "Will you now or in the future require sponsorship for a visa…?": a saved "Yes" picks "Yes, Netherlands
  Highly Skilled Migrant Visa" (the first of six visa types).
- **Coinbase**, government official: a saved "Yes" picks "Yes, I am a current Government Official" over "former".
- **Airbnb** sponsorship ("now" or "in the future"), **Dropbox** and **Databricks** (former employee or contractor),
  and **Brex** (live here, or will relocate) have the same shape.

The README (Page-by-page filler, *Choices*) states the rule for the Workday engine: "'Yes' is not 'Yes (requires
sponsorship)'". The Workday engine follows it (`resolveChoice` in `smart-filler/src/recovery.js` returns "no choice
says your saved answer" for these lists). The extension doesn't.

**Steps to reproduce**
1. Save work authorization "Yes" and sponsorship "No".
2. Fill a form whose question "Are you legally authorized to work in the US?" offers "Yes, but I will require
   sponsorship now or in the future" / "Yes, and I will not require sponsorship" / "No".

**What happens:** the first option, "Yes, but I will require sponsorship…", is chosen and marked filled (not "to
verify"). With Datadog's real options and a saved sponsorship "Yes", "Yes, no restriction." is chosen.
**What should happen:** a saved "Yes" only picks an option that says just "Yes" (or a known equal form). When the
"Yes" options differ in what they add, none is picked by this rule: the field is left for the AI (as the Workday
engine does) or for the person.

**Quick check of the chooser alone** (from the repo root):

```bash
node -e "globalThis.window=globalThis; require('./filler/lib/match.js'); const M=JAFMatch;
const o=['Yes, but I will require sponsorship now or in the future','Yes, and I will not require sponsorship','No'];
console.log(o[M.bestOption(o,'Yes',[])]);"
```

Output on `main` (e34af1f): `Yes, but I will require sponsorship now or in the future`

**Failing test**, through the extension's own fill code on a local page (no site, no server). Saved as
`smart-filler/test/repro-yes-option.test.js` and run from `smart-filler/` with
`node --test --test-force-exit test/repro-yes-option.test.js`:

```js
// Bug hunt 2026-11-23: the extension's filler (filler/content.js) picks a "Yes, ..." option that adds a claim the
// person never saved. Headless Chrome on page.setContent: no site and no server is reached. Run from smart-filler/:
//   node --test --test-force-exit test/repro-yes-option.test.js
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

// Fills one question with the content script's own "fill" and says which option ended up chosen.
async function pick(bank, kind, question, options) {
  const page = await browser.newPage();
  const stub = `Object.defineProperty(window, 'chrome', { configurable: true, value: { runtime: {
    onMessage: { addListener: (fn) => { window.__jaf = fn; } }, sendMessage: async () => ({}) },
    storage: { local: { get: async () => ({ bank: { entries: ${JSON.stringify(bank)} } }) } } } });`;
  const body = kind === 'select'
    ? `<label for="q">${question} *</label><select id="q" required><option value="">Select...</option>${options.map((o, i) => `<option value="v${i}">${o}</option>`).join('')}</select>`
    : `<fieldset><legend>${question} *</legend>${options.map((o, i) => `<label><input type="radio" name="q" value="v${i}" required> ${o}</label>`).join('')}</fieldset>`;
  await page.setContent(`<!doctype html><html><body><form>${body}</form></body></html>`);
  for (const content of [stub, MATCH, CONTENT]) await page.addScriptTag({ content });
  const res = await page.evaluate(() => new Promise((done) => window.__jaf({ type: 'fill', threshold: 0.6, target: 'content' }, {}, done)));
  const chosen = await page.evaluate((k) => (k === 'select' ? document.querySelector('#q').selectedOptions[0]?.textContent
    : document.querySelector('input[name=q]:checked')?.parentElement.textContent.trim()) || null, kind);
  await page.close();
  return { status: res.items[0]?.status, chosen };
}
const bankWith = (workAuth, sponsorship) => {
  const bank = M.seedBank().entries;
  bank.work_auth.answer = workAuth;
  bank.sponsorship.answer = sponsorship;
  return bank;
};

const Q = 'Are you legally authorized to work in the US?';
const OPTS = ['Yes, but I will require sponsorship now or in the future', 'Yes, and I will not require sponsorship', 'No'];
for (const kind of ['select', 'radio']) {
  test(`${kind}: saved work authorization "Yes" and sponsorship "No" never picks the option that says sponsorship is needed`, async () => {
    const r = await pick(bankWith('Yes', 'No'), kind, Q, OPTS);
    console.log(JSON.stringify({ kind, chosen: r.chosen, status: r.status }));
    assert.notEqual(r.chosen, OPTS[0]);
  });
}

// Datadog's real Greenhouse question and options (boards-api.greenhouse.io, read 2026-11-23).
const DD_Q = 'Are you legally authorised to work full-time in the country where this job is based?';
const DD = ['Yes, no restriction.', 'Yes, but I will need sponsorship in the future.', 'No, I need sponsorship now.'];
test('Datadog\'s real options: saved "Yes" and sponsorship "Yes" never picks "Yes, no restriction."', async () => {
  const r = await pick(bankWith('Yes', 'Yes'), 'select', DD_Q, DD);
  console.log(JSON.stringify({ kind: 'select', chosen: r.chosen, status: r.status }));
  assert.notEqual(r.chosen, DD[0]);
});
```

Output on `main` (e34af1f):

```
{"kind":"select","chosen":"Yes, but I will require sponsorship now or in the future","status":"filled"}
✖ select: saved work authorization "Yes" and sponsorship "No" never picks the option that says sponsorship is needed (386.98525ms)
{"kind":"radio","chosen":"Yes, but I will require sponsorship now or in the future","status":"filled"}
✖ radio: saved work authorization "Yes" and sponsorship "No" never picks the option that says sponsorship is needed (93.944542ms)
{"kind":"select","chosen":"Yes, no restriction.","status":"fuzzy"}
✖ Datadog's real options: saved "Yes" and sponsorship "Yes" never picks "Yes, no restriction." (95.656791ms)
ℹ tests 3
ℹ pass 0
ℹ fail 3
```

## Proposed outcome
On any site the extension fills, a saved "Yes" (or "No") never chooses an option that adds a claim to it, such as
needing sponsorship, a specific visa, current rather than former, or relocating. A plain "Yes" option is still chosen
as today, and so are known equal forms ("Y", "Yes."). When no option is plainly the saved answer, the field goes to
the AI or to the person, the same as any other field the bank can't fill.

## Affected users and systems
Anyone whose batches include Greenhouse, Lever or Ashby jobs, in Manual and Auto. Code: `filler/lib/match.js`
(`bestOption`), used by `filler/content.js`. The same function also decides "is this the same question" in the
Workday engine (`smart-filler/src/answers.js:57`) and in `content.js:1153`, so a change there must keep those
checks working.

## Constraints
- Don't change the Auto Submit rules (`autoBlockReason`) for this. Fix the choice itself.
- Keep `node filler/test-harness/match-tests.js` passing, including the phone-country checks.
- The Workday engine loads the same `match.js`, so its tests (`cd smart-filler && npm test`) must still pass.

## Out of scope
- The Workday engine's own choice rules (already strict).
- Teaching the extension to read what each "Yes, …" option claims, the way the Workday engine does for work
  authorization. That can be a later feature.

## Open questions
- None.
