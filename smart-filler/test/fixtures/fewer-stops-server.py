"""The real server for smart-filler/test/acceptance-20261122-workday-fewer-stops.test.js: a throwaway database and the
real routes (/ai/answer, /ai/choose, /bank, /smart-fill/record, /applications/<id>/finish). Makes no paid calls and
opens no job site.

Faked, because a test can't reach them: the Anthropic API (CarefulModel from
server/test_acceptance_20261122_workday_fewer_stops.py, a stand-in that answers only from what the server sends it and
quotes it), and the resume PDF (a stand-in resume text; the owner's resume is private).

Environment: FEWER_STOPS_STANDARD (the Standard answers to set), FEWER_STOPS_SEEN (a file that gets one JSON line per
model request, so a test can check what reached the "AI"). Prints one line, READY <json>, when it is listening.
Run with PYTHONPATH=server from the project folder.
"""
import json
import os
import sys

# test_server (imported by the acceptance module) points the server at a temp config and database before it loads.
import test_acceptance_20261122_workday_fewer_stops as acceptance
from test_server import ADMIN, add_job, add_person

import ai
import server
import store
from werkzeug.serving import make_server

KEY = 'test-key'


def main():
    path = os.path.join(os.path.dirname(os.environ['JOB_APPLY_CONFIG']), 'jobs.db')
    conn = store.connect(path)
    add_person(conn, ADMIN, KEY, role='admin', name='Testy Tester')
    conn.uid = ADMIN
    store.set_setting(conn, 'title_include', ['software engineer'])
    store.set_setting(conn, 'standard_answers', os.environ.get('FEWER_STOPS_STANDARD', ''))
    add_job(conn, 1)
    conn.close()

    web = server.app.test_client()
    web.environ_base['HTTP_X_JOB_APPLY_KEY'] = KEY
    run = web.post('/batch/start', json={'count': 1}).get_json()['runId']
    application = web.post('/batch/next', json={'runId': run}).get_json()['applicationId']

    seen = os.environ.get('FEWER_STOPS_SEEN')

    def log(kwargs):
        if seen:
            with open(seen, 'a', encoding='utf-8') as f:
                f.write(json.dumps({'system': kwargs.get('system', ''), 'user': kwargs['messages'][0]['content']}, ensure_ascii=False) + '\n')

    model = acceptance.CarefulModel(on_request=log)
    ai.client_factory = lambda: model
    ai.read_resume_text = lambda _path: acceptance.RESUME
    httpd = make_server('127.0.0.1', 0, server.app, threaded=True)
    print('READY ' + json.dumps({'port': httpd.server_port, 'applicationId': application, 'db': path, 'user': ADMIN, 'key': KEY}), flush=True)
    httpd.serve_forever()


if __name__ == '__main__':
    sys.exit(main())
