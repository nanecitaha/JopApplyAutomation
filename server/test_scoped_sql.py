"""Every database command in the app that reads or writes a person's own table names the person (docs/multi-user.md,
"Keeping people apart"). It reads the code itself: every string in it that is SQL touching one of those tables must say
user_id, or /* every person */ for the few fix-ups that run for everyone, each row against its own person's rows."""
import os
import re
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Tables whose rows belong to one person. queue_order_items is reached through queue_orders, which belongs to one.
PER_PERSON = ['saved_searches', 'settings', 'application_runs', 'applications', 'application_answers', 'answer_bank',
              'resumes', 'ai_usage', 'ai_answers', 'accounts', 'queue_orders', 'user_jobs', 'user_sign_ins',
              'user_activity', 'user_devices', 'user_files', 'search_runs', 'billing', 'filler_fields', 'ai_calls', 'wallet_credits', 'onboarding', 'onboarding_answers', 'messages',
              'user_boards', 'extension_requests', 'onboarding_drafts', 'onboarding_setup', 'onboarding_resume']
USES = re.compile(r'\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+(' + '|'.join(PER_PERSON) + r')\b', re.I)
NAMED = re.compile(r'\buser_id\b|/\*\s*every person\s*\*/', re.I)
# Each person's own state for a posting moved from jobs to user_jobs: a command on jobs naming one of these columns
# (bare, not another table's like a.status) is reading or writing the old place.
JOBS = re.compile(r'\b(?:FROM|JOIN|UPDATE|INTO)\s+jobs\b', re.I)
MOVED = re.compile(r'(?<![.\w])(status|manual_only|queue_position|search_url)\b|\bj\.(status|manual_only|queue_position|source|search_url)\b')

# Where the app's code is. Tests make their own rows, and the schema files define the tables.
FOLDERS = ['server', 'finder/src', 'accounts/src', 'smart-filler/src', 'gateway', 'db']
SKIP_FILES = {'db/schema.sql', 'db/users.sql', 'db/schema-v1.sql', 'db/multi-user-migrate.sql', 'server/multi_user_migrate.py'}
SKIP = re.compile(r'(^|/)(test_[^/]*|[^/]*\.test\.[a-z]+|node_modules/.*)$')

STRINGS = re.compile(r'"""(.*?)"""|\'\'\'(.*?)\'\'\'|`((?:\\.|[^`\\])*)`|"((?:\\.|[^"\\\n])*)"|\'((?:\\.|[^\'\\\n])*)\'', re.S)


def code_files():
    for folder in FOLDERS:
        for base, dirs, names in os.walk(os.path.join(ROOT, folder)):
            dirs[:] = [d for d in dirs if d not in ('node_modules', '__pycache__', 'venv', '.venv')]
            for name in names:
                rel = os.path.relpath(os.path.join(base, name), ROOT).replace(os.sep, '/')
                if rel.endswith(('.py', '.js', '.mjs', '.sql')) and rel not in SKIP_FILES and not SKIP.search(rel):
                    yield rel


def statements(rel, text):
    """The SQL in a file: each string literal in code, each statement in a .sql file."""
    if rel.endswith('.sql'):
        text = re.sub(r'--[^\n]*', '', text)
        yield from (s for s in text.split(';') if s.strip())
        return
    for m in STRINGS.finditer(text):
        yield next(g for g in m.groups() if g is not None)


def unnamed():
    found = []
    for rel in code_files():
        with open(os.path.join(ROOT, rel), encoding='utf-8') as f:
            text = f.read()
        for sql in statements(rel, text):
            old_state = JOBS.search(sql) and MOVED.search(sql) and not re.search(r'\buser_jobs\b', sql)
            if (USES.search(sql) and not NAMED.search(sql)) or old_state:
                line = text[:text.find(sql)].count('\n') + 1 if sql in text else 0
                found.append(f'{rel}:{line}: {" ".join(sql.split())[:120]}')
    return found


class EveryCommandNamesThePerson(unittest.TestCase):
    def test_no_command_on_a_persons_table_leaves_the_person_out(self):
        found = unnamed()
        self.assertEqual(found, [], '\n' + '\n'.join(found))

    def test_the_check_sees_a_command_that_leaves_the_person_out(self):
        self.assertTrue(USES.search("SELECT * FROM applications WHERE id = ?") and not NAMED.search("SELECT * FROM applications WHERE id = ?"))
        self.assertTrue(NAMED.search('UPDATE user_jobs SET status = ? WHERE user_id = ? AND url = ?'))
        self.assertFalse(USES.search('SELECT * FROM jobs WHERE url = ?'))  # postings are shared
        old = "UPDATE jobs SET status = 'New' WHERE url = ?"
        self.assertTrue(JOBS.search(old) and MOVED.search(old))


if __name__ == '__main__':
    for line in unnamed():
        print(line)
