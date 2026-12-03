---
id: 20261128-repair-uses-other-box-dates
title: AI repair must not fill a job or school box with another box's saved answer
type: bugfix
status: ready
originator: bug-hunt
created: 2026-11-28
---

# Intent: AI repair must not fill a job or school box with another box's saved answer

## Problem
Found on the Summit Racing Equipment ".NET Web Developer" run (application 497, 2026-11-28 16:42 UTC), which ended
`needs_human` with the Education 1 "From" and "To (Actual or Expected)" boxes empty.

What happened, step by step:
1. The education entry for Marmara University in `experience.json` has no `from` or `to`. The filler correctly left
   both boxes ("Not in experience.json."). This part is right.
2. The AI repair step (`recoverFields`, `smart-filler/src/engine.js:1660-1662`, same code in
   `filler/workday/engine/engine.js`) then looked for a "saved answer" to adapt. It takes the answer bank's match
   (`bankAnswer`) or, failing that, the last filled field whose label ends with the same words. For "From" both give
   `01/2019`, which is the **Compello Analytics job** start date (bank entry `qmw37vxa2xfuz`, q "From"; and the filled
   field "Compello Analytics: From").
3. It sent that to the AI as the university's saved answer (`ai_calls` id 32 and 34: `"question": "From", "original":
   "01/2019"`). The AI proposed `2019`. The safety check refused it only because `2019` is not written the same way as
   `01/2019`. The owner was told the fix "changes your saved answer ("01/2019")", which is not their school date at all.

The filler's own normal-fill rule already says this is wrong (`engine.js:973-974`): *"bank entries such as 'From' or
'I currently work here' are true for one job and wrong for every other box."* The repair step does not follow it.

Why it matters: had the AI answered `01/2019` (or had the bank's "From" been a plain year), the job's start date would
have been put in as the university's start date and the application could go on. That is silently wrong output in a
Tier 2 field (dates and schools).

Reproduction (run from the repo root of a checkout with `smart-filler` dependencies installed):

```js
// repro.mjs
import { bankAnswer } from './smart-filler/src/answers.js';
import { vetRepair } from './smart-filler/src/recovery.js';
const bank = { qmw37vxa2xfuz: { aliases: ['from'], answer: '01/2019', hints: [], id: 'qmw37vxa2xfuz', notAliases: [], options: [], q: 'From', verify: false } };
const schoolFrom = { id: '48', kind: 'date', question: 'From', section: 'My Experience', entry: 'Education 1', required: true, value: '' };
const saved = bankAnswer(schoolFrom, bank);
console.log('original given to the repair for Education 1 "From":', JSON.stringify(saved?.answer));
console.log('vet of AI reply "01/2019":', JSON.stringify(vetRepair({ action: 'fill', target: '48', value: '01/2019' }, schoolFrom, { target: '48', original: saved.answer })));
```

Output:
```
original given to the repair for Education 1 "From": "01/2019"
vet of AI reply "01/2019": {"ok":true,"action":"fill","value":"01/2019"}
```

Database evidence (read-only):
```
sqlite3 "file:data/jobs.db?mode=ro" "select id, request, verdict_reason from ai_calls where application_id=497 and kind='repair'"
32|{"target": "48", "question": "From", "kind": "date", ... "original": "01/2019", ...}|it changes your saved answer ("01/2019")
sqlite3 "file:data/jobs.db?mode=ro" "select question, answer, status, reason from filler_fields where application_id=497 and question like '%From'"
Compello Analytics: From|01/2019|filled|
Marmara University: From||left|Not in experience.json.
```

What should happen: a field inside a job or school box that `experience.json` has no value for gets **no** saved
answer from the bank or from another box. The repair step skips it ("not in experience.json; only you can fill it")
and the run stops for the owner, as it does for "To" today.

## Proposed outcome
Job and school box fields are repaired only from their own `experience.json` entry. With nothing there, repair is
skipped with a plain reason, and the owner's message says the value is missing from experience.json, not that the AI
"changes your saved answer".

## Affected users and systems
Workday runs (smart-filler and the extension's copy in `filler/workday/engine/`). Any site with job or school boxes.

## Constraints
- Touches the AI repair path: no change to `vetRepair`'s rules (AI safety checks) is needed or wanted.
- Keep the two engine copies identical.
- Live Workday test (`npm run test:workday-live`) before the PR, never with `--submit`.

## Out of scope
- Adding the missing school dates (that's the owner's data in `experience.json`).
- How a MM/YYYY saved value is typed into a year-only box (see the bug-hunt report's suspicions).

## Open questions
None.
