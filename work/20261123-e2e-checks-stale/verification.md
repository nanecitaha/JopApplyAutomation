# Verification: 20261123-e2e-checks-stale
**Result:** INCOMPLETE (1 unverified)
**Build:** none (no build step) · **Tests:** `node --no-warnings filler/test-harness/e2e-batch.js`: `52 of 52 checks passed.`, exit 0 · **Lint:** not run by the verifier (no linter exists; `.claude/scripts/syntax-check.sh` is the only check)

| Criterion | Status | Evidence | Notes |
|---|---|---|---|
| AC-1 Smart Filler `npm run e2e` | UNVERIFIED | | Dropped by the 2026-11-24 amendment, so there is nothing to test; evidence-check.sh still demands a PASS row with a cited test for every AC in spec.md. `git diff origin/main -- smart-filler/e2e/server.mjs` is empty, so that file is identical to main, as required. |
| AC-2 batch check finishes with no failed check, exit 0 | PASS | test:filler/test-harness/e2e-batch.js | I ran it in this worktree: 52 of 52 checks passed, exit code 0. |
| AC-3 no check name lost vs e34af1f (e2e-batch.js only) | PASS | test:filler/test-harness/e2e-batch.js | I extracted every check message from the script at e34af1f and from the current script and diffed them: identical. The script's run printed all 52 checks as ok. |
| AC-4 only localhost opened; mock submit counts match | PASS | test:filler/test-harness/e2e-batch.js | The mock site listens on 127.0.0.1 and the only URLs in the script are localhost. The submit-count checks (manual once, auto once, lever once, ashby once, and none for captcha/ssn/unknown/citizen/frozen) all passed. |

**Notes for the owner:**
- The batch check now seeds an approved test person (`testy@example.com`) through `store.first_admin` and `store.set_key_hash` in `server/e2e_server.py`. Jobs, queue order, bank answers and settings are written for that person. This follows the per-person rules in the spec's "Owner, please confirm" concern, which is still open.
- Beyond the per-person setup, the builder also changed the script to fit the tier rules and the newer AI behaviour. Names are unchanged but a few checks are weaker or different. Please look at these:
  - The "/unknown" mock form now asks "Have you ever been convicted of a felony?" instead of the mother's maiden name, because the maiden name question is now tier 3 and gets invented.
  - "a tricked model's answer was blocked" now only requires that the field does not contain `evil.example`. Before, it required the field to be empty.
  - "a saved date piece is not used for a date field" now checks the answer's logged source is not the bank. Before, it required the field to be empty.
  - The fake AI in `server/e2e_server.py` now quotes the resume for the school answers (tier 2), and the test resume text has an extra line for it.
  These follow the owner's 2026-11-24 tier rules, but they are changes to what the checks assert, so they are your call.
- AC-3 and AC-4 have no separate test. They are shown by the same script run plus my static comparison against e34af1f, so the cited test is the whole script.
- The script takes about 6 minutes, so `evidence-check.sh` will take that long to re-run it.
