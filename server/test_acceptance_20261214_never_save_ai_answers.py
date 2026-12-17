"""Acceptance tests for 20261214-never-save-ai-answers (server side and the rule files).

Run: .claude/scripts/run-one-test.sh server/test_acceptance_20261214_never_save_ai_answers.py

Real code under test: the server's own routes (/ai/answer, /bank/upsert), the database
start-up (store.connect) on database files in a temp folder, and the three rule files. Faked, because a test can't reach
them: the paid Anthropic API (ai.call_model) and the text of the owner's resume PDF (ai.read_resume_text).
The owner's data/ and private/ are never opened. AC-5 on the real database is the builder's check; here it runs on a
made-up database with the same numbers of entries.
"""
import json
import os
import re
import shutil
import sqlite3
import tempfile
import unittest
from unittest import mock

TMP = tempfile.mkdtemp()
CONFIG = os.path.join(TMP, 'config.json')
with open(CONFIG, 'w') as f:
    json.dump({'template_path': os.path.join(TMP, 'missing.docx'), 'output_dir': os.path.join(TMP, 'resumes'), 'file_name': 'R.docx',
               'backup_resume_path': os.path.join(TMP, 'backup.pdf'), 'db_path': os.path.join(TMP, 'jobs.db'),
               'prompt_path': os.path.join(TMP, 'prompt.md'), 'answer_style_path': os.path.join(TMP, 'style.md'),
               'cover_letter_path': os.path.join(TMP, 'cover.pdf'), 'experience_path': os.path.join(TMP, 'experience.json')}, f)
os.environ['JOB_APPLY_CONFIG'] = CONFIG
os.environ['JOB_APPLY_KEY'] = 'test-key'

import access_key  # noqa: E402
import ai  # noqa: E402
import server  # noqa: E402
import store  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
ADMIN = '00000000-0000-4000-8000-0000000000a1'
OTHER = '00000000-0000-4000-8000-0000000000b2'
RESUME = 'Testy. C#, .NET, Azure. https://linkedin.com/in/example'
JOB = 'https://job-boards.greenhouse.io/acme/jobs/1'


def tearDownModule():
    shutil.rmtree(TMP, ignore_errors=True)


def add_person(conn, uid, role):
    conn.execute("""INSERT INTO users (id, name, email, role, status, password_hash, key_hash, created_at, folder)
                    VALUES (?, 'Test Person', ?, ?, 'approved', '!', ?, '2026-01-01T00:00:00Z', ?)""",
                 (uid, f'{uid}@example.com', role, access_key.fingerprint('test-key' if role == 'admin' else 'other-key'),
                  '.' if role == 'admin' else f'data/users/{uid}'))


def add_entry(conn, uid, entry_id, q, answer, **more):
    data = {'id': entry_id, 'q': q, 'aliases': [q.lower()], 'answer': answer, **more}
    conn.execute('INSERT INTO answer_bank (user_id, id, q, answer, data, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
                 (uid, entry_id, q, answer, json.dumps(data), '2026-12-01T00:00:00Z'))


def bank_rows(conn):
    return [tuple(r) for r in conn.execute('SELECT user_id, id, q, answer, data, updated_at FROM answer_bank ORDER BY user_id, id')]


# ---------- AC-1 ----------
def radio(i, question, options=('Yes', 'No')):
    return {'id': i, 'question': question, 'kind': 'radio', 'options': list(options)}


