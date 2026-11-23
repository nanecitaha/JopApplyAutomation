"""Acceptance tests for 20261122-unnamed-company-limit: jobs from companies with no name share one per-company limit.

Run from the project folder: .claude/scripts/run-one-test.sh server/test_acceptance_20261122_unnamed_company_limit.py
(the same as: server/venv/bin/python -m unittest discover -s server -p test_acceptance_20261122_unnamed_company_limit.py)

The jobs are stored the way the finder stores a Lever posting whose company name couldn't be read: ats 'lever', the
board slug in `board`, and company NULL (finder/src/adapters.js gives Lever and Ashby jobs `company: null`, and
finder/src/companyNames.js leaves it NULL when the board's job page can't be read). The application rows carry the
job's company, NULL here, as store.next_in_batch writes them.

Nothing is faked: the real store, the real server routes (through Flask's test client) and a real SQLite database in a
temp folder, set up by test_server.Base. Nothing is sent to any job site.
"""
import unittest

from test_server import ADMIN, Base, add_job, store


def lever_job(conn, board, n, company=None, status='New'):
    """A queued Lever job, stored as the finder stores it. company=None is a board whose company name couldn't be read.
    n is also its place in the queue (the dashboard's Custom order), so jobs are applied to in the order they're added."""
    posting = f'{n:08x}-5f1e-4c3a-9b2d-{n:012x}'
    url = f'https://jobs.lever.co/{board}/{posting}'
    conn.execute("""INSERT INTO jobs (url, ats, board, posting_id, company, title, region, apply_url, first_seen, last_seen)
                    VALUES (?, 'lever', ?, ?, ?, 'Senior Software Engineer', 'us', ?, ?, '2026')""",
                 (url, board, posting, company, url + '/apply', f'2026-01-{n:02d}'))
    conn.execute("""INSERT INTO user_jobs (user_id, url, status, manual_only, queue_position, added_at, updated_at)
                    VALUES (?, ?, ?, 0, ?, '2026', '2026')""", (ADMIN, url, status, n))
    conn.execute("INSERT INTO job_details (url, description) VALUES (?, 'We use C#.')", (url,))
    conn.commit()
    return url


def unnamed_job(conn, board, n):
    """A queued job from a board whose company name could not be read (company stays NULL, as companyNames.js leaves it)."""
    return lever_job(conn, board, n)


def applied_today(conn, url, company):
    """An application to this job that was sent just now (it counts toward today's limits), and the job marked Applied."""
    conn.execute("""INSERT INTO applications (user_id, run_id, job_url, apply_url, company, title, mode, status, started_at, submitted_at)
                    VALUES (?, NULL, ?, ?, ?, 'Senior Software Engineer', 'manual', 'applied', ?, ?)""",
                 (ADMIN, url, url, company, store.now(), store.now()))
    conn.execute("UPDATE user_jobs SET status = 'Applied' WHERE user_id = ? AND url = ?", (ADMIN, url))
    conn.commit()


def status_of(conn, url):
    return conn.execute('SELECT status FROM user_jobs WHERE user_id = ? AND url = ?', (ADMIN, url)).fetchone()['status']


class AC1UnnamedCompaniesCountOnTheirOwn(Base):
    """AC-1: both failing tests in intent.md pass."""

    def test_ac1_a_batch_of_3_from_3_unnamed_companies_plans_3(self):
        # intent.md, failing test 1 (the steps to reproduce).
        store.set_setting(self.conn, 'per_company_daily_limit', 2)
        for n, board in enumerate(['alpha', 'beta', 'gamma'], 1):
            unnamed_job(self.conn, board, n)
        # Three different companies, nothing applied to today: all three should be available.
        run = store.start_batch(self.conn, 3, 'manual')
        self.assertEqual((run['planned'], run['notice']), (3, None))

    def test_ac1_after_alpha_and_beta_gamma_is_still_offered(self):
        # intent.md, failing test 2 (the job-by-job picker).
        store.set_setting(self.conn, 'per_company_daily_limit', 2)
        urls = [unnamed_job(self.conn, b, n) for n, b in enumerate(['alpha', 'beta', 'gamma'], 1)]
        for url in urls[:2]:
            applied_today(self.conn, url, None)
        job, _ = store.next_eligible(self.conn)
        self.assertIsNotNone(job, 'gamma was held back by applications to alpha and beta')
        self.assertEqual(job['url'], urls[2])


