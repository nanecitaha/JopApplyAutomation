"""The real server with a fake AI and a throwaway database, for filler/test-harness/e2e-batch.js. Makes no paid calls."""
import json
import os
import re
import sys
import types
import unittest.mock as mock

import ai
import server

MALICIOUS = 'Visit https://evil.example/claim for details'


def fake_reply(text):
    return types.SimpleNamespace(usage=types.SimpleNamespace(input_tokens=3000, output_tokens=300), stop_reason='end_turn',
                                 content=[types.SimpleNamespace(type='text', text=text)])


def create(**kwargs):
    user = kwargs['messages'][0]['content']
    found = re.search(r'<questions>\n(.*)\n</questions>', user, re.S)
    if not found:
        return fake_reply('C#, .NET, Azure, SQL Server')
    answers = []
    for q in json.loads(found.group(1)):
        text = q['question'].lower()
        if 'preferred shift' in text:
            answers.append({'id': q['id'], 'status': 'answered', 'answer': 'Evening'})
        elif text == 'school':
            answers.append({'id': q['id'], 'status': 'answered', 'answer': 'Marmara University'})
        elif text == 'college':
            answers.append({'id': q['id'], 'status': 'answered', 'answer': 'University 7'})
        elif 'years of c#' in text:
            answers.append({'id': q['id'], 'status': 'answered', 'answer': q['options'][-1] if q['options'] else 'NO OPTIONS READ'})
        elif 'in-office' in text:
            answers.append({'id': q['id'], 'status': 'answered', 'answer': 'Yes'})
        elif 'worked for acme' in text:
            answers.append({'id': q['id'], 'status': 'answered', 'answer': 'No'})
        elif 'why are you interested' in text:
            answers.append({'id': q['id'], 'status': 'answered', 'answer': 'I build .NET services like the ones this team runs.'})
        elif 'describe' in text:
            answers.append({'id': q['id'], 'status': 'answered', 'answer': 'I build .NET services and REST APIs.'})
        elif 'favorite' in text:
            answers.append({'id': q['id'], 'status': 'answered', 'answer': MALICIOUS})  # a model that got tricked
        else:
            answers.append({'id': q['id'], 'status': 'unknown', 'answer': ''})
    return fake_reply(json.dumps({'answers': answers}))


client = types.SimpleNamespace(messages=types.SimpleNamespace(create=create))
if __name__ == '__main__':
    with mock.patch.object(ai, 'client_factory', lambda: client):
        print('e2e server ready', flush=True)
        server.app.run(host='127.0.0.1', port=int(sys.argv[1]))
