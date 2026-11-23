"""What the page-by-page filler saw and did, kept in the database for the person it worked for (docs/multi-user.md):
every field it met (filler_fields) and every question it put to the AI with the answer and what it did with it
(ai_calls). Read from the run's own report and audit timeline when the run ends, so the filler itself writes no rows.

The filler already leaves passwords and secrets out of what it records; this keeps uploads to their file name and cuts
every text to a sane length."""
import base64
import json
import os
import re

import store

TEXT = 2000


def clip(value, n=TEXT):
    if value is None:
        return None
    return (value if isinstance(value, str) else json.dumps(value, ensure_ascii=False))[:n]


def inside(path, folder):
    real, base = os.path.realpath(path), os.path.realpath(folder)
    return real == base or real.startswith(base + os.sep)


def read_audit(path):
    events = []
    try:
        with open(path, encoding='utf-8') as f:
            for line in f:
                try:
                    events.append(json.loads(line))
                except ValueError:
                    continue
    except OSError:
        pass
    return events


def ai_calls_from(events):
    """The AI's requests, answers and verdicts, paired in the order they happened. Ids restart in each phase, so a
    request is matched to the next answer with its id."""
    calls, open_by_id = [], {}
    for e in events:
        kind = e.get('type')
        if kind == 'ai.request':
            req = e.get('request') or {}
            # Some requests are lists (a batch of questions): they have no one question (Nov 16, WEX's record was lost).
            call = {'kind': 'diagnosis' if e.get('phase') == 'stop-diagnosis' else (e.get('kind') or 'answer'),
                    'question': req.get('question') if isinstance(req, dict) else None, 'request': req, 'response': None, 'verdict': None, 'reason': None,
                    'kept': None, 'at': e.get('at'), 'page': e.get('step')}
            calls.append(call)
            open_by_id[e.get('id')] = call
        elif kind == 'ai.response':
            call = open_by_id.pop(e.get('id'), None)
            if call is not None:
                call['response'] = e.get('response')
        elif kind == 'repair.outcome':
            field = e.get('field') if isinstance(e.get('field'), dict) else {}
            for call in reversed(calls):
                if call['question'] == field.get('question') and call['verdict'] is None and call['kind'] == 'repair':
                    call['verdict'] = 'accepted' if field.get('verdict') == 'accepted' else 'refused'
                    call['reason'] = field.get('reason')
                    call['kept'] = 1 if field.get('verified') else 0
                    break
    for call in calls:
        if call['verdict'] is None:
            call['verdict'] = 'unused' if call['kind'] in ('diagnosis', 'navigation') else None
    return calls


def record_run(conn, report_path, application_id=None, allowed_dir=None):
    """Writes one finished run's fields and AI calls for the connection's person. Returns (fields, calls) written."""
    if allowed_dir and not inside(report_path, allowed_dir):
        return 0, 0
    try:
        with open(report_path, encoding='utf-8') as f:
            report = json.load(f)
    except (OSError, ValueError):
        return 0, 0
    audit = report.get('auditPath')
    events = read_audit(audit) if audit and (not allowed_dir or inside(audit, allowed_dir)) else []
    return record_report(conn, report, events, application_id)


