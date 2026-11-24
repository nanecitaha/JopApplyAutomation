---
id: 20261124-fewer-ai-tests
risk: medium
areas:
  - server/test_server.py
  - server/test_repair.py
  - server/test_real_ai.py
  - CLAUDE.md
---

# Spec: Shrink the fake-AI server tests to 2–3, and add 2–3 tests that use the real AI

## Summary
The roughly 50 server tests that hand the server a made-up AI reply are replaced by 3 general ones. Three new tests
ask the real AI and check that its answers are usable. They run with the other server tests, and their cost counts
against your $5 spending limit. Nothing in the app itself changes.

## Requirements
1. **Fake-AI tests cut to 3.** Every test case in `server/test_server.py` and `server/test_repair.py` that gives the
   server a scripted AI reply (`fake_client`, a `mock.patch` of the AI client, or `self.ask(..., (id, status, answer))`)
   is deleted, except these three general ones, which stay or are written new:
   - **F1, reply cleaned to the form's options:** a choice question gets a messy reply ("seven years" for
     `0-2 / 3-5 / 6+`, and an option that isn't offered). The answer ends as a listed option, or the default.
   - **F2, unsafe reply thrown away:** one reply each with a link that isn't the owner's, markup, and a claim that a
     person wrote it. Each is rejected and never used.
   - **F3, bad reply from the AI service:** a refusal, an empty reply and a cut-off reply each end in a safe result
     (a default, or left for the owner), never a crash.
2. **Tests without the AI are unchanged.** A test that never calls the AI stays as it is. Examples: "AI-check questions
   never reach the AI", option matching, start-date maths, queue order.
3. **Three real-AI tests**, in a new file `server/test_real_ai.py`. Each calls Claude Haiku through the app's own code
   (`server/ai.py`), with a made-up resume and answer bank, never the owner's:
   - **R1, choice question:** "How many years of Python experience do you have?", with options `0-2 / 3-5 / 6+` and a
     resume showing 6 years. The answer is exactly one of the listed options.
   - **R2, free text:** "Why do you want to work here?" for a short made-up posting. The answer is non-empty, within the
     length limit, and passes the server's safety checks (no link, no markup, no claim that a person wrote it).
   - **R3, tech stack:** the app's tech-stack call (`ai.extract_tech_stack`, `server/ai.py:107`) on a short made-up job
     description naming C#, Azure and SQL returns those three.

   The checks are about shape and safety, not exact wording, because real answers vary.
4. **Key and money.** The real-AI tests use the owner's Anthropic API key, read by the test code from the key file in
   `private/` that the README describes. Agents never open that file. Their cost is added to the owner's spending
   record in the real database (`data/jobs.db`, admin user), so it counts against the $5 limit. If the key is missing,
   or the limit is already reached, each real-AI test **fails** with a message saying which. It is not skipped.
5. **They run every time.** `server/test_real_ai.py` is a normal server test file, so the existing loop in `CLAUDE.md`
   (`for f in server/test_*.py; ...`) runs it. `CLAUDE.md` gets one line on what it needs (the key, and room under the
   spending limit) and that it costs money.

## Design
Plain language: delete the scripted-reply tests, keep three that cover the rules most worth keeping, and add one new
file that really calls Claude. The new file uses the app's own AI code, so it tests what a real application would get.

Technical: the deletions are in the two existing test files only. `server/test_real_ai.py` uses `unittest`. It opens a
temporary database for the made-up resume and bank, calls `ai.answer_questions` and `ai.extract_tech_stack` with the
real client, and records the cost with the existing spending code against the real database. No app code changes.

## Acceptance criteria
- AC-1: `server/test_server.py` and `server/test_repair.py` together contain exactly 3 test cases that give the server a
  scripted AI reply (F1, F2, F3), and each passes.
- AC-2: Every test in those two files that doesn't use the AI is still there and passes, with the same name as on `main`.
- AC-3: `server/test_real_ai.py` has the three tests R1–R3. With the key present and room under the limit, all three
  pass with the real AI.
- AC-4: With the API key missing, each real-AI test fails with a message naming the missing key.
- AC-5: After a run, the owner's spending record shows the real-AI tests' cost.
- AC-6: No app code changes: the diff touches only test files and one line of `CLAUDE.md`.
- AC-7: The build PR lists every deleted test by name.

## Real-world check
- Real input to test with: the real Claude Haiku API, through the app's own code.
- End-to-end check: not needed. No UI.
- Live check after merge: every server test run.

## Policies applied
None (there are no policy skills). The rules checked, in `CLAUDE.md`, `README.md` and `docs/`, are listed below.

## Flagged concerns
1. **Rule overridden by your words:** CLAUDE.md's "Never delete, skip or loosen a test". About 45 tests are deleted.
2. **The safety checks lose most of their tests.** The fake-AI tests are where the answer rules are checked: tiers,
   quotes, pay ranges, demographics, the AI checks that the AI itself spots, and more. After this, only F1–F3 cover what
   happens when the AI says something wrong, so a later change could break one of those rules with no test noticing.
   CLAUDE.md asks for your OK before changing the AI safety checks. This item changes their tests, not the checks.
3. **Money and the $5 limit.** Every server test run (by builders, the verifier and the evidence check) costs a few
   cents and counts against the same $5 limit as your real batches. Many runs in one day could leave less for batches,
   and the tests fail once the limit is reached.
4. **Tests write to your real database** (only the spending record) and read the API key file in `private/`.
   CLAUDE.md lets agents read `data/` and keeps `private/` off limits to agents. Here it is the test code that reads
   and writes them, not an agent.
5. **Real answers vary.** R1–R3 check shape and safety only, so they can pass with a weak answer. They can also fail
   when the API is slow or down.
6. **Build order.** `20261124-injection-skip-invent-answers` is changing `server/test_server.py` right now. Build this
   item after that one merges, or the two will clash.

## Risk
Medium. No app code changes, and it's easy to revert. But it removes most of the tests that guard the AI answer rules,
and it spends real money on every server test run.

## Out of scope
- Workday tests (`20261123-workday-real-url-tests` handles them).
- The extension's batch check, the gateway tests, and other items' locked acceptance tests.
- Any change to `server/ai.py` or to the safety checks themselves.
