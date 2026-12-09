---
id: 20261208-armed-forces-state-protected
risk: medium
areas:
  - smart-filler/src/recovery.js
  - filler/workday/engine/recovery.js
---

# Spec: Workday treats "State" as a protected (veteran/identity) question

## Summary
The US State list's "Armed Forces Americas/Europe/Pacific" options make the filler treat State like a veteran
question, so it won't help choose a state. An address question should be ordinary.

## Requirements
1. A State / Province / Region question with the US state list is `ordinary` and not protected.
2. A question whose own text is about the armed forces or veterans stays protected, whatever its options.

## Acceptance criteria
- AC-1: The reproduction in intent.md prints `isProtected: false  classifyQuestion: ordinary`, in both copies of recovery.js.
- AC-2: `{ question: 'Are you a veteran or active member of the United States Armed Forces?', options: ['Yes','No'] }` is still protected and `identity`.
- AC-3: `{ question: 'Veteran status', options: ['I am not a protected veteran', 'I identify as one or more of the classifications of protected veteran'] }` is still protected.
- AC-4: `cd smart-filler && npm test` prints `ℹ fail 0`, and `npm run test:workday-live` prints `ℹ fail 0` (never with `--submit`).

## Real-world check
- Real input: a live Workday posting from `smart-filler/test/live/postings.json` (My Information → State).
- End-to-end check: `npm run test:workday-live` with the bank's State answer set to "CA"; State shows California at Review.

## Policies applied
AI safety checks (CLAUDE.md: don't change them without asking the owner).

## Flagged concerns
- This changes the protected-question check, which is one of the AI safety checks. The owner must approve it before it is built.
- 2026-12-08: the owner accepted AC-4 being unmet. The live run printed `ℹ fail 2`: the Highmark Health job is closed and its account was already needs_human, and Summit Racing stopped on My Experience work-history dates (From; To). State was never asked live. Asked "Accept the Workday fix despite the 2 unrelated live-test failures?", the owner answered: "Yes, accept it" (relayed by the coordinating session).

## Risk
Medium: a mistake here could let the AI choose a veteran or identity answer. AC-2 and AC-3 guard that.

## Out of scope
- Other option lists that happen to contain protected words.
