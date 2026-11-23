"""The several-people migration, on made-up databases in a temp folder only."""
import os
import sqlite3
import tempfile
import unittest

from server import multi_user_migrate as mm

ADMIN = '00000000-0000-4000-8000-000000000001'


def one_person_db(path):
    conn = sqlite3.connect(path)
    conn.executescript(mm.sql('schema-v1.sql'))
    t = '2026-11-01T00:00:00.000Z'
    for i, status in enumerate(['New', 'ReadyToApply', 'Applied']):
        conn.execute('INSERT INTO jobs (url, ats, board, title, first_seen, last_seen, status, manual_only, queue_position, source, search_url) '
                     'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', (f'https://jobs.example/{i}', 'workday', 'acme', f'Job {i}', t, t, status, i % 2, 1024.0 * i, 'search', 'https://search.example'))
    conn.execute('INSERT INTO job_details (url, description) VALUES (?, ?)', ('https://jobs.example/0', 'Test job'))
    conn.execute('INSERT INTO saved_searches (label, url, max_jobs, created_at) VALUES (?, ?, ?, ?)', ('Test', 'https://search.example', 50, t))
    conn.execute('INSERT INTO settings (key, value) VALUES (?, ?)', ('daily_limit', '10'))
    conn.execute('INSERT INTO application_runs (mode, requested, planned, started_at) VALUES (?, ?, ?, ?)', ('manual', 1, 1, t))
    conn.execute('INSERT INTO applications (run_id, job_url, status, started_at) VALUES (1, ?, ?, ?)', ('https://jobs.example/2', 'applied', t))
    conn.execute('INSERT INTO application_answers (application_id, question, source, created_at) VALUES (1, ?, ?, ?)', ('First Name', 'bank_exact', t))
    conn.execute('INSERT INTO answer_bank (id, q, answer, data, updated_at) VALUES (?, ?, ?, ?, ?)', ('first_name', 'First name', 'Test', '{}', t))
    conn.execute('INSERT INTO resumes (job_url, source, created_at) VALUES (?, ?, ?)', ('https://jobs.example/2', 'tailored', t))
    conn.execute('INSERT INTO ai_usage (purpose, model, input_tokens, output_tokens, cost_usd, created_at) VALUES (?, ?, ?, ?, ?, ?)', ('tailor', 'claude-haiku-5-5', 100, 50, 0.001, t))
    conn.execute('INSERT INTO ai_answers (job_url, question_key, context_key, status, created_at) VALUES (?, ?, ?, ?, ?)', ('https://jobs.example/2', 'q', 'c', 'answered', t))
    conn.execute('INSERT INTO accounts (site_key, email, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', ('acme.example', 'test@example.com', 'created', t, t))
    conn.execute('INSERT INTO queue_orders (id, name, created_at) VALUES (1, ?, ?)', ('Saved', t))
    conn.execute('INSERT INTO queue_order_items (order_id, url, position) VALUES (1, ?, 1)', ('https://jobs.example/0',))
    conn.commit()
    conn.close()