class Ac1AiAnswersAreNeverSaved(unittest.TestCase):
    def setUp(self):
        for suffix in ('', '-wal', '-shm'):
            if os.path.exists(os.path.join(TMP, 'jobs.db') + suffix):
                os.remove(os.path.join(TMP, 'jobs.db') + suffix)
        self.conn = store.connect(os.path.join(TMP, 'jobs.db'))
        add_person(self.conn, ADMIN, 'admin')
        add_entry(self.conn, ADMIN, 'mine', 'Preferred shift', 'Day')
        self.conn.execute("""INSERT INTO jobs (url, ats, board, company, title, region, apply_url, first_seen, last_seen)
                             VALUES (?, 'greenhouse', 'acme', 'Acme', 'Software Engineer', 'us', ?, '2026-01-01', '2026')""", (JOB, JOB))
        self.conn.execute("INSERT INTO user_jobs (user_id, url, status, manual_only, added_at, updated_at) VALUES (?, ?, 'New', 0, '2026', '2026')",
                          (ADMIN, JOB))
        self.conn.execute("INSERT INTO job_details (url, description) VALUES (?, 'We use C#.')", (JOB,))
        self.conn.commit()
        self.conn.uid = ADMIN
        self.web = server.app.test_client()
        self.web.environ_base['HTTP_X_JOB_APPLY_KEY'] = 'test-key'

    def tearDown(self):
        self.conn.close()

    def answer(self, question, replies):
        """Asks the server one question. The stand-in AI gives each reply in turn (None: it doesn't know)."""
        def text(answer):
            return json.dumps({'answers': [{'id': question['id'], 'status': 'answered' if answer else 'unknown', 'answer': answer or '', 'reason': 'test'}]})
        with mock.patch.object(ai, 'call_model', side_effect=[text(r) for r in replies]), \
                mock.patch.object(ai, 'read_resume_text', return_value=RESUME):
            body = self.web.post('/ai/answer', json={'url': JOB, 'questions': [question]}).get_json()
        self.assertTrue(body['ok'], body)
        return body['answers'][question['id']]

    def check_source(self, source, question, replies):
        before = bank_rows(self.conn)
        result = self.answer(question, replies)
        # The AI still answers, and says where the answer came from.
        self.assertEqual((result['status'], result['answer'], result['source']), ('answered', 'Yes', source), result)
        self.assertEqual(bank_rows(self.conn), before, f'an answer with source {source} was saved to the answer bank')

    def test_ac1_ai_answer_is_not_saved(self):
        self.check_source('ai', radio('1', 'Willing to work weekends?'), ['Yes'])

    def test_ac1_ai_generic_answer_is_not_saved(self):
        self.check_source('ai_generic', radio('1', 'Comfortable working in an open office?'), [None, 'Yes'])

    def test_ac1_default_answer_is_not_saved(self):
        self.check_source('default', radio('1', 'Do you enjoy team lunches?'), [None, None])

    def test_ac1_old_extension_copy_cannot_bring_ai_entries_back(self):
        # The extension keeps its own copy of the bank and can send all of it back, the removed entries included.
        before = bank_rows(self.conn)
        r = self.web.post('/bank/upsert', json={'entries': [
            {'id': 'auto_1', 'q': 'Willing to travel?', 'aliases': ['willing to travel'], 'answer': 'Yes', 'auto': True, 'source': 'ai'},
            {'id': 'reviewed_7', 'q': 'Night shift?', 'aliases': ['night shift'], 'answer': 'Yes'},
            {'id': 'typed', 'q': 'Favourite editor?', 'aliases': ['favourite editor'], 'answer': 'Vim'}]})
        self.assertEqual(r.status_code, 200)
        after = bank_rows(self.conn)
        self.assertEqual([x for x in after if x[1] != 'typed'], before)
        self.assertEqual([x[3] for x in after if x[1] == 'typed'], ['Vim'], "the person's own entry must still be saved")


# ---------- AC-4 and AC-5 ----------
class OldDatabase(unittest.TestCase):
    """A database from before this change. It's made from the schema files, not store.connect, so it has never been
    cleaned, like the owner's."""

    def setUp(self):
        self.dir = tempfile.mkdtemp(dir=TMP)
        self.path = os.path.join(self.dir, 'jobs.db')
        conn = sqlite3.connect(self.path)
        for name in ('schema.sql', 'users.sql'):
            with open(os.path.join(ROOT, 'db', name), encoding='utf-8') as f:
                conn.executescript(f.read())
        add_person(conn, ADMIN, 'admin')
        add_person(conn, OTHER, 'user')
        self.fill(conn)
        conn.commit()
        conn.close()

    def start(self):
        """What a server start does to the database; returns every bank row afterwards."""
        conn = store.connect(self.path)
        try:
            return bank_rows(conn)
        finally:
            conn.close()

    def raw(self, work):
        conn = sqlite3.connect(self.path)
        try:
            result = work(conn)
            conn.commit()
            return result
        finally:
            conn.close()


