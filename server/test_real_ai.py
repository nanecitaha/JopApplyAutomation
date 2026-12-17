"""Tests that call the real AI (Claude Haiku) through the app's own code, server/ai.py. Work item 20261124-fewer-ai-tests.

Run from the project folder: .claude/scripts/run-one-test.sh server/test_real_ai.py

These cost real money. They need:
- the owner's Anthropic API key (ANTHROPIC_API_KEY in private/.env, as README.md describes). The test code reads it
  through server.load_private_env() when it runs; nothing here prints it.
- room under the owner's AI spending limit. Each call's cost is added to the owner's spending record (the admin user in
  data/jobs.db), so it counts against the same $5 limit as real batches.
With the key missing or the limit reached, every real-AI test FAILS with a message saying which. It is never skipped.

The resume, answer bank and postings are made up. The owner's own resume and answers are never used, and the questions
and answers go to a temporary database; only the spending record is written to the real one.
"""
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

# The server reads a config file when it is imported. A temporary one keeps the owner's private config out of this.
TMP = tempfile.mkdtemp()
CONFIG = os.path.join(TMP, 'config.json')
with open(CONFIG, 'w') as f:
    json.dump({'template_path': os.path.join(TMP, 'missing.docx'), 'output_dir': os.path.join(TMP, 'resumes'), 'file_name': 'R.docx',
               'backup_resume_path': os.path.join(TMP, 'backup.pdf'), 'db_path': os.path.join(TMP, 'jobs.db'),
               'prompt_path': os.path.join(TMP, 'prompt.md')}, f)
os.environ['JOB_APPLY_CONFIG'] = CONFIG

import ai  # noqa: E402
import server  # noqa: E402
import store  # noqa: E402

KEY_NAME = 'ANTHROPIC_API_KEY'


def main_checkout():
    """The project's main folder. Builders and the verifier run in a git worktree, which has no data/ of its own."""
    try:
        common = subprocess.run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], cwd=store.ROOT,
                                capture_output=True, text=True, timeout=10).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return store.ROOT
    return os.path.dirname(common) if common else store.ROOT


# The owner's real database: only the spending record (ai_usage, users totals, billing) is written to it.
REAL_DB = next((p for p in (os.path.join(store.ROOT, 'data', 'jobs.db'), os.path.join(main_checkout(), 'data', 'jobs.db'))
                if os.path.isfile(p)), os.path.join(store.ROOT, 'data', 'jobs.db'))
# Folders whose private/ key file is read, in order (the last one found wins): this checkout, then the main one, which
# is where the owner keeps the key file. A worktree has no private/ of its own.
KEY_FOLDERS = list(dict.fromkeys([store.ROOT, main_checkout()]))
# The app's own tech-stack prompt (committed, not private).
TECH_PROMPT = os.path.join(store.ROOT, 'prompts', 'jd-keyword-extraction-prompt.md')
TEST_PERSON = '00000000-0000-4000-8000-00000000ea11'
KIND = 'test_real_ai'  # marks the spending rows these tests add to the owner's record

# A made-up applicant: about 6 years of Python (Jan 2019 to Feb 2025), no links, no email.
RESUME = """Sam Example
Software Engineer, Seattle, WA

Experience
Senior Python Developer, Northwind Analytics, Jan 2019 - Feb 2025
- Built Python data pipelines and REST APIs with Django and Flask.
- Wrote PostgreSQL queries and ran services on AWS.

Education
B.S. Computer Science, State University, 2014 - 2018
"""
PYTHON_POSTING = """Contoso Health is hiring a Senior Python Engineer in Seattle.
We build software that helps small clinics book patients and send reminders.
You will design Python services, work with PostgreSQL, and mentor two junior engineers.
We value clear writing, careful testing and kindness to patients and coworkers."""
STACK_POSTING = """Fabrikam Logistics is hiring a Backend Developer.
You will build services in C# that run on Microsoft Azure, and write and tune SQL queries for our order database.
Requirements: 3+ years of C#, hands-on Azure experience (App Service, Functions), and strong SQL skills."""
YEARS_OPTIONS = ['0-2', '3-5', '6+']


