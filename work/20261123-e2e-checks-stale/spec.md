---
id: 20261123-e2e-checks-stale
risk: low
areas:
  - smart-filler/e2e/server.mjs
  - filler/test-harness/e2e-batch.js
  - server/e2e_server.py
---

# Spec: Both end-to-end checks broke when the data became per-person

## Summary
The two end-to-end scripts still set up the database the way it was before each person got their own data, so the
server refuses them and their setup fails. They will add an approved test person, use that person's key, and write
job state per person, so both pass again and test what they tested before.

## Requirements
1. Each script adds one approved test person to its throwaway database (through `server/store.py`'s own functions
   where one exists, such as the one that makes a new install's admin), and gives the server that person's key.
2. Job status and queue order are written for that person (`user_jobs`), as the app does.
3. Bank entries and settings the scripts seed belong to that person.
4. Every existing check stays, with the same meaning.

## Design
Seed the person before the first request, using the store's functions rather than raw SQL where possible, so the
next schema change breaks less. Change only the setup and the direct database reads in the two scripts (and
`server/e2e_server.py` if the key or person has to be set there).

## Acceptance criteria
These two scripts are named here as the tests that change (a chore: no locked test is edited).
- AC-1: `cd smart-filler && npm run e2e` ends with `All checks passed.` and exit code 0. Its checks still include
  "it stopped at Review without submitting", "an Auto batch job was submitted and confirmed", "it was sent exactly
  once" and "the live database was not touched" (or its no-database variant).
- AC-2: `node --no-warnings filler/test-harness/e2e-batch.js` finishes with no failed check and exit code 0.
- AC-3: Neither script's list of check names loses a check compared with `main` (e34af1f).
- AC-4: Neither script opens anything but localhost, and the mock sites' submit counts match what each check expects.

## Real-world check
- Real input to test with: the mock sites the scripts already use.
- End-to-end check: these scripts are the end-to-end check.

## Policies applied
CLAUDE.md: never submit to a real site while testing; never loosen a test.

## Flagged concerns
- **Owner, please confirm** that the per-person rules are the intended behaviour these scripts should follow: the
  server accepts only an approved person's key, and each person's job status and queue place are their own (commit
  687df3f, 2026-11-15). If not, this becomes a bug fix to the server instead.

## Risk
Low: test scripts only. No app code changes.

## Out of scope
- Running these scripts in CI.

## Amendment 2026-11-24: the Smart Filler half is dropped (owner's rule: no mock Workday tests)
`20261123-workday-real-url-tests` (Amendment 3, merged in PR #37) deletes every mock Workday test, including the Workday
part of `smart-filler/e2e/server.mjs` (`npm run e2e`). So this item fixes **only the extension's batch check**,
`filler/test-harness/e2e-batch.js`, whose mock forms are not Workday.
- **AC-1: dropped.** Don't fix `smart-filler/e2e/server.mjs`. If the builder's branch already changed it (commit
  `54c1daa`), leave that file as it is on `main`.
- **AC-2: unchanged.**
- **AC-3 and AC-4: apply to `filler/test-harness/e2e-batch.js` only.**
- `areas`: `smart-filler/e2e/` is no longer touched.