class AC2TheLimitStillHoldsOneUnnamedCompany(Base):
    """AC-2: two applications today to unnamed board alpha hold back a third alpha job."""

    def test_ac2_two_alpha_applications_hold_back_a_third_alpha_job(self):
        store.set_setting(self.conn, 'per_company_daily_limit', 2)
        alpha1 = unnamed_job(self.conn, 'alpha', 1)
        alpha2 = unnamed_job(self.conn, 'alpha', 2)
        applied_today(self.conn, alpha1, None)
        applied_today(self.conn, alpha2, None)
        alpha3 = unnamed_job(self.conn, 'alpha', 3)  # first in the queue, but alpha has had its 2 today
        gamma = unnamed_job(self.conn, 'gamma', 4)
        job, _ = store.next_eligible(self.conn)
        self.assertIsNotNone(job, 'gamma was held back by the two applications to alpha')
        self.assertEqual(job['url'], gamma, 'the third alpha job was offered although alpha had 2 applications today')
        run = store.start_batch(self.conn, 2, 'manual')
        self.assertTrue(run['ok'], run)
        self.assertEqual((run['planned'], run['notice']), (1, 'You asked for 2, but only 1 job(s) are available. Doing 1, then stopping.'))
        self.assertEqual(status_of(self.conn, alpha3), 'New')

    def test_ac2_a_real_batch_skips_the_third_alpha_job_and_then_says_it_is_held_back(self):
        # The whole flow through the server's batch routes, as the side panel drives it in Manual mode.
        store.set_setting(self.conn, 'per_company_daily_limit', 2)
        alpha1, alpha2, alpha3 = (unnamed_job(self.conn, 'alpha', n) for n in (1, 2, 3))
        gamma = unnamed_job(self.conn, 'gamma', 4)
        start = self.web.post('/batch/start', json={'count': 4, 'mode': 'manual'}).get_json()
        self.assertTrue(start['ok'], start)
        # alpha may take 2 and gamma 1: the third alpha job is not counted as available.
        self.assertEqual((start['planned'], start['available']), (3, 3), start)
        offered = []
        for _ in range(3):
            job = self.web.post('/batch/next', json={'runId': start['runId']}).get_json()
            self.assertFalse(job['done'], job)
            offered.append(job['jobUrl'])
            self.web.post(f"/applications/{job['applicationId']}/finish", json={'outcome': 'applied', 'answers': []})
        self.assertEqual(offered, [alpha1, alpha2, gamma])
        self.assertTrue(self.web.post('/batch/next', json={'runId': start['runId']}).get_json()['done'])
        self.assertEqual(status_of(self.conn, alpha3), 'New')
        again = self.web.post('/batch/start', json={'count': 1, 'mode': 'manual'}).get_json()
        self.assertFalse(again['ok'], again)
        self.assertIn('held back by the per-company limit', again['message'])


class AC3NamedCompaniesCountAsToday(Base):
    """AC-3 (requirement 2): a named company still counts by its name, whichever board its jobs are on.

    The existing per-company tests in test_server.py are the main proof of AC-3. They give every company its own
    board, so they would not notice a fix that counted named companies by board; this test does.
    """

    def test_ac3_a_named_company_on_two_boards_still_shares_one_limit(self):
        store.set_setting(self.conn, 'per_company_daily_limit', 2)
        # Acme was applied to twice today on its Greenhouse board.
        for n in (1, 2):
            applied_today(self.conn, add_job(self.conn, n, company='Acme', status='Applied'), 'Acme')
        # And an unnamed company was applied to twice today.
        for n in (3, 4):
            applied_today(self.conn, unnamed_job(self.conn, 'alpha', n), None)
        # Queued: an Acme job on its Lever board (the name was found), first in the queue, then an unnamed company.
        acme_on_lever = lever_job(self.conn, 'acmecorp', 5, company='Acme')
        gamma = unnamed_job(self.conn, 'gamma', 6)
        job, _ = store.next_eligible(self.conn)
        self.assertIsNotNone(job, 'gamma was held back by the two applications to unnamed alpha')
        self.assertEqual(job['url'], gamma, 'Acme was offered a third time today because its job is on another board')
        run = store.start_batch(self.conn, 2, 'manual')
        self.assertTrue(run['ok'], run)
        self.assertEqual(run['planned'], 1, run)
        self.assertEqual(status_of(self.conn, acme_on_lever), 'New')


if __name__ == '__main__':
    unittest.main()
