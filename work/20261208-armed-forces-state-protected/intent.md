---
id: 20261208-armed-forces-state-protected
title: Workday treats "State" as a protected (veteran/identity) question
type: bugfix
status: ready
originator: bug-hunt
created: 2026-12-08
---

# Intent: Workday treats "State" as a protected (veteran/identity) question

## Problem
Workday's US State list contains "Armed Forces Americas", "Armed Forces Europe" and "Armed Forces Pacific". The
protected-question check (`isProtected` and `classifyQuestion` in `smart-filler/src/recovery.js`, copied in
`filler/workday/engine/recovery.js`) reads the question **and its options**, finds "armed forces", and treats State
like a veteran question. So when the saved answer isn't word for word in the list, the filler does not use the
ordinary "pick the option that means the same" step; it uses the narrow identity path and stops with
*"no offered choice means your saved answer"* — the message the owner saw. The database has 4 State fields with this
list left or failed.

Reproduce (from the repo root):
```js
// repro-protected.mjs — node repro-protected.mjs "$PWD"
const { isProtected, classifyQuestion } = await import(process.argv[2] + '/smart-filler/src/recovery.js');
const field = { question: 'State', options: ['Alabama', 'Alaska', 'American Samoa', 'Arizona', 'Arkansas', 'Armed Forces Americas', 'Armed Forces Europe', 'Armed Forces Pacific', 'California'] };
console.log('isProtected:', isProtected(field), ' classifyQuestion:', classifyQuestion(field));
```
Output:
```
isProtected: true  classifyQuestion: identity
```
What should happen: `isProtected: false  classifyQuestion: ordinary`. A State question is an ordinary address
question; with a saved answer "CA" it should get "California" through the ordinary same-meaning step.

## Proposed outcome
An address question (State, Province, Region) is not protected just because a list option mentions the armed forces.

## Affected users and systems
Workday filler (smart-filler and the extension's Workday engine), My Information → Address.

## Constraints
This touches the AI safety checks: the owner must approve the change (CLAUDE.md). Veteran questions whose question
text mentions the armed forces must stay protected.

## Out of scope
The wrong saved answer itself (the owner corrects it; 20261208-autosave-overwrites-bank stops it recurring).

## Open questions
Should options count at all for the protected check, or only for address questions? The spec picks the narrow fix.