class Ac4Cleanup(OldDatabase):
    def fill(self, conn):
        for uid in (ADMIN, OTHER):
            add_entry(conn, uid, 'auto_abc', 'Weekends?', 'Yes', auto=True, source='ai')
            add_entry(conn, uid, 'q_marked', 'Travel?', 'Yes', auto=True, source='default')  # any id, if marked auto
            add_entry(conn, uid, 'reviewed_12', 'Night shift?', 'Yes')
            add_entry(conn, uid, 'reviewed_13', 'Overtime?', 'No', auto=False)
            add_entry(conn, uid, 'first_name', 'First name', 'Testy')
            add_entry(conn, uid, 'auto_kept', 'Open office?', 'Yes', auto=False, source='ai')  # not marked auto any more
            add_entry(conn, uid, 'reviewedby', 'Reviewed by?', 'Me')  # only looks like reviewed_
            add_entry(conn, uid, 'qwords', 'Is it "auto": true?', 'reviewed_ "auto": true')

    def test_ac4_start_removes_only_the_ai_entries_for_every_person(self):
        before = self.raw(bank_rows)
        kept = [r for r in before if r[1] in ('first_name', 'auto_kept', 'reviewedby', 'qwords')]
        self.assertEqual((len(before), len(kept)), (16, 8))
        self.assertEqual(self.start(), kept)

    def test_ac4_second_start_removes_nothing_more(self):
        first = self.start()
        self.assertEqual([r for r in first if r[1].startswith('reviewed_')], [], 'the first start removes them')
        self.raw(lambda c: add_entry(c, ADMIN, 'reviewed_99', 'Added later?', 'Mine'))
        expected = self.raw(bank_rows)
        self.assertEqual(self.start(), expected)
        self.assertIn('reviewed_99', [r[1] for r in expected])


class Ac5OwnersNumbers(OldDatabase):
    def fill(self, conn):
        for n in range(151):
            add_entry(conn, ADMIN, f'auto_{n}', f'AI question {n}?', 'Yes', auto=True, source='ai')
        for n in range(268):
            add_entry(conn, ADMIN, f'reviewed_{n}', f'Approved question {n}?', 'Yes')
        for n in range(299):
            add_entry(conn, ADMIN, f'q{n}', f'My question {n}?', f'Mine {n}')

    def test_ac5_718_entries_become_299(self):
        self.assertEqual(len(self.raw(bank_rows)), 718)
        self.assertEqual(len(self.start()), 299)
        left = self.raw(lambda c: c.execute("""SELECT COUNT(*) FROM answer_bank
            WHERE json_extract(data,'$.auto')=1 OR id LIKE 'reviewed_%'""").fetchone()[0])
        self.assertEqual(left, 0)


# ---------- AC-8 ----------
class Ac8RuleFiles(unittest.TestCase):
    FILES = ('CLAUDE.md', 'README.md', 'docs/no-stop-filler.md')
    # Wording of the old rules. A sentence saying the list is gone is fine.
    OLD_RULES = re.compile(r'review list|AI answers to review|unapproved|approve or correct AI answers|until it.s approved'
                           r'|without the owner.s approval|answers go into the answer bank automatically'
                           r'|is saved to the applicant.s answer bank', re.I)
    GONE = re.compile(r'\b(removed|no longer|there is no|there.s no|replaced|used to)\b', re.I)

    def read(self, name):
        with open(os.path.join(ROOT, name), encoding='utf-8') as f:
            return f.read()

    def test_ac8_no_rule_mentions_approval_or_saving_ai_answers(self):
        for name in self.FILES:
            with self.subTest(file=name):
                sentences = re.split(r'(?<=[.:;])\s+|\n', self.read(name))
                found = [s[:200] for s in sentences if self.OLD_RULES.search(s) and not self.GONE.search(s)]
                self.assertEqual(found, [])

    def test_ac8_claude_md_tier_rule_says_never_saved(self):
        rule = next(line for line in self.read('CLAUDE.md').splitlines() if 'Answers by tier' in line)
        self.assertRegex(rule, r'(?i)never saved to the answer bank(?!\s+(without|unless|until))')


if __name__ == '__main__':
    unittest.main()
