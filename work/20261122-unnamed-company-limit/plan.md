---
id: 20261122-unnamed-company-limit
---

# Plan: Jobs from companies with no name share one per-company daily limit

## Approach
Today the "applications per company per day" limit sorts applications into groups by company name, and every job
with no name falls into one shared empty-name group. After this change, a job with no company name is counted under
its own board instead (for example `lever/gamma`), so two unnamed companies never share a count. Named companies are
counted exactly as before, by their lower-cased name.

Technically: one small helper in `server/store.py` decides the group ("key") for a job or application. The three
places that group by company (`applied_recently`, `next_eligible`, `capped_ready_count`) all use it. Applications
don't store the board, so `applied_recently` looks it up by joining `applications.job_url` to `jobs.url`, and the
queue query (`queue_stats`) also selects `j.board`.

## Interface
- `store.company_key(company, ats, board) -> str`: the group the per-company limit counts by. The lower-cased company
  name when there is one (`'Acme'` → `'acme'`, exactly as today); otherwise `f'{ats}/{board}'`, e.g. `'lever/gamma'`.
  A board is identified by ATS plus board slug, as in the `boards` table's primary key `(ats, board)`.
- `store.applied_recently(conn) -> (total, per_company)`: unchanged shape. `per_company` is now keyed by
  `company_key`, so named companies keep their lower-cased name (`per_company['acme']`) and unnamed ones appear as
  `per_company['lever/alpha']`.
- `store.next_eligible(conn)` and `store.capped_ready_count(conn, stats)`: unchanged signatures; they group ready jobs
  by `company_key(row['company'], row['ats'], row['board'])`.
- `store.queue_stats(conn)['ready']` rows gain a `board` column.

## Size budget
- Files to change: 1 code file (`server/store.py`), plus the acceptance test file the test-writer adds
  (`server/test_acceptance_20261122_unnamed_company_limit.py`) and this work item's docs.
- Lines added/removed in `server/store.py`: ~15.
- New libraries: none (`collections.Counter` is in Python's standard library).

## Steps (in order)
1. `server/store.py`: add `company_key(company, ats, board)` next to `applied_recently`.
2. `server/store.py` `applied_recently`: select each submitted application in the last 24 hours with its own
   `company` and its job's `ats` and `board` (`LEFT JOIN jobs j ON j.url = a.job_url`), and count them by
   `company_key`. The total stays the number of those applications.
3. `server/store.py` `queue_stats`: add `j.board` to the SELECT.
4. `server/store.py` `next_eligible` and `capped_ready_count`: replace `(row['company'] or '').lower()` with
   `company_key(row['company'], row['ats'], row['board'])`.

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `server/test_acceptance_20261122_unnamed_company_limit.py` (the two tests from `intent.md`: batch of 3 plans 3; gamma offered after alpha and beta) |
| AC-2 | same file: two applications today to unnamed `lever/alpha` hold back a third `alpha` job |
| AC-3 | `server/test_server.py` run on its own (`test_per_company_limit` and the rest), compared with main's baseline |

## Risks
- Riskiest step: step 2, the join in `applied_recently`. This count feeds an Auto Submit rule. If the join dropped
  rows, the limit would let too many through. It's a LEFT JOIN, so every application still counts. An application
  whose job row is missing would get the key `None/None`, a group no real job matches; that can't happen today because
  every application is created from a queued job row (`next_in_batch` in `store.py`).
- What could break: `applied_recently(conn)[1]['acme']` in `test_server.py` relies on named keys staying the
  lower-cased name. They do.
- The total in `applied_recently` (used by the daily total limit) must not change. It stays the count of submitted
  applications in the last 24 hours.
- Known gap, not made worse: if a board's name is found later the same day, its earlier unnamed applications count
  under `lever/<board>` and later ones under the found name. Today the earlier ones count under the shared empty name,
  so they don't meet the found name either. The spec's requirement 1 says applications with no name count against
  their board, so this plan follows that.

## Options considered and rejected
- Key by board slug alone (`gamma`), as the spec's wording could read: rejected because a board is identified by ATS
  plus slug in this database (`boards` primary key), and `lever/gamma` is the intent's own example. A bare slug could
  also coincide with an unrelated company's name.
- Fall back to the job's current company name for unnamed applications (`COALESCE(a.company, j.company)`): rejected
  because spec requirement 1 says applications with no name count against their board, and it adds behaviour no
  criterion asks for.
- Group in SQL (`CASE … LOWER(company) …`): rejected because SQLite's `LOWER` only lower-cases ASCII, while today's
  Python `.lower()` handles every letter; named companies must count exactly as today.

## Rollback
Revert the PR on GitHub. Nothing is stored differently, so no data needs undoing.

## Divergences
None. The build followed the steps in order.

Size against budget (`git diff --shortstat origin/main...HEAD`): `server/store.py` budget ~15 lines, actual
12 added and 6 removed. The whole branch is 4 files, 254 added and 6 removed: the 145-line acceptance test file,
this plan and `verification.md`.

## Progress
- 2026-11-23 07:18 Plan committed. Baseline `server/test_server.py` on main 8acccf6: 3 failures, all in `test_server.Answers` (pre-existing, listed in CLAUDE.md)
- 2026-11-23 07:24 Failing tests committed (b9060eb): 5 tests in `server/test_acceptance_20261122_unnamed_company_limit.py`, all 5 fail on the bug. Fix mode on.
- 2026-11-23 07:26 Fix committed (0bc68a7): `company_key` in `server/store.py`. Acceptance file: Ran 5 tests OK. Each server test file run on its own: only failures are the 4 that also fail on clean main 8acccf6 (3 in `test_server.Answers`, 1 in `test_multi_user_migrate`). `syntax-check.sh` exit 0.
- 2026-11-23 07:28 Verify round 1: PASS
- 2026-11-23 07:28 Simplifier: no changes. Acceptance file re-run: Ran 5 tests OK. `evidence-check.sh` exit 0 ("all evidence holds up").
- 2026-11-23 07:28 Closed out: divergences and size filled in, intent status done.
- 2026-11-23 07:29 PR opened: https://github.com/nanecitaha/JopApplyAutomation/pull/8
