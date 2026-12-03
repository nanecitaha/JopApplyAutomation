---
id: 20261203-one-workday-engine-copy
title: Keep one copy of the Workday filler code
type: chore
status: ready        # draft → ready (the spec PR sets this) → done (the build PR sets this) | parked
originator: owner
created: 2026-12-03
---

# Intent: Keep one copy of the Workday filler code

## Problem
The owner asked (2026-12-03): "why two? get rid of the old one if we don't need both."

The code that fills Workday applications, and the code that makes job-site accounts, is kept twice:
- the original, in `smart-filler/src/` (`engine.js`, `page.js`, `recovery.js`, `audit.js`, `answers.js`, `agent.js`)
  and `accounts/src/` (`signup.js`, `passwords.js`), used by the server's filler (`smart-filler/src/cli.js`);
- a copy inside the Chrome extension, in `filler/workday/engine/` and `filler/workday/accounts/`, used by Smart Filler.

A script, `filler/workday/sync-engine.mjs`, makes the copy. Someone has to remember to run it after every change.
The copy exists because a Chrome extension can only load files from inside its own folder. A test
(`smart-filler/test/workday-plain.test.js`) fails when the copy and the original differ, so drift is caught, but only
after the fact, and every Workday change has to touch two places. The script's own comment points to a test file
(`extension-workday.test.js`) that no longer exists.

## Proposed outcome
There is one real copy of each of these eight files. A change to the Workday filler or the account creator is made
once and is used by both the server's filler and Smart Filler. The copy script is gone, and the docs no longer tell
anyone to run it. The server's filler, Smart Filler, and the account creator behave exactly as they do today.

## Affected users and systems
- The owner: nothing visible changes. Workday filling and account making work as before, from the dashboard and from
  Smart Filler.
- Builders: Workday changes are made in one place.
- Parts touched: `smart-filler/`, `accounts/`, `filler/workday/`, the server tests that read the engine's file by its
  path, and the docs that mention the copy.

## Constraints
- No change in behaviour: this is a move, not a rewrite.
- Smart Filler stays plain JavaScript with no build step, and still loads only files inside its own folder.
- Don't build this until work item `20261203-wait-for-human` is merged: both edit `smart-filler/src/engine.js` and
  `filler/workday/engine/`.
- Workday changes need `cd smart-filler && npm run test:workday-live` (never `--submit`). No mock Workday tests.

## Out of scope
- Any change to how Workday forms are filled, to answers, to AI checks, or to the account creator's behaviour.
- The other copy script, `sync-finder.mjs`, which copies dashboard code.

## Open questions
- Which folder keeps the real files? A Chrome extension can't reach outside its folder, but Node can, so the likely
  answer is the extension's folder (`filler/workday/`).
- Some locked tests name the old file paths. Changing only those paths is needed; the owner decides whether that's
  allowed.