def owner_id(conn):
    row = conn.execute("SELECT id FROM users WHERE role = 'admin' ORDER BY created_at LIMIT 1").fetchone()
    return row['id'] if row else None


def owner_spending(conn):
    """The owner's total recorded AI cost and number of AI calls, from the real spending record."""
    row = conn.execute('SELECT COALESCE(SUM(cost_usd), 0) AS total, COUNT(*) AS calls FROM ai_usage WHERE user_id = ?',
                       (conn.uid,)).fetchone()
    return row['total'], row['calls']


class RealAi(unittest.TestCase):
    """R1-R3: the real AI, through the app's own code. Checks are about shape and safety, not exact wording."""

    def setUp(self):
        self.real = None
        self.work_dir = tempfile.mkdtemp()
        # The made-up resume and answer bank live in a temporary database with one made-up person (an admin, so no
        # wallet is needed). Its own spend limit is the default; the owner's real limit is checked in need_key_and_room.
        self.conn = store.connect(os.path.join(self.work_dir, 'jobs.db'))
        self.conn.execute("""INSERT INTO users (id, name, email, role, status, password_hash, key_hash, created_at, folder)
                             VALUES (?, 'Sam Example', 'sam@example.com', 'admin', 'approved', '!', '!', ?, '.')""",
                          (TEST_PERSON, store.now()))
        self.conn.commit()
        self.conn.uid = TEST_PERSON

    def tearDown(self):
        self.conn.close()
        if self.real is not None:
            self.real.close()
        shutil.rmtree(self.work_dir, ignore_errors=True)

    # ---------- what every real-AI test needs first ----------
    def need_key_and_room(self):
        """Fails (never skips) when the key is missing or the owner's spending limit is reached. Spends nothing."""
        # Only the key file counts: a key left in the shell that started the tests is dropped first.
        os.environ.pop(KEY_NAME, None)
        for folder in KEY_FOLDERS:
            with mock.patch.object(server, 'ROOT', folder):
                server.load_private_env()
        if not os.environ.get(KEY_NAME, '').strip():
            self.fail(f'The Anthropic API key is missing: {KEY_NAME} is not set. Add it to private/.env '
                      '(README.md, "private/" files). The real-AI tests need it.')
        if not os.path.isfile(REAL_DB):
            self.fail(f'The owner\'s database {REAL_DB} was not found, so the real-AI tests have no spending record to add to.')
        # Not store.connect: that upgrades the database (store.migrate), which only the owner's own start of Job Apply may do.
        self.real = sqlite3.connect(REAL_DB, timeout=10, factory=store.Connection)
        self.real.row_factory = sqlite3.Row
        self.real.uid = owner_id(self.real)
        if not self.real.uid:
            self.fail(f'No admin user in {REAL_DB}, so the real-AI tests have no spending record to add to.')
        if store.spend_reached(self.real):
            self.fail(f'The AI spending limit is reached, so the real-AI tests cannot run: {store.limit_message(self.real)}')
        self.spending_before = owner_spending(self.real)

    def record_cost(self):
        """Adds this test's AI calls to the owner's real spending record, and checks they show there (AC-5)."""
        calls = self.conn.execute('SELECT purpose, model, input_tokens, output_tokens, cached_tokens, cost_usd FROM ai_usage '
                                  'WHERE user_id = ? ORDER BY id', (TEST_PERSON,)).fetchall()
        self.assertTrue(calls, 'The test made no AI call, so it did not use the real AI.')
        for c in calls:
            store.record_ai_usage(self.real, c['purpose'], c['model'], c['input_tokens'], c['output_tokens'], c['cost_usd'],
                                  kind=KIND, cached_tokens=c['cached_tokens'] or 0)
        self.real.commit()
        cost = sum(c['cost_usd'] for c in calls)
        self.assertGreater(cost, 0, 'A real AI call has a cost above $0.')
        total, count = owner_spending(self.real)
        self.assertEqual(count, self.spending_before[1] + len(calls), 'Each real-AI call is a row in the owner\'s spending record.')
        self.assertAlmostEqual(total, self.spending_before[0] + cost, places=9,
                               msg='The owner\'s spending total grows by exactly what the real-AI tests cost.')
        return cost

    def real_ai(self, call, *args):
        """One call into the app's AI code. The AI being unusable (bad key, service down) is a failure that says so."""
        try:
            return call(*args)
        except ai.AiUnavailable as e:
            self.fail(f'The real AI could not be used: {e}')

    def answer(self, question):
        results = self.real_ai(ai.answer_questions, self.conn, [question], RESUME, PYTHON_POSTING)
        self.record_cost()
        return results[question['id']]

    # ---------- R1-R3 ----------
    def test_r1_a_choice_question_gets_one_of_the_listed_options(self):
        """AC-3 R1: a choice question answered by the real AI ends as exactly one of the listed options."""
        self.need_key_and_room()
        q = {'id': 'q1', 'question': 'How many years of Python experience do you have?', 'kind': 'select', 'options': YEARS_OPTIONS}
        result = self.answer(q)
        self.assertEqual(result['status'], 'answered', result)
        self.assertIn(result.get('source'), ('ai', 'ai_generic'), f'The answer must come from the real AI, not a default: {result}')
        self.assertIn(result['answer'], YEARS_OPTIONS, f'The answer must be exactly one listed option: {result}')

    def test_r2_a_free_text_answer_is_usable_and_safe(self):
        """AC-3 R2: a free-text answer is non-empty, within the length limit, and passes the server's safety checks."""
        self.need_key_and_room()
        q = {'id': 'q2', 'question': 'Why do you want to work here?', 'kind': 'textarea', 'options': []}
        result = self.answer(q)
        self.assertEqual(result['status'], 'answered', result)
        self.assertIn(result.get('source'), ('ai', 'ai_generic'), f'The answer must come from the real AI, not a default: {result}')
        text = result['answer']
        self.assertTrue(text.strip(), 'The answer is not empty.')
        self.assertLessEqual(len(text), ai.LENGTH_LIMITS['textarea'], f'The answer is within the {ai.LENGTH_LIMITS["textarea"]}-character limit.')
        self.assertIsNone(ai.URL_RE.search(text), f'The answer has no link: {text!r}')
        self.assertIsNone(ai.EMAIL_RE.search(text), f'The answer has no email address: {text!r}')
        self.assertIsNone(ai.MARKUP_RE.search(text), f'The answer has no markup or AI talk: {text!r}')
        self.assertIsNone(ai.FALSE_HUMAN_CLAIM.search(text), f'The answer does not claim a person wrote it: {text!r}')
        self.assertEqual(ai.check_answer(q, text, RESUME, PYTHON_POSTING), text, 'The server\'s final safety check passes the answer unchanged.')

    def test_r3_the_tech_stack_names_csharp_azure_and_sql(self):
        """AC-3 R3: the app's tech-stack call on a posting naming C#, Azure and SQL returns those three."""
        self.need_key_and_room()
        keywords = self.real_ai(ai.extract_tech_stack, self.conn, STACK_POSTING, TECH_PROMPT)
        self.record_cost()
        found = [k.lower() for k in keywords]
        for name in ('c#', 'azure', 'sql'):
            self.assertTrue(any(name in k for k in found), f'{name!r} is in the tech stack: {keywords}')


