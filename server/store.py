"""All database access for the Python server. The schema lives in db/schema.sql and is shared with the Node finder."""
import json
import os
import re
import sqlite3
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qsl, urlsplit

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

DEFAULT_SETTINGS = {
    'title_include': [],          # no titles set means every title counts; the other filters still apply
    'title_exclude': [],
    'spend_limit_usd': 5,
    'ai_model': 'claude-haiku-5-5',
    'daily_limit': 50,
    'per_company_daily_limit': 2,
    'skip_citizen_required': False,    # set per person: see "Setting up for a new person" in the README
    'skip_clearance_required': False,
    'standard_answers': '',       # your positions, in your words; the AI applies them to similar questions
}

TRACKING_PARAMS = {'gh_src', 'source', 'src', 'ref', 'referrer', 'lever-source', 'lever-origin', 'utm_source',
                   'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'}

# The sites the filler handles well. The finder only supports these, and the queue never offers anything else.
QUEUE_ATS = ('greenhouse', 'ashby', 'lever', 'workday')
PLATFORM_NAMES = {'greenhouse': 'Greenhouse', 'ashby': 'Ashby', 'lever': 'Lever', 'workday': 'Workday'}
JOB_STATUS = {'applied': 'Applied', 'needs_human': 'NeedsHuman', 'unconfirmed': 'Unconfirmed', 'skipped': 'Skipped', 'account_issue': 'AccountIssue'}
OUTCOMES = set(JOB_STATUS) | {'closed'}
NOT_SENT_REASON = 'The site rejected the form'  # the filler's reason when Submit showed errors (panel.js autoSubmit)


def now():
    return datetime.now(timezone.utc).isoformat()


