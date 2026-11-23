---
id: 20261122-unnamed-company-limit
title: Jobs from companies with no name share one per-company daily limit
type: bugfix
status: ready
originator: bug-hunt
created: 2026-11-22
---

# Intent: Jobs from companies with no name share one per-company daily limit

## Problem
The "applications per company per day" limit (2 by default) groups applications by company name. A job whose company
name couldn't be read has no name, and all such jobs land in one shared group, whichever company they really are
from. After two applications to *any* unnamed companies in 24 hours, every other unnamed company's jobs are held
back. The batch then says "only N job(s) are available" or "held back by the per-company limit", which isn't true.

Jobs can have no company name: the Lever and Ashby feeds don't give one, and `finder/src/companyNames.js` leaves the
board unnamed when its job page can't be read ("A board whose page can't be read stays unnamed … and is tried again
next run"). Jobs added by link or from a search can also come without one. The grouping is in `server/store.py`
`applied_recently`, `next_eligible` and `capped_ready_count` (`(row['company'] or '').lower()`).

**Steps to reproduce**
1. Have three queued jobs from three different unnamed companies (boards alpha, beta and gamma), with nothing applied
   today and the per-company limit at 2.
2. Start a batch of 3.

**What happens:** the batch plans 2 and says "You asked for 3, but only 2 job(s) are available."
**What should happen:** it plans 3. Each company has had no application today.

**Failing test** (put in `server/`, run with `.claude/scripts/run-one-test.sh server/<file>.py`):

```python
import unittest
from test_server import Base, ADMIN, store


def unnamed_job(conn, board, n):
    """A queued job from a board whose company name could not be read (company stays NULL, as companyNames.js leaves it)."""
    url = f'https://jobs.lever.co/{board}/{n}'
    conn.execute("""INSERT INTO jobs (url, ats, board, company, title, region, apply_url, first_seen, last_seen)
                    VALUES (?, 'lever', ?, NULL, 'Senior Software Engineer', 'us', ?, ?, '2026')""", (url, board, url, f'2026-01-{n:02d}'))
    conn.execute("INSERT INTO user_jobs (user_id, url, status, manual_only, added_at, updated_at) VALUES (?, ?, 'New', 0, '2026', '2026')", (ADMIN, url))
    conn.execute("INSERT INTO job_details (url, description) VALUES (?, 'We use C#.')", (url,))
    conn.commit()
    return url


class PerCompanyLimit(Base):
    def test_unnamed_companies_do_not_share_one_limit(self):
        store.set_setting(self.conn, 'per_company_daily_limit', 2)
        for n, board in enumerate(['alpha', 'beta', 'gamma'], 1):
            unnamed_job(self.conn, board, n)
        # Three different companies, nothing applied to today: all three should be available.
        run = store.start_batch(self.conn, 3, 'manual')
        self.assertEqual((run['planned'], run['notice']), (3, None))
```

Output on `main` (5d38830):

```
AssertionError: Tuples differ: (2, 'You asked for 3, but only 2 job(s) are available. Doing 2, then stopping.') != (3, None)
Ran 1 test in 0.020s
FAILED (failures=1)
```

A second check, on the job-by-job picker, with the same helper:

```python
    def test_after_two_unnamed_applications_a_third_company_is_still_offered(self):
        store.set_setting(self.conn, 'per_company_daily_limit', 2)
        urls = [unnamed_job(self.conn, b, n) for n, b in enumerate(['alpha', 'beta', 'gamma'], 1)]
        for url in urls[:2]:
            self.conn.execute("""INSERT INTO applications (user_id, run_id, job_url, apply_url, company, title, mode, status, started_at, submitted_at)
                VALUES (?, NULL, ?, ?, NULL, 't', 'manual', 'applied', ?, ?)""", (ADMIN, url, url, store.now(), store.now()))
            self.conn.execute("UPDATE user_jobs SET status = 'Applied' WHERE url = ?", (url,))
        self.conn.commit()
        job, _ = store.next_eligible(self.conn)
        self.assertIsNotNone(job, 'gamma was held back by applications to alpha and beta')
```

```
AssertionError: unexpectedly None : gamma was held back by applications to alpha and beta
```

## Proposed outcome
Each company counts on its own, named or not. A job with no company name counts against its own board (for example
`lever/gamma`), so the limit still stops a third application to the same unnamed company.

## Affected users and systems
Anyone applying to Lever, Ashby or linked jobs whose company name couldn't be read. `server/store.py` (queue and batch).

## Constraints
- This is an Auto Submit rule (the per-company limit), so the owner must agree to the change.
- The limit must never let more than the set number through for one real company.

## Out of scope
- Finding the missing company names (`companyNames.js`).

## Open questions
- Should an unnamed job count with a named job from the same board once the name is found later the same day? (The
  simplest answer is yes: count by board when there's no name.)
