---
id: 20261124-fewer-ai-tests
title: Shrink the fake-AI server tests to 2–3, and add 2–3 tests that use the real AI
type: chore
status: ready
originator: owner
created: 2026-11-24
---

# Intent: Shrink the fake-AI server tests to 2–3, and add 2–3 tests that use the real AI

## Problem
About 50 server tests (most in `server/test_server.py`, plus `server/test_repair.py`) use a fake AI: the test writes
the AI's reply itself (`fake_client`, `server/test_server.py:50`) and checks how the server handles it. No test anywhere
uses the real AI. The owner wants far fewer fake-AI tests, and some tests that call Claude for real.

The owner's words (chat, 2026-11-24): "remove all fake ai, tests should use real ai", then, after seeing what the
fake-AI tests check: "shorten these to generic 2-3 tests and add 2-3 real ai tests".

## Proposed outcome
1. The server's fake-AI tests are replaced by 2–3 general ones that cover the safety checks on an AI reply.
2. 2–3 new tests call the real AI (Claude Haiku, as the app does) and check the answers are usable.
3. The real-AI tests run in every normal server test run and count against the owner's existing $5 spending limit.
4. Tests that don't use the AI at all are unchanged.

## Affected users and systems
`server/test_server.py`, `server/test_repair.py`, and a new real-AI test file. The builder, the verifier and the
evidence check, which run these tests.

## Constraints
- No change to the app's code: only tests change.
- The real-AI tests use the owner's Anthropic API key from the key file in `private/` that the README describes. The
  test code reads it when it runs; agents never open it.
- Workday tests are handled by `20261123-workday-real-url-tests`, not here.

## Out of scope
- Workday tests (smart-filler, filler/workday).
- The extension's batch check (`filler/test-harness/e2e-batch.js`).
- Acceptance tests locked for other work items.

## Open questions
None. Budget (same $5 limit) and timing (every normal run) were decided by the owner in chat.