def connect(path):
    if path != ':memory:':
        os.makedirs(os.path.dirname(path), exist_ok=True)
    conn = sqlite3.connect(path, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA journal_mode = WAL')
    conn.execute('PRAGMA busy_timeout = 5000')
    with open(os.path.join(ROOT, 'db', 'schema.sql'), encoding='utf-8') as f:
        conn.executescript(f.read())
    migrate(conn)
    return conn


def migrate(conn):
    """Columns added after a database was first made, then db/migrate.sql and db/queue.sql. The dashboard does the same in db.js."""
    if 'submitted_at' not in [r[1] for r in conn.execute('PRAGMA table_info(applications)')]:
        conn.execute('ALTER TABLE applications ADD COLUMN submitted_at TEXT')
    if 'context_key' not in [r[1] for r in conn.execute('PRAGMA table_info(resumes)')]:
        conn.execute('ALTER TABLE resumes ADD COLUMN context_key TEXT')
    if 'queue_position' not in [r[1] for r in conn.execute('PRAGMA table_info(jobs)')]:
        conn.execute('ALTER TABLE jobs ADD COLUMN queue_position REAL')
    if 'apply_checked_at' not in [r[1] for r in conn.execute('PRAGMA table_info(jobs)')]:
        conn.execute('ALTER TABLE jobs ADD COLUMN apply_checked_at TEXT')
    with open(os.path.join(ROOT, 'db', 'migrate.sql'), encoding='utf-8') as f:
        conn.executescript(f.read())
    # Gives every job without a queue position its place (on an older database: the whole starting order).
    with open(os.path.join(ROOT, 'db', 'queue.sql'), encoding='utf-8') as f:
        conn.executescript(f.read())
    conn.commit()


def job_url_key(url):
    """Same job, different URL: ignore www, trailing /apply or /application, and tracking parameters."""
    parts = urlsplit((url or '').strip())
    host = parts.netloc.lower().removeprefix('www.')
    path = re.sub(r'/(apply|application)/?$', '', parts.path.rstrip('/'), flags=re.I).rstrip('/')
    query = sorted((k, v) for k, v in parse_qsl(parts.query) if k.lower() not in TRACKING_PARAMS)
    return host + path + ('?' + '&'.join(f'{k}={v}' for k, v in query) if query else '')


def form_url(ats, url):
    """Where the application form is. Lever and Ashby show the posting at the job's URL and the form one page further."""
    if not url or ats not in ('lever', 'ashby'):
        return url
    parts = urlsplit(url)
    path = parts.path.rstrip('/')
    segments = [s for s in path.split('/') if s]
    if len(segments) != 2:  # <company>/<posting id>; anything else is left as it is
        return url
    path += '/apply' if ats == 'lever' else '/application'
    return parts._replace(path=path).geturl()


# ---------- settings ----------
def get_settings(conn):
    stored = {r['key']: json.loads(r['value']) for r in conn.execute('SELECT key, value FROM settings')}
    return {**DEFAULT_SETTINGS, **stored}


def set_setting(conn, key, value):
    conn.execute('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
                 (key, json.dumps(value)))
    conn.commit()


# ---------- jobs ----------
def find_job(conn, url):
    """The job whose posting or apply URL is this one, with its description, or None."""
    key = job_url_key(url)
    if not key:
        return None
    query = """SELECT j.*, d.description, d.tech_stack FROM jobs j LEFT JOIN job_details d ON d.url = j.url"""
    exact = conn.execute(query + ' WHERE j.url = ? OR j.apply_url = ?', (url, url)).fetchone()
    if exact:
        return exact
    for row in conn.execute(query):
        if key in (job_url_key(row['url']), job_url_key(row['apply_url'])):
            return row
    return None


def save_tech_stack(conn, job_url, stack):
    conn.execute('UPDATE job_details SET tech_stack = ? WHERE url = ?', (', '.join(stack), job_url))
    conn.commit()


# Jobs some applicants can't get. Each person sets whether these apply to them, on the dashboard.
with open(os.path.join(ROOT, 'db', 'job-rules.json'), encoding='utf-8') as f:
    _RULES = {k: re.compile(v, re.I) for k, v in json.load(f).items() if not k.startswith('_')}


def _sentences(text):
    return re.split(r'(?<=[.!?\n])\s+', re.sub(r'\bU\.S\.(A\.)?', 'US', text or ''))


def requires_citizenship(text):
    """The sentence that limits this job to citizens, or None. "Citizens or permanent residents" doesn't count."""
    for sentence in _sentences(text):
        if _RULES['citizen'].search(sentence) and not _RULES['citizen_exception'].search(sentence) and not _RULES['maybe'].search(sentence):
            return sentence.strip()[:200]
    return None


def requires_clearance(text):
    """The sentence that requires a security clearance, or None. "A clearance is a plus" doesn't count."""
    for sentence in _sentences(text):
        if _RULES['clearance'].search(sentence) and not _RULES['maybe'].search(sentence):
            return sentence.strip()[:200]
    return None


def skip_reason(settings, text):
    """Why this person's settings rule out a job with this text, or None."""
    if settings.get('skip_citizen_required'):
        sentence = requires_citizenship(text)
        if sentence:
            return f'U.S. citizens only: {sentence}'
    if settings.get('skip_clearance_required'):
        sentence = requires_clearance(text)
        if sentence:
            return f'Security clearance required: {sentence}'
    return None


def title_matches(title, include, exclude):
    """With no titles to include, every title counts. Excluded words still rule a job out."""
    def has(term):
        return re.search(r'(?<![a-z0-9])' + re.escape(term.strip().lower()) + r'(?![a-z0-9])', (title or '').lower())
    include = [t for t in include if t.strip()]
    return (not include or any(has(t) for t in include)) and not any(has(t) for t in exclude if t.strip())


def _day_start():
    return (datetime.now(timezone.utc) - timedelta(hours=24)).isoformat()


def applied_recently(conn):
    """(total submitted in the last 24 hours, the same per company)."""
    # Every application that reached Submit, whatever happened after it (an email code step still sent it).
    rows = conn.execute("""SELECT company, COUNT(*) AS n FROM applications
                           WHERE submitted_at >= ? GROUP BY company""", (_day_start(),)).fetchall()
    return sum(r['n'] for r in rows), {(r['company'] or '').lower(): r['n'] for r in rows}


def queue_stats(conn):
    """Eligible jobs, in the order they should be applied to, plus why others are held back."""
    settings = get_settings(conn)
    placeholders = ','.join('?' * len(QUEUE_ATS))
    rows = conn.execute(f"""
        SELECT j.url, j.apply_url, j.ats, j.company, j.title, j.status, j.first_seen, j.queue_position, d.description, d.tech_stack
        FROM jobs j LEFT JOIN job_details d ON d.url = j.url
        WHERE j.closed_at IS NULL AND j.manual_only = 0 AND j.region = 'us' AND j.status IN ('New', 'ReadyToApply')
          AND j.ats IN ({placeholders}) AND j.apply_url LIKE 'http%'""", QUEUE_ATS).fetchall()
    matching = [r for r in rows if title_matches(r['title'], settings['title_include'], settings['title_exclude'])]
    ready = [r for r in matching if r['description'] and not skip_reason(settings, r['description'])]
    # The dashboard's Custom order: ReadyToApply first, then the rest, each by queue position. A job added without a
    # position (only by something outside the app) goes last.
    ready.sort(key=lambda r: (r['status'] != 'ReadyToApply', r['queue_position'] is None, r['queue_position'] or 0, r['first_seen']))
    waiting = [r for r in matching if not r['description']]
    return {'ready': ready, 'waiting_description': len(waiting), 'settings': settings}


def next_eligible(conn):
    stats = queue_stats(conn)
    _, per_company = applied_recently(conn)
    limit = stats['settings']['per_company_daily_limit']
    taken = dict(per_company)
    for row in stats['ready']:
        company = (row['company'] or '').lower()
        if taken.get(company, 0) < limit:
            return row, stats
    return None, stats


def capped_ready_count(conn, stats):
    """How many ready jobs the per-company limit lets through right now."""
    _, per_company = applied_recently(conn)
    limit = stats['settings']['per_company_daily_limit']
    taken, count = dict(per_company), 0
    for row in stats['ready']:
        company = (row['company'] or '').lower()
        if taken.get(company, 0) < limit:
            taken[company] = taken.get(company, 0) + 1
            count += 1
    return count


def empty_queue_message(stats):
    if stats['ready']:
        return 'The remaining jobs are held back by the per-company limit for now. Try again tomorrow or run the scraper.'
    if stats['waiting_description']:
        return f"No jobs are ready: {stats['waiting_description']} matching job(s) still need a description. Run Describe on the dashboard."
    return 'No new unapplied jobs in the database. Run the scraper first.'


def mark_applied(conn, url):
    job = find_job(conn, url)
    if not job:
        return None
    conn.execute("UPDATE jobs SET status = 'Applied' WHERE url = ?", (job['url'],))
    conn.commit()
    return job


# ---------- batches ----------
def spent(conn):
    return conn.execute('SELECT COALESCE(SUM(cost_usd), 0) AS total FROM ai_usage').fetchone()['total']


def spend_reached(conn):
    return spent(conn) >= float(get_settings(conn)['spend_limit_usd'])


def clean_up_stale(conn):
    """Attempts left open by a closed panel. One that reached Submit may have gone through, so it's never retried."""
    conn.execute("UPDATE applications SET status = 'abandoned', ended_at = ? WHERE status = 'in_progress'", (now(),))
    conn.execute("""UPDATE applications SET status = 'unconfirmed', ended_at = ?,
                    reason = 'The batch ended right after Submit, so the result is unknown.' WHERE status = 'submitting'""", (now(),))
    conn.execute("UPDATE application_runs SET ended_at = ?, end_reason = 'Replaced by a new batch' WHERE ended_at IS NULL", (now(),))
    conn.commit()


def start_batch(conn, count, mode):
    clean_up_stale(conn)
    release_abandoned(conn)
    if spend_reached(conn):
        settings = get_settings(conn)
        return {'ok': False, 'message': f"AI spending reached the ${settings['spend_limit_usd']} limit. Raise it on the dashboard to continue."}
    stats = queue_stats(conn)
    available = capped_ready_count(conn, stats)
    if not available:
        return {'ok': False, 'message': empty_queue_message(stats)}
    total_recent, _ = applied_recently(conn)
    daily_left = int(stats['settings']['daily_limit']) - total_recent
    if daily_left <= 0:
        return {'ok': False, 'message': f"The daily limit of {stats['settings']['daily_limit']} applications is reached."}
    planned = min(count, available, daily_left)
    cur = conn.execute('INSERT INTO application_runs (mode, requested, planned, started_at) VALUES (?, ?, ?, ?)',
                       (mode, count, planned, now()))
    conn.commit()
    notice = None
    if planned < count:
        why = f'the daily limit leaves {daily_left}' if planned == daily_left and daily_left < available else f'only {available} job(s) are available'
        notice = f'You asked for {count}, but {why}. Doing {planned}, then stopping.'
    return {'ok': True, 'runId': cur.lastrowid, 'planned': planned, 'available': available, 'notice': notice}


def run_summary(conn, run_id):
    rows = conn.execute('SELECT status, COUNT(*) AS n FROM applications WHERE run_id = ? GROUP BY status', (run_id,)).fetchall()
    counts = {r['status']: r['n'] for r in rows}
    return {'processed': sum(counts.values()), **counts}


def end_batch(conn, run_id, reason):
    conn.execute('UPDATE application_runs SET ended_at = ?, end_reason = ? WHERE id = ? AND ended_at IS NULL', (now(), reason, run_id))
    conn.commit()
    summary = run_summary(conn, run_id)
    remaining = capped_ready_count(conn, queue_stats(conn))
    return {'done': True, 'reason': reason, 'summary': summary, 'remaining': remaining}


def next_in_batch(conn, run_id, mode):
    run = conn.execute('SELECT * FROM application_runs WHERE id = ?', (run_id,)).fetchone()
    if not run:
        return {'done': True, 'reason': 'That batch no longer exists.', 'summary': {}, 'remaining': 0}
    if run_summary(conn, run_id)['processed'] >= run['planned']:
        return end_batch(conn, run_id, 'Finished the batch.')
    if spend_reached(conn):
        limit = get_settings(conn)['spend_limit_usd']
        return end_batch(conn, run_id, f'AI spending reached the ${limit} limit. Stopped.')
    job, stats = next_eligible(conn)
    if not job:
        return end_batch(conn, run_id, empty_queue_message(stats))
    cur = conn.execute("""INSERT INTO applications (run_id, job_url, apply_url, company, title, mode, status, started_at)
                          VALUES (?, ?, ?, ?, ?, ?, 'in_progress', ?)""",
                       (run_id, job['url'], job['apply_url'], job['company'], job['title'], mode, now()))
    # Held here so a stopped batch can't offer it twice; finish_application sets the real status.
    conn.execute("UPDATE jobs SET status = 'Applying' WHERE url = ?", (job['url'],))
    conn.commit()
    return {'done': False, 'applicationId': cur.lastrowid, 'applyUrl': form_url(job['ats'], job['apply_url']), 'jobUrl': job['url'],
            'company': job['company'], 'title': job['title'], 'platform': PLATFORM_NAMES.get(job['ats'], job['ats']),
            'position': run_summary(conn, run_id)['processed'], 'planned': run['planned']}


def mark_submitting(conn, application_id):
    """Called just before Submit is clicked: from here on the job must never be retried automatically."""
    row = conn.execute('SELECT job_url FROM applications WHERE id = ?', (application_id,)).fetchone()
    if not row:
        return False
    conn.execute("UPDATE applications SET status = 'submitting', submitted_at = ? WHERE id = ?", (now(), application_id))
    conn.execute("UPDATE jobs SET status = 'Unconfirmed' WHERE url = ?", (row['job_url'],))
    conn.commit()
    return True


def finish_application(conn, application_id, outcome, reason, answers, resume_source=None):
    if outcome not in OUTCOMES:
        raise ValueError(f'Unknown outcome: {outcome}')
    row = conn.execute('SELECT job_url, submitted_at FROM applications WHERE id = ?', (application_id,)).fetchone()
    if not row:
        return False
    # Applied or unconfirmed means it was sent, even when you submitted it yourself in Manual mode. A form the site
    # refused with errors after Submit was not sent, so it doesn't count and can be fixed and sent again.
    submitted = row['submitted_at'] or (now() if outcome in ('applied', 'unconfirmed') else None)
    if outcome == 'needs_human' and str(reason or '').startswith(NOT_SENT_REASON):
        submitted = None
    conn.execute('UPDATE applications SET status = ?, reason = ?, ended_at = ?, resume_source = COALESCE(?, resume_source), submitted_at = ? WHERE id = ?',
                 (outcome, reason, now(), resume_source, submitted, application_id))
    if submitted:
        # Sent, even if a step after Submit (like an email code) still needs you: never queued or offered again.
        conn.execute('UPDATE jobs SET status = ? WHERE url = ?', ('Applied' if outcome == 'applied' else 'Unconfirmed', row['job_url']))
    elif outcome == 'closed':
        conn.execute("UPDATE jobs SET closed_at = ?, status = 'New' WHERE url = ?", (now(), row['job_url']))
    else:
        conn.execute('UPDATE jobs SET status = ? WHERE url = ?', (JOB_STATUS[outcome], row['job_url']))
    conn.execute('DELETE FROM application_answers WHERE application_id = ?', (application_id,))
    for a in answers or []:
        source = str(a.get('source') or 'none')
        conn.execute("""INSERT INTO application_answers
                        (application_id, question, kind, options, answer, source, entry_id, required, note, review, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                     (application_id, str(a.get('question') or ''), a.get('kind'), json.dumps(a.get('options') or []),
                      str(a.get('answer') or ''), source, a.get('entryId'), int(bool(a.get('required'))), a.get('note'),
                      'pending' if source == 'ai' else None, now()))
    conn.commit()
    return True


def release_abandoned(conn):
    """Jobs held by an attempt that never reached Submit go back in the queue."""
    conn.execute("""UPDATE jobs SET status = 'New' WHERE status = 'Applying' AND url NOT IN
                    (SELECT job_url FROM applications WHERE status IN ('in_progress', 'submitting'))""")
    conn.commit()


# ---------- answer bank ----------
def get_bank(conn):
    return {r['id']: json.loads(r['data']) for r in conn.execute('SELECT id, data FROM answer_bank')}


def upsert_bank(conn, entries, deleted=()):
    for e in entries:
        conn.execute("""INSERT INTO answer_bank (id, q, answer, data, updated_at) VALUES (?, ?, ?, ?, ?)
                        ON CONFLICT(id) DO UPDATE SET q = excluded.q, answer = excluded.answer, data = excluded.data, updated_at = excluded.updated_at""",
                     (e['id'], e.get('q') or '', e.get('answer') or '', json.dumps(e, ensure_ascii=False), now()))
    for entry_id in deleted:
        conn.execute('DELETE FROM answer_bank WHERE id = ?', (entry_id,))
    conn.commit()


# ---------- resumes ----------
def log_resume(conn, job_url, company, role, tech_stack, folder_path, source, jd, context_key=None):
    conn.execute("""INSERT INTO resumes (job_url, company, role, tech_stack, folder_path, source, job_description, created_at, context_key)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""", (job_url, company, role, tech_stack, folder_path, source, jd, now(), context_key))
    conn.commit()


def saved_resume(conn, job_url, context_key):
    """The newest tailored resume for this job made from exactly the same inputs, as (folder, created_at), or None."""
    if not job_url or not context_key:
        return None
    return conn.execute("""SELECT folder_path, created_at FROM resumes WHERE job_url = ? AND source = 'tailored' AND context_key = ?
                           ORDER BY id DESC LIMIT 1""", (job_url, context_key)).fetchone()
