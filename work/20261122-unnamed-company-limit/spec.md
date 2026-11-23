---
id: 20261122-unnamed-company-limit
risk: medium
areas:
  - server/store.py
---

# Spec: Jobs from companies with no name share one per-company daily limit

## Summary
The per-company daily limit puts every job with no company name in one group. Each unnamed company will count on its
own (by its board), so their jobs are no longer held back by applications to other companies.

## Requirements
1. Applications with no company name count against their job's board, not against one shared empty name.
2. Named companies count exactly as today.

## Design
In `server/store.py`, the key used by `applied_recently`, `next_eligible` and `capped_ready_count` becomes the
lower-cased company name, or the job's board when there is no name. `applied_recently` needs the board, so it joins
`applications.job_url` to `jobs`.

## Acceptance criteria
- AC-1: Both failing tests in `intent.md` pass. Three unnamed jobs from three boards, limit 2, nothing applied today:
  a batch of 3 plans 3 with no notice. After one application each to alpha and beta, gamma's job is offered next.
- AC-2: Two applications today to unnamed board `alpha` hold back a third `alpha` job (the limit still works for one
  unnamed company).
- AC-3: The existing per-company tests in `test_server.py` (`test_per_company_limit` and the rest of the file) still
  pass.

## Real-world check
- Real input to test with: a Lever board whose company name lookup failed (company empty in `jobs`).
- End-to-end check: not needed. No UI change.

## Policies applied
The owner's rule on Auto Submit rules (CLAUDE.md).

## Flagged concerns
- **Auto Submit rules.** The per-company limit is one of them. This changes what it counts, so the owner must agree.

## Risk
Medium: it changes which jobs a batch may take. The change only affects jobs with no company name.

## Out of scope
- Looking up missing company names.