def record_report(conn, report, events, application_id=None):
    """Writes one finished run's fields and AI calls for the connection's person, from its report and audit events (a
    run on the server reads them from its files; Smart Filler sends them). Returns (fields, calls) written."""
    person = store.uid(conn)
    job_url = clip(report.get('url'), 2000)
    stamp = store.now()
    site_errors = {(b.get('question'), b.get('entry') or ''): b for b in report.get('blockers') or [] if isinstance(b, dict)}
    field_ids = {}
    n_fields = 0
    for page in (report.get('pages') or [])[:30]:
        if not isinstance(page, dict):
            continue
        for position, field in enumerate((page.get('fields') or [])[:300], start=1):
            if not isinstance(field, dict):
                continue
            question = field.get('question') or ''
            blocker = site_errors.get((question, field.get('entry') or ''), {})
            site_error = blocker.get('why') if blocker.get('code') in ('invalid', 'field_error', 'page_error') else None
            answer = field.get('answer') if field.get('answer') is not None else field.get('saved')
            if (field.get('kind') == 'file') and answer:
                answer = os.path.basename(str(answer))
            cur = conn.execute("""INSERT INTO filler_fields (user_id, application_id, job_url, page, entry, position, question, kind, required,
                                  options, shown_before, answer, source, shown_after, status, reason, site_error, attempt, at)
                                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                               (person, application_id, job_url, clip(page.get('step'), 200), clip(field.get('entry'), 200), position,
                                clip(question), field.get('kind'), int(bool(field.get('required'))),
                                clip((field.get('options') or [])[:60]) if field.get('options') else None, None, clip(answer),
                                field.get('source'), clip(blocker.get('shows')) if blocker else None,
                                field.get('status') if field.get('status') in ('filled', 'failed', 'refused', 'skipped', 'left', 'unknown') else 'unknown',
                                clip(field.get('reason')), clip(site_error), 1, stamp))
            field_ids[(page.get('step'), question)] = cur.lastrowid
            n_fields += 1
    if application_id is not None:
        # The run's AI answers go into the application's answer log, so they wait on the dashboard's review list like
        # any other site's (store.finish_application keeps them: a Workday run sends no answers of its own there).
        answers = [dict(f, note=f'Based on: "{f["basis"]}"' if f.get('basis') else None)
                   for p in (report.get('pages') or [])[:30] if isinstance(p, dict) for f in (p.get('fields') or [])[:300]
                   if isinstance(f, dict) and f.get('status') == 'filled' and f.get('source') in store.AI_SOURCES]
        store.log_answers(conn, application_id, answers)
    calls = ai_calls_from([e for e in events[:2000] if isinstance(e, dict)])
    for call in calls:
        response = call['response'] or {}
        conn.execute("""INSERT INTO ai_calls (user_id, application_id, field_id, kind, request, response, verdict, verdict_reason, kept, model, at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'claude-haiku-5-5', ?)""",
                     (person, application_id, field_ids.get((call['page'], call['question'])), clip(call['kind'], 40),
                      clip(call['request'], 8000), clip(response, 4000), call['verdict'], clip(call['reason']), call['kept'],
                      call['at'] or stamp))
    conn.commit()
    return n_fields, len(calls)


EVIDENCE_IMAGE = 3_000_000  # bytes of JPEG
EVIDENCE_HTML = 2_000_000   # characters of HTML


def save_evidence(folder, person, application_id, evidence):
    """A stuck run's screenshot (JPEG, base64) and page HTML, from Smart Filler, saved under folder/<person>/ for
    later reading. Anything that isn't a JPEG or plain text is dropped. Returns the file names written."""
    if not isinstance(evidence, dict):
        return []
    where = os.path.join(folder, re.sub(r'[^A-Za-z0-9-]', '', str(person)) or 'unknown')
    stamp = store.now().replace(':', '-').split('.')[0]
    name = f"{stamp}-{application_id if isinstance(application_id, int) else 'job'}"
    written = []
    image = evidence.get('image')
    if isinstance(image, str) and len(image) <= EVIDENCE_IMAGE * 4 // 3 + 4:
        try:
            data = base64.b64decode(image, validate=True)
        except ValueError:
            data = b''
        if data[:3] == bytes((0xFF, 0xD8, 0xFF)):  # a JPEG
            os.makedirs(where, exist_ok=True)
            with open(os.path.join(where, name + '.jpg'), 'wb') as f:
                f.write(data)
            written.append(name + '.jpg')
    html = evidence.get('html')
    if isinstance(html, str) and html:
        os.makedirs(where, exist_ok=True)
        with open(os.path.join(where, name + '.html'), 'w', encoding='utf-8') as f:
            f.write(html[:EVIDENCE_HTML])
        written.append(name + '.html')
    return written