class Migration(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.db = os.path.join(self.dir.name, 'jobs.db')
        one_person_db(self.db)

    def tearDown(self):
        self.dir.cleanup()

    def run_it(self, **kw):
        return mm.migrate(self.db, 'Test Admin', 'admin@example.com', admin_id=ADMIN, **kw)

    def test_every_row_kept_and_given_to_the_admin(self):
        before = sqlite3.connect(self.db)
        counts = mm.counts(before)
        state = before.execute('SELECT url, status, manual_only, queue_position, source, search_url FROM jobs ORDER BY url').fetchall()
        before.close()
        _, backup, _ = self.run_it()
        conn = sqlite3.connect(self.db)
        self.assertEqual(mm.counts(conn), counts)
        self.assertEqual(conn.execute('SELECT url, status, manual_only, queue_position, source, search_url FROM user_jobs ORDER BY url').fetchall(), state)
        for t in mm.OWNED:
            self.assertEqual(conn.execute(f'SELECT COUNT(*) FROM {t} WHERE user_id IS NOT ?', (ADMIN,)).fetchone()[0], 0, t)
        self.assertNotIn('status', mm.columns(conn, 'jobs'))
        self.assertEqual(conn.execute("SELECT role, status FROM users WHERE id = ?", (ADMIN,)).fetchone(), ('admin', 'approved'))
        self.assertEqual(conn.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")}
        self.assertEqual(len(tables), 37)  # with user_boards, extension_requests (docs/phase-2-extension.md), onboarding_drafts, _setup, _resume, field_recipes
        conn.close()
        # The backup is the database as it was.
        old = sqlite3.connect(backup)
        self.assertEqual(mm.counts(old), counts)
        self.assertIn('status', mm.columns(old, 'jobs'))
        old.close()

    def test_new_ids_follow_the_old_ones(self):
        self.run_it()
        conn = sqlite3.connect(self.db)
        conn.execute('INSERT INTO applications (user_id, job_url, status, started_at) VALUES (?, ?, ?, ?)', (ADMIN, 'https://jobs.example/0', 'in_progress', 'now'))
        self.assertEqual(conn.execute('SELECT MAX(id) FROM applications').fetchone()[0], 2)
        conn.close()

    def test_a_row_without_an_owner_is_refused_afterwards(self):
        self.run_it()
        conn = sqlite3.connect(self.db)
        with self.assertRaises(sqlite3.IntegrityError):
            conn.execute('INSERT INTO settings (key, value) VALUES (?, ?)', ('x', '1'))
        conn.close()

    def test_runs_once(self):
        self.run_it()
        with self.assertRaises(SystemExit) as e:
            self.run_it()
        self.assertIn('already', str(e.exception))

    def test_a_failure_changes_nothing(self):
        real = mm.counts
        calls = []

        def broken(conn):
            calls.append(1)
            got = real(conn)
            if len(calls) == 4:  # the count after the change
                got['jobs'] += 1
            return got
        mm.counts = broken
        try:
            with self.assertRaises(RuntimeError):
                self.run_it()
        finally:
            mm.counts = real
        conn = sqlite3.connect(self.db)
        self.assertIn('status', mm.columns(conn, 'jobs'))
        self.assertNotIn('user_id', mm.columns(conn, 'settings'))
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM sqlite_master WHERE name = 'users'").fetchone()[0], 0)
        conn.close()

    def test_refused_while_the_app_runs(self):
        real = mm.app_running
        mm.app_running = lambda path: True
        try:
            with self.assertRaises(SystemExit) as e:
                self.run_it()
        finally:
            mm.app_running = real
        self.assertIn('running', str(e.exception))
        conn = sqlite3.connect(self.db)
        self.assertIn('status', mm.columns(conn, 'jobs'))
        conn.close()
        self.assertEqual([f for f in os.listdir(self.dir.name) if 'before-multi-user' in f], [])

    def test_a_migrated_database_has_the_same_shape_as_a_new_one(self):
        self.run_it()
        fresh = sqlite3.connect(':memory:')
        fresh.executescript(mm.sql('schema.sql'))
        fresh.executescript(mm.sql('users.sql'))
        conn = sqlite3.connect(self.db)

        def shape(c):
            tables = sorted(r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"))
            return {t: [tuple(r)[1:] for r in c.execute(f'PRAGMA table_info({t})')] for t in tables}

        def keys(c, t):
            return sorted(tuple(r)[1:] for r in c.execute(f'PRAGMA index_list({t})') if r[3] != 'c') +                 sorted(tuple(r)[2:] for r in c.execute(f'PRAGMA foreign_key_list({t})'))
        self.assertEqual(shape(conn), shape(fresh))
        for t in shape(fresh):
            self.assertEqual(keys(conn, t), keys(fresh, t), t)
        indexes = lambda c: sorted(r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL"))
        self.assertEqual(indexes(conn), indexes(fresh))
        conn.close()
        fresh.close()


if __name__ == '__main__':
    unittest.main()
