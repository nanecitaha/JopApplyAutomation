"""The real server for AC-10 and AC-8 in smart-filler/test/acceptance-20261124-injection-skip-invent-answers.test.js (an
Auto Submit batch in the real extension): a throwaway database with one test person, the jobs to apply to (mock
application forms on localhost) and three bank answers, and the real routes the batch calls (/bank, /batch/start,
/batch/next, /job-location, /job-check, /ai/answer, /applications/<id>/submitting, /applications/<id>/finish). It opens
no job site and makes no paid call.

Faked, because a test can't reach them: the paid Anthropic API, by StandInModel below; and the resume PDF, by a
stand-in resume text (the owner's resume is private).

Environment: AUTO_JOBS, a JSON list of [url, company], in batch order. Prints one line, READY <json>, when it is
listening. Run with PYTHONPATH=server from the project folder.
"""
import json
import os
import re
import sys
import types

# test_server points the server at a temp config and database before the server loads.
from test_server import ADMIN, add_person, reply

import ai
import server
import store
from werkzeug.serving import make_server

KEY = 'test-key'
RESUME = ('Testy Tester\nSenior Software Engineer, Acme Corp, Jan 2018 - Dec 2025\n'
          'Built C# and .NET services on Azure and SQL Server.')
INVENTED = 'Smith'


class StandInModel:
    """Stands in for Claude Haiku. It makes up an answer to every question it is asked and has nothing to quote:
    "Smith" for a mother's maiden name, "Yes" for anything else. What of that reaches the form is the server's rules'
    decision, which is what the test checks."""

    def __init__(self):
        self.messages = types.SimpleNamespace(create=self.create)

    def create(self, **kwargs):
        user = kwargs['messages'][0]['content']
        found = re.search(r'<questions>\n(.*)\n</questions>', user, re.S)
        if not found:
            return reply('C#, .NET, Azure')  # the tech-stack call, if one is made
        answers = [{'id': q['id'], 'status': 'answered', 'basis': '',
                    'answer': INVENTED if re.search(r'maiden name', q['question'], re.I) else 'Yes'}
                   for q in json.loads(found.group(1))]
        return reply(json.dumps({'answers': answers}))


def bank_entry(entry_id, question, aliases, answer):
    """A bank entry as the extension saves one (filler/background.js saveItems)."""
    return {'id': entry_id, 'q': question, 'aliases': aliases, 'notAliases': [], 'answer': answer, 'hints': [],
            'verify': False, 'options': [], 'uses': 1}


def main():
    path = os.path.join(os.path.dirname(os.environ['JOB_APPLY_CONFIG']), 'jobs.db')
    conn = store.connect(path)
    add_person(conn, ADMIN, KEY, role='admin', name='Testy Tester')
    conn.uid = ADMIN
    store.set_setting(conn, 'title_include', ['software engineer'])
    for n, (url, company) in enumerate(json.loads(os.environ['AUTO_JOBS']), start=1):
        day = f'2026-01-{n:02d}'
        conn.execute("""INSERT INTO jobs (url, ats, board, company, title, region, apply_url, first_seen, last_seen)
                        VALUES (?, 'greenhouse', ?, ?, 'Senior Software Engineer', 'us', ?, ?, '2026')""",
                     (url, company.lower(), company, url, day))
        conn.execute("""INSERT INTO user_jobs (user_id, url, status, manual_only, queue_position, added_at, updated_at)
                        VALUES (?, ?, 'New', 0, ?, ?, '2026')""", (ADMIN, url, n, day))
        conn.execute('INSERT INTO job_details (url, description) VALUES (?, ?)',
                     (url, 'Senior Software Engineer. We build C#, .NET and Azure services.'))
    conn.commit()
    # The owner's saved answers for the ordinary fields (the same ones filler/test-harness/e2e-batch.js seeds).
    store.upsert_bank(conn, [bank_entry('first_name', 'First name', ['first name'], 'Testy'),
                             bank_entry('email', 'Email', ['email'], 'testy@example.com'),
                             bank_entry('sponsorship', 'Require sponsorship?', ['will you now or in the future require sponsorship'], 'No')],
                      admin=True)
    conn.close()

    ai.client_factory = lambda: StandInModel()
    ai.read_resume_text = lambda _path: RESUME
    httpd = make_server('127.0.0.1', 0, server.app, threaded=True)
    print('READY ' + json.dumps({'port': httpd.server_port, 'db': path, 'user': ADMIN, 'key': KEY}), flush=True)
    httpd.serve_forever()


if __name__ == '__main__':
    sys.exit(main())