def run_one(name):
    """Runs one RealAi test and returns unittest's result, so a test here can check how it failed."""
    result = unittest.TestResult()
    RealAi(name).run(result)
    return result


R_TESTS = ['test_r1_a_choice_question_gets_one_of_the_listed_options',
           'test_r2_a_free_text_answer_is_usable_and_safe',
           'test_r3_the_tech_stack_names_csharp_azure_and_sql']


def no_ai_call(*args, **kwargs):
    # The paid API: these failure tests must never reach it. Calling it here is itself a test failure.
    raise AssertionError('A real-AI test called the AI although it should have stopped first.')


class RealAiNeeds(unittest.TestCase):
    """AC-4 and the spending limit: without the key, or with no room under the limit, each real-AI test fails and says why.
    These spend nothing: the AI client is replaced by one that fails the test if it is ever called."""

    def test_ac4_with_the_key_missing_each_real_ai_test_fails_naming_the_key(self):
        empty_root = tempfile.mkdtemp()  # a project folder with no private/ key file
        try:
            env = {k: v for k, v in os.environ.items() if k != KEY_NAME}
            with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(sys.modules[__name__], 'KEY_FOLDERS', [empty_root]), \
                    mock.patch.object(ai, 'client_factory', no_ai_call):
                for name in R_TESTS:
                    result = run_one(name)
                    self.assertEqual(result.testsRun, 1, name)
                    self.assertEqual(len(result.skipped), 0, f'{name} must fail, not skip, without the key')
                    self.assertEqual(len(result.errors), 0, f'{name} must fail cleanly, not crash: {result.errors}')
                    self.assertEqual(len(result.failures), 1, f'{name} must fail without the key')
                    message = result.failures[0][1]
                    self.assertIn(KEY_NAME, message, f'{name}: the failure names the missing key')
                    self.assertIn('missing', message.lower(), f'{name}: the failure says the key is missing')
                    self.assertNotIn('called the AI', message, f'{name} must stop before calling the AI')
        finally:
            shutil.rmtree(empty_root, ignore_errors=True)

    def test_ac4_with_the_limit_reached_each_real_ai_test_fails_saying_so(self):
        # A copy of the spending record shape with the owner already at the limit. The owner's real database is not touched.
        global REAL_DB
        work = tempfile.mkdtemp()
        full_db = os.path.join(work, 'jobs.db')
        conn = store.connect(full_db)
        owner = '00000000-0000-4000-8000-0000000000a1'
        conn.execute("""INSERT INTO users (id, name, email, role, status, password_hash, key_hash, created_at, folder)
                        VALUES (?, 'Owner', 'owner@example.com', 'admin', 'approved', '!', '!', ?, '.')""", (owner, store.now()))
        conn.uid = owner
        store.record_ai_usage(conn, 'answers', ai.ONLY_MODEL, 1000, 1000, store.spend_limit(conn) + 0.01)
        conn.commit()
        self.assertTrue(store.spend_reached(conn), 'the test database is set up at the limit')
        expected = store.limit_message(conn)
        conn.close()
        saved = REAL_DB
        try:
            REAL_DB = full_db
            with mock.patch.object(server, 'load_private_env', lambda: os.environ.__setitem__(KEY_NAME, 'present-but-unused')), \
                    mock.patch.dict(os.environ), \
                    mock.patch.object(ai, 'client_factory', no_ai_call):
                for name in R_TESTS:
                    result = run_one(name)
                    self.assertEqual(result.testsRun, 1, name)
                    self.assertEqual(len(result.skipped), 0, f'{name} must fail, not skip, at the limit')
                    self.assertEqual(len(result.errors), 0, f'{name} must fail cleanly, not crash: {result.errors}')
                    self.assertEqual(len(result.failures), 1, f'{name} must fail at the limit')
                    message = result.failures[0][1]
                    self.assertIn('limit', message.lower(), f'{name}: the failure says the limit is reached')
                    self.assertIn(expected, message, f'{name}: the failure gives the app\'s limit message')
                    self.assertNotIn('called the AI', message, f'{name} must stop before calling the AI')
        finally:
            REAL_DB = saved
            shutil.rmtree(work, ignore_errors=True)


if __name__ == '__main__':
    unittest.main()
