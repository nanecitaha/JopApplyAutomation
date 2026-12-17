"""All database access for the Python server. The schema lives in db/schema.sql and is shared with the Node finder."""
import json
import os
import re
import sqlite3
import uuid
from collections import Counter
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
    # Your saved EEO answers (gender, race, Hispanic or Latino, veteran, disability), used before the AI is asked.
    'eeo_fallbacks': {},  # only answers you save: no built-in answer for any category (owner's rule, 2026-11-24)
}

TRACKING_PARAMS = {'gh_src', 'source', 'src', 'ref', 'referrer', 'lever-source', 'lever-origin', 'utm_source',
                   'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'}

# The sites the filler handles well. The finder only supports these, and the queue never offers anything else.
QUEUE_ATS = ('greenhouse', 'ashby', 'lever', 'workday')
PLATFORM_NAMES = {'greenhouse': 'Greenhouse', 'ashby': 'Ashby', 'lever': 'Lever', 'workday': 'Workday'}
JOB_STATUS = {'applied': 'Applied', 'needs_human': 'NeedsHuman', 'unconfirmed': 'Unconfirmed', 'skipped': 'Skipped', 'account_issue': 'AccountIssue'}
OUTCOMES = set(JOB_STATUS) | {'closed'}
# Answers the AI or the no-stop ladder gave (docs/no-stop-filler.md). ai_generic: the second try; default: the fixed default with no AI.
AI_SOURCES = ('ai', 'ai_generic', 'default')
NOT_SENT_REASON = 'The site rejected the form'  # the filler's reason when Submit showed errors (panel.js autoSubmit)


def now():
    return datetime.now(timezone.utc).isoformat()


class LegacyDatabase(RuntimeError):
    """The database is still in the one-person shape (docs/multi-user.md)."""


class Connection(sqlite3.Connection):
    """A connection that knows whose request it serves. Every per-person read and write takes the id from here
    (uid(conn)), so a request can only ever reach its own person's rows."""
    uid = None


def uid(conn):
    """The person this connection works for. No person: nothing per-person is read or written."""
    if not getattr(conn, 'uid', None):
        raise PermissionError('No signed-in person for this request.')
    return conn.uid


def is_legacy(conn):
    """True for a database made by the one-person app: settings has no user_id, or jobs still holds a status."""
    settings = [r[1] for r in conn.execute('PRAGMA table_info(settings)')]
    jobs = [r[1] for r in conn.execute('PRAGMA table_info(jobs)')]
    return (bool(settings) and 'user_id' not in settings) or 'status' in jobs


def connect(path, user_id=None):
    if path != ':memory:':
        os.makedirs(os.path.dirname(path), exist_ok=True)
    conn = sqlite3.connect(path, timeout=10, factory=Connection)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA journal_mode = WAL')
    conn.execute('PRAGMA busy_timeout = 5000')
    if is_legacy(conn):
        conn.close()
        raise LegacyDatabase(f'{path} is still in the one-person shape. Back it up, then run: '
                             'python -m server.multi_user_migrate --db PATH --admin-name NAME --admin-email EMAIL')
    for name in ('schema.sql', 'users.sql'):
        with open(os.path.join(ROOT, 'db', name), encoding='utf-8') as f:
            conn.executescript(f.read())
    migrate(conn)
    conn.uid = user_id
    return conn


def migrate(conn):
    """db/migrate.sql, then db/queue.sql (which gives every job without a queue position its place), for every person.
    The dashboard does the same in db.js."""
    for name in ('migrate.sql', 'queue.sql'):
        with open(os.path.join(ROOT, 'db', name), encoding='utf-8') as f:
            conn.executescript(f.read())
    conn.commit()
    allow_cover_letter_files(conn)
    add_columns(conn)
    remove_ai_bank_entries(conn)


def remove_ai_bank_entries(conn):
    """Once per database: deletes the answer-bank entries that came from the AI, for every person (the owner's words,
    2026-12-14): the ones it saved by itself (auto) and the ones approved on the old review list (reviewed_...). The
    whole database is copied next to itself first. PRAGMA user_version 1 marks it done."""
    if conn.execute('PRAGMA user_version').fetchone()[0] >= 1:
        return
    conn.execute('BEGIN IMMEDIATE')
    try:
        if conn.execute('PRAGMA user_version').fetchone()[0] < 1:  # another program may have just done it
            ours = r"json_extract(data, '$.auto') = 1 OR id LIKE 'reviewed\_%' ESCAPE '\'"
            count = conn.execute(f'SELECT COUNT(*) FROM answer_bank /* every person */ WHERE {ours}').fetchone()[0]
            if count:
                backup = back_up(conn, 'before-ai-answer-cleanup')
                conn.execute(f'DELETE FROM answer_bank /* every person */ WHERE {ours}')
                print(f'Removed {count} AI answers from the answer bank. Backup: {backup}', flush=True)
            conn.execute('PRAGMA user_version = 1')
        conn.commit()
    except BaseException:
        conn.rollback()
        raise


def back_up(conn, why):
    """Copies the database, as last committed, to <path>.backup-<date>-<why>. Returns that path (None in memory)."""
    path = conn.execute('PRAGMA database_list').fetchone()[2]
    if not path:
        return None
    target = f'{path}.backup-{datetime.now():%Y-%m-%d}-{why}'
    source, copy = sqlite3.connect(path, timeout=10), sqlite3.connect(target)
    try:
        source.backup(copy)
    finally:
        source.close()
        copy.close()
    return target


def add_columns(conn):
    """Columns added after their table was first made (db/added-columns.json, which the dashboard reads too)."""
    with open(os.path.join(ROOT, 'db', 'added-columns.json'), encoding='utf-8') as f:
        columns = json.load(f)['columns']
    for table, column, kind in columns:
        have = {r[1] for r in conn.execute(f'PRAGMA table_info({table})')}
        if have and column not in have:
            try:
                conn.execute(f'ALTER TABLE {table} ADD COLUMN {column} {kind}')
            except sqlite3.OperationalError as e:
                if 'duplicate column' not in str(e):  # the dashboard added it a moment ago
                    raise
    conn.commit()


def allow_cover_letter_files(conn):
    """user_files learned a new kind, cover_letter (Getting started). SQLite can't change a CHECK in place, so a table
    made before is copied into the new shape once, every row kept."""
    row = conn.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'user_files'").fetchone()
    if not row or "'cover_letter'" in row[0]:
        return
    conn.executescript("""BEGIN;
        CREATE TABLE user_files_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id TEXT NOT NULL REFERENCES users (id),
          kind TEXT NOT NULL CHECK (kind IN ('template', 'resume_pdf', 'experience', 'answer_style', 'answer_bank', 'cover_letter')),
          file_name TEXT NOT NULL,
          size INTEGER NOT NULL,
          sha256 TEXT NOT NULL,
          path TEXT NOT NULL,
          uploaded_at TEXT NOT NULL,
          replaced_at TEXT
        );
        INSERT INTO user_files_new (id, user_id, kind, file_name, size, sha256, path, uploaded_at, replaced_at)
          SELECT id, user_id, kind, file_name, size, sha256, path, uploaded_at, replaced_at FROM user_files /* every person */;
        DROP TABLE user_files;
        ALTER TABLE user_files_new RENAME TO user_files;
        CREATE INDEX IF NOT EXISTS user_files_user ON user_files (user_id, kind);
        COMMIT;""")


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


# ---------- people ----------
def person_for_key_hash(conn, key_hash):
    """The approved person whose key has this fingerprint, or None. Reads users only: no person needed yet."""
    if not key_hash:
        return None
    return conn.execute("SELECT id, name, role, status FROM users WHERE (key_hash = ? OR ext_key_hash = ?) AND status = 'approved'",
                        (key_hash, key_hash)).fetchone()


def person(conn, user_id):
    return conn.execute('SELECT * FROM users WHERE id = ?', (user_id,)).fetchone()


def admin_without_key(conn):
    """The admin, when they have no key fingerprint yet (just after the migration): their copy's key becomes theirs."""
    return conn.execute("SELECT id FROM users WHERE role = 'admin' AND status = 'approved' AND key_hash IS NULL ORDER BY created_at LIMIT 1").fetchone()


def first_admin(conn, name, email):
    """A new install's admin, made the way the migration tool makes one (their password is set later with gateway
    set-password). Returns the new id, or None when the database already has an admin: it never gets a second."""
    admin_id = str(uuid.uuid4())
    added = conn.execute("""INSERT INTO users (id, name, email, role, status, password_hash, created_at, decided_at, folder)
                            SELECT ?, ?, ?, 'admin', 'approved', '!', ?, ?, '.'
                            WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin')""",
                         (admin_id, name, email, now(), now())).rowcount
    conn.commit()
    return admin_id if added else None


def set_key_hash(conn, user_id, key_hash):
    conn.execute('UPDATE users SET key_hash = ?, key_created_at = ? WHERE id = ?', (key_hash, now(), user_id))
    conn.commit()


def seen(conn, user_id, ip):
    """Last seen, at most once a minute per person (every request would be a write)."""
    conn.execute("""UPDATE users SET last_seen_at = ?, last_seen_ip = ? WHERE id = ?
                    AND (last_seen_at IS NULL OR last_seen_at < ?)""",
                 (now(), ip, user_id, (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()))
    conn.commit()


def log_activity(conn, action, target=None, detail=None, ip=None, via=None):
    """One line of who did what. detail is short JSON; never passwords, keys, codes or file contents. The caller commits."""
    conn.execute('INSERT INTO user_activity (user_id, at, action, target, detail, ip, via) VALUES (?, ?, ?, ?, ?, ?, ?)',
                 (uid(conn), now(), action, target, json.dumps(detail, ensure_ascii=False)[:2000] if detail is not None else None, ip, via))


def note_device(conn, device, version=None, browser=None, system=None, ip=None):
    """The extension that sent this request. device is the random id the extension made for itself."""
    if not device:
        return
    stamp = now()
    conn.execute("""INSERT INTO user_devices (user_id, device, first_seen_at, last_seen_at, last_ip, extension_version, browser, system)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(user_id, device) DO UPDATE SET last_seen_at = excluded.last_seen_at, last_ip = excluded.last_ip,
                      extension_version = COALESCE(excluded.extension_version, extension_version),
                      browser = COALESCE(excluded.browser, browser), system = COALESCE(excluded.system, system)""",
                 (uid(conn), str(device)[:64], stamp, stamp, ip, version, browser, system))
    conn.commit()


# ---------- settings ----------
def get_settings(conn):
    stored = {r['key']: json.loads(r['value']) for r in conn.execute('SELECT key, value FROM settings WHERE user_id = ?', (uid(conn),))}
    return {**DEFAULT_SETTINGS, **stored}


def set_setting(conn, key, value):
    conn.execute('INSERT INTO settings (user_id, key, value) VALUES (?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value',
                 (uid(conn), key, json.dumps(value)))
    conn.commit()


# ---------- jobs ----------
# A posting with this person's own state for it (status, queue place). Postings are shared; the state is theirs.
JOB = """SELECT j.*, u.status, u.manual_only, u.queue_position, u.source, u.search_url, d.description, d.tech_stack
         FROM jobs j LEFT JOIN user_jobs u ON u.url = j.url AND u.user_id = ? LEFT JOIN job_details d ON d.url = j.url"""


def find_job(conn, url):
    """The job whose posting or apply URL is this one, with its description and this person's state, or None."""
    key = job_url_key(url)
    if not key:
        return None
    exact = conn.execute(JOB + ' WHERE j.url = ? OR j.apply_url = ?', (uid(conn), url, url)).fetchone()
    if exact:
        return exact
    for row in conn.execute(JOB, (uid(conn),)):
        if key in (job_url_key(row['url']), job_url_key(row['apply_url'])):
            return row
    return None


def set_job_status(conn, url, status, closed=False):
    """This person's status for a posting, made for them if they had none (a job found by someone else, or applied to
    from the extension). closed=True also closes the posting for everyone: it's gone from the site. The caller commits."""
    stamp = now()
    conn.execute("""INSERT INTO user_jobs (user_id, url, status, added_at, updated_at) VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(user_id, url) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at""",
                 (uid(conn), url, status, stamp, stamp))
    if closed:
        conn.execute('UPDATE jobs SET closed_at = ? WHERE url = ?', (stamp, url))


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


def company_key(company, ats, board):
    """What the per-company limit counts by: the company's name, or for a job with no name, its own board (lever/gamma)."""
    return (company or '').lower() or f'{ats}/{board}'


def applied_recently(conn):
    """(total submitted in the last 24 hours, the same per company), for this person."""
    # Every application that reached Submit, whatever happened after it (an email code step still sent it).
    rows = conn.execute("""SELECT a.company, j.ats, j.board FROM applications a LEFT JOIN jobs j ON j.url = a.job_url
                           WHERE a.user_id = ? AND a.submitted_at >= ?""", (uid(conn), _day_start())).fetchall()
    return len(rows), dict(Counter(company_key(r['company'], r['ats'], r['board']) for r in rows))


def queue_stats(conn):
    """This person's eligible jobs, in the order they should be applied to, plus why others are held back."""
    settings = get_settings(conn)
    placeholders = ','.join('?' * len(QUEUE_ATS))
    rows = conn.execute(f"""
        SELECT j.url, j.apply_url, j.ats, j.board, j.company, j.title, u.status, j.first_seen, u.queue_position, d.description, d.tech_stack
        FROM user_jobs u JOIN jobs j ON j.url = u.url LEFT JOIN job_details d ON d.url = j.url
        WHERE u.user_id = ? AND j.closed_at IS NULL AND u.manual_only = 0 AND j.region = 'us' AND u.status IN ('New', 'ReadyToApply')
          AND j.ats IN ({placeholders}) AND j.apply_url LIKE 'http%'""", (uid(conn), *QUEUE_ATS)).fetchall()
    matching = [r for r in rows if title_matches(r['title'], settings['title_include'], settings['title_exclude'])]
    ready = [r for r in matching if r['description'] and not skip_reason(settings, r['description'])]
    # The dashboard's Custom order: ReadyToApply first, then the rest, each by queue position. A job added without a
    # position (only by something outside the app) goes last.
    ready.sort(key=lambda r: (r['status'] != 'ReadyToApply', r['queue_position'] is None, r['queue_position'] or 0, r['first_seen']))
    waiting = [r for r in matching if not r['description']]
    # Why the rest are held back, so an empty queue can say so (empty_queue_message).
    ruled_out = [r for r in matching if r['description'] and skip_reason(settings, r['description'])]
    return {'ready': ready, 'waiting_description': len(waiting), 'settings': settings,
            'title_mismatch': len(rows) - len(matching), 'ruled_out': len(ruled_out)}


def next_eligible(conn):
    stats = queue_stats(conn)
    _, per_company = applied_recently(conn)
    limit = stats['settings']['per_company_daily_limit']
    taken = dict(per_company)
    for row in stats['ready']:
        company = company_key(row['company'], row['ats'], row['board'])
        if taken.get(company, 0) < limit:
            return row, stats
    return None, stats


def capped_ready_count(conn, stats):
    """How many ready jobs the per-company limit lets through right now."""
    _, per_company = applied_recently(conn)
    limit = stats['settings']['per_company_daily_limit']
    taken, count = dict(per_company), 0
    for row in stats['ready']:
        company = company_key(row['company'], row['ats'], row['board'])
        if taken.get(company, 0) < limit:
            taken[company] = taken.get(company, 0) + 1
            count += 1
    return count


def empty_queue_message(stats):
    if stats['ready']:
        return 'The remaining jobs are held back by the per-company limit for now. Try again tomorrow or run the scraper.'
    if stats['waiting_description']:
        return f"No jobs are ready: {stats['waiting_description']} matching job(s) still need a description. Run Describe on the dashboard."
    # Jobs are there, but the dashboard's own boxes hold them back: say which, not "run the scraper".
    held = []
    if stats.get('title_mismatch'):
        held.append(f"{stats['title_mismatch']} don't match your Job titles to apply to")
    if stats.get('ruled_out'):
        held.append(f"{stats['ruled_out']} are ruled out by the skip boxes (citizenship, clearance and the like)")
    if held:
        return (f"No jobs are ready: of your open U.S. jobs, {' and '.join(held)}. Change those settings on the dashboard, "
                'or run searches for the titles you want.')
    return 'No new unapplied jobs in the database. Run the scraper first.'


def mark_applied(conn, url):
    job = find_job(conn, url)
    if not job:
        return None
    set_job_status(conn, job['url'], 'Applied')
    conn.commit()
    return job


# ---------- AI spending ----------
def spent(conn):
    """What this person's AI calls cost so far, at Anthropic's price."""
    return conn.execute('SELECT COALESCE(SUM(cost_usd), 0) AS total FROM ai_usage WHERE user_id = ?', (uid(conn),)).fetchone()['total']


def spend_limit(conn):
    """The lower of the person's own limit (dashboard setting) and the one the admin set for them, in dollars."""
    own = float(get_settings(conn)['spend_limit_usd'])
    row = conn.execute('SELECT ai_cost_limit_usd FROM users WHERE id = ?', (uid(conn),)).fetchone()
    admin = row['ai_cost_limit_usd'] if row else None
    return min(own, float(admin)) if admin is not None else own


def tokens_left(conn):
    """Tokens left under the admin's token limit for this person, or None for no limit."""
    row = conn.execute('SELECT ai_token_limit, ai_tokens_used FROM users WHERE id = ?', (uid(conn),)).fetchone()
    if not row or row['ai_token_limit'] is None:
        return None
    return row['ai_token_limit'] - row['ai_tokens_used']


def wallet(conn, user_id=None):
    """A person's prepaid AI credit in dollars: added (by the admin), charged (their AI use at their price) and left."""
    person = user_id or uid(conn)
    added = conn.execute('SELECT COALESCE(SUM(amount_usd), 0) AS n FROM wallet_credits WHERE user_id = ?', (person,)).fetchone()['n']
    charged = conn.execute('SELECT COALESCE(SUM(charge_usd), 0) AS n FROM billing WHERE user_id = ?', (person,)).fetchone()['n']
    return {'added': added, 'charged': charged, 'left': added - charged}


def wallet_empty(conn):
    """Everyone but the admin needs credit left in their wallet for AI."""
    row = conn.execute('SELECT role FROM users WHERE id = ?', (uid(conn),)).fetchone()
    return bool(row) and row['role'] != 'admin' and wallet(conn)['left'] <= 0


def spend_reached(conn):
    left = tokens_left(conn)
    return spent(conn) >= spend_limit(conn) or (left is not None and left <= 0) or wallet_empty(conn)


def limit_message(conn):
    if wallet_empty(conn):
        return 'Your AI credit is used up. Ask the admin to add credit.'
    left = tokens_left(conn)
    if left is not None and left <= 0:
        return 'Your AI token limit is reached. Ask the admin to raise it.'
    return f'AI spending reached the ${spend_limit(conn):g} limit. Raise it on the dashboard (or ask the admin) to continue.'


def application_ai_calls(conn, job_url, purposes):
    """This person's AI calls of these purposes for this job since its latest application began (docs/no-stop-filler.md,
    step 6). A job with no application yet counts the last hour."""
    if not job_url:
        return 0
    row = conn.execute('SELECT MAX(started_at) AS s FROM applications WHERE user_id = ? AND job_url = ?', (uid(conn), job_url)).fetchone()
    since = (row and row['s']) or (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
    marks = ','.join('?' * len(purposes))
    return conn.execute(f'SELECT COUNT(*) FROM ai_usage WHERE user_id = ? AND job_url = ? AND purpose IN ({marks}) AND created_at >= ?',
                        (uid(conn), job_url, *purposes, since)).fetchone()[0]


def record_ai_usage(conn, purpose, model, input_tokens, output_tokens, cost_usd, job_url=None, kind=None,
                    cached_tokens=0, application_id=None):
    """One AI call for this person: in ai_usage, in their running totals, and in this month's billing row.
    Returns the ai_usage id. The caller commits."""
    stamp = now()
    cur = conn.execute("""INSERT INTO ai_usage (user_id, purpose, kind, model, input_tokens, output_tokens, cached_tokens, cost_usd,
                          job_url, application_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                       (uid(conn), purpose, kind, model, input_tokens, output_tokens, cached_tokens, cost_usd, job_url, application_id, stamp))
    conn.execute('UPDATE users SET ai_tokens_used = ai_tokens_used + ?, ai_cost_usd = ai_cost_usd + ? WHERE id = ?',
                 (input_tokens + output_tokens, cost_usd, uid(conn)))
    conn.execute("""INSERT INTO billing (user_id, month, ai_calls, input_tokens, output_tokens, cached_tokens, cost_usd, charge_usd)
                    VALUES (?, ?, 1, ?, ?, ?, ?, ? * (SELECT price_per_usd FROM users WHERE id = ?))
                    ON CONFLICT(user_id, month) DO UPDATE SET ai_calls = billing.ai_calls + 1,
                      input_tokens = billing.input_tokens + excluded.input_tokens, output_tokens = billing.output_tokens + excluded.output_tokens,
                      cached_tokens = billing.cached_tokens + excluded.cached_tokens, cost_usd = billing.cost_usd + excluded.cost_usd,
                      charge_usd = billing.charge_usd + excluded.charge_usd""",
                 (uid(conn), stamp[:7], input_tokens, output_tokens, cached_tokens, cost_usd, cost_usd, uid(conn)))
    return cur.lastrowid


# ---------- batches ----------
def clean_up_stale(conn):
    """This person's attempts left open by a closed panel. One that reached Submit may have gone through, so it's never retried."""
    conn.execute("UPDATE applications SET status = 'abandoned', ended_at = ? WHERE user_id = ? AND status = 'in_progress'", (now(), uid(conn)))
    conn.execute("""UPDATE applications SET status = 'unconfirmed', ended_at = ?,
                    reason = 'The batch ended right after Submit, so the result is unknown.' WHERE user_id = ? AND status = 'submitting'""", (now(), uid(conn)))
    conn.execute("UPDATE application_runs SET ended_at = ?, end_reason = 'Replaced by a new batch' WHERE user_id = ? AND ended_at IS NULL", (now(), uid(conn)))
    conn.commit()


def start_batch(conn, count, mode):
    clean_up_stale(conn)
    release_abandoned(conn)
    if spend_reached(conn):
        return {'ok': False, 'message': limit_message(conn)}
    stats = queue_stats(conn)
    available = capped_ready_count(conn, stats)
    if not available:
        return {'ok': False, 'message': empty_queue_message(stats)}
    total_recent, _ = applied_recently(conn)
    daily_left = int(stats['settings']['daily_limit']) - total_recent
    if daily_left <= 0:
        return {'ok': False, 'message': f"The daily limit of {stats['settings']['daily_limit']} applications is reached."}
    planned = min(count, available, daily_left)
    cur = conn.execute('INSERT INTO application_runs (user_id, mode, requested, planned, started_at) VALUES (?, ?, ?, ?, ?)',
                       (uid(conn), mode, count, planned, now()))
    conn.commit()
    notice = None
    if planned < count:
        why = f'the daily limit leaves {daily_left}' if planned == daily_left and daily_left < available else f'only {available} job(s) are available'
        notice = f'You asked for {count}, but {why}. Doing {planned}, then stopping.'
    return {'ok': True, 'runId': cur.lastrowid, 'planned': planned, 'available': available, 'notice': notice}


def run_summary(conn, run_id):
    rows = conn.execute('SELECT status, COUNT(*) AS n FROM applications WHERE user_id = ? AND run_id = ? GROUP BY status',
                        (uid(conn), run_id)).fetchall()
    counts = {r['status']: r['n'] for r in rows}
    return {'processed': sum(counts.values()), **counts}


def end_batch(conn, run_id, reason):
    conn.execute('UPDATE application_runs SET ended_at = ?, end_reason = ? WHERE user_id = ? AND id = ? AND ended_at IS NULL',
                 (now(), reason, uid(conn), run_id))
    conn.commit()
    summary = run_summary(conn, run_id)
    remaining = capped_ready_count(conn, queue_stats(conn))
    return {'done': True, 'reason': reason, 'summary': summary, 'remaining': remaining}


def next_in_batch(conn, run_id, mode):
    run = conn.execute('SELECT * FROM application_runs WHERE user_id = ? AND id = ?', (uid(conn), run_id)).fetchone()
    if not run:
        return {'done': True, 'reason': 'That batch no longer exists.', 'summary': {}, 'remaining': 0}
    if run_summary(conn, run_id)['processed'] >= run['planned']:
        return end_batch(conn, run_id, 'Finished the batch.')
    if spend_reached(conn):
        return end_batch(conn, run_id, limit_message(conn) + ' Stopped.')
    job, stats = next_eligible(conn)
    if not job:
        return end_batch(conn, run_id, empty_queue_message(stats))
    cur = conn.execute("""INSERT INTO applications (user_id, run_id, job_url, apply_url, company, title, mode, status, started_at)
                          VALUES (?, ?, ?, ?, ?, ?, ?, 'in_progress', ?)""",
                       (uid(conn), run_id, job['url'], job['apply_url'], job['company'], job['title'], mode, now()))
    # Held here so a stopped batch can't offer it twice; finish_application sets the real status.
    set_job_status(conn, job['url'], 'Applying')
    conn.commit()
    return {'done': False, 'applicationId': cur.lastrowid, 'applyUrl': form_url(job['ats'], job['apply_url']), 'jobUrl': job['url'],
            'company': job['company'], 'title': job['title'], 'platform': PLATFORM_NAMES.get(job['ats'], job['ats']),
            'position': run_summary(conn, run_id)['processed'], 'planned': run['planned']}


def mark_submitting(conn, application_id):
    """Called just before Submit is clicked: from here on the job must never be retried automatically."""
    row = conn.execute('SELECT job_url FROM applications WHERE user_id = ? AND id = ?', (uid(conn), application_id)).fetchone()
    if not row:
        return False
    conn.execute("UPDATE applications SET status = 'submitting', submitted_at = ? WHERE user_id = ? AND id = ?",
                 (now(), uid(conn), application_id))
    set_job_status(conn, row['job_url'], 'Unconfirmed')
    conn.commit()
    return True


def finish_application(conn, application_id, outcome, reason, answers, resume_source=None):
    if outcome not in OUTCOMES:
        raise ValueError(f'Unknown outcome: {outcome}')
    row = conn.execute('SELECT job_url, submitted_at FROM applications WHERE user_id = ? AND id = ?', (uid(conn), application_id)).fetchone()
    if not row:
        return False
    # Applied or unconfirmed means it was sent, even when you submitted it yourself in Manual mode. A form the site
    # refused with errors after Submit was not sent, so it doesn't count and can be fixed and sent again.
    submitted = row['submitted_at'] or (now() if outcome in ('applied', 'unconfirmed') else None)
    if outcome == 'needs_human' and str(reason or '').startswith(NOT_SENT_REASON):
        submitted = None
    conn.execute("""UPDATE applications SET status = ?, reason = ?, ended_at = ?, resume_source = COALESCE(?, resume_source), submitted_at = ?
                    WHERE user_id = ? AND id = ?""", (outcome, reason, now(), resume_source, submitted, uid(conn), application_id))
    if submitted:
        # Sent, even if a step after Submit (like an email code) still needs you: never queued or offered again.
        set_job_status(conn, row['job_url'], 'Applied' if outcome == 'applied' else 'Unconfirmed')
    elif outcome == 'closed':
        # The posting is gone from the site: closed for everyone, and New again in this person's list.
        set_job_status(conn, row['job_url'], 'New', closed=True)
    else:
        set_job_status(conn, row['job_url'], JOB_STATUS[outcome])
    if answers:  # none sent (a Workday run): the answers its record logged stay
        log_answers(conn, application_id, answers)
    conn.commit()
    return True


def log_answers(conn, application_id, answers):
    """The application's answer log, replaced by these answers."""
    conn.execute('DELETE FROM application_answers WHERE user_id = ? AND application_id = ?', (uid(conn), application_id))
    for a in answers or []:
        source = str(a.get('source') or 'none')
        conn.execute("""INSERT INTO application_answers
                        (user_id, application_id, question, kind, options, answer, source, entry_id, required, note, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                     (uid(conn), application_id, str(a.get('question') or ''), a.get('kind'), json.dumps(a.get('options') or []),
                      str(a.get('answer') or ''), source, a.get('entryId'), int(bool(a.get('required'))), a.get('note'), now()))
    conn.commit()


def release_abandoned(conn):
    """This person's jobs held by an attempt that never reached Submit go back in their queue."""
    conn.execute("""UPDATE user_jobs SET status = 'New', updated_at = ? WHERE user_id = ? AND status = 'Applying' AND url NOT IN
                    (SELECT job_url FROM applications WHERE user_id = ? AND status IN ('in_progress', 'submitting'))""",
                 (now(), uid(conn), uid(conn)))
    conn.commit()


# ---------- answer bank ----------
# The name entries come from users.name: only the admin changes them (docs/multi-user.md, "The locked name").
LOCKED_BANK = {'first_name', 'last_name', 'full_name', 'preferred_name', 'legal_name'}


def get_bank(conn):
    return {r['id']: json.loads(r['data']) for r in conn.execute('SELECT id, data FROM answer_bank WHERE user_id = ?', (uid(conn),))}


def upsert_bank(conn, entries, deleted=(), admin=False):
    """Saves this person's bank entries. Name entries are locked: for anyone but the admin they are left as they are
    (not refused: the extension syncs the whole bank). Returns the ids left alone."""
    locked = set() if admin else LOCKED_BANK
    skipped = sorted(({e['id'] for e in entries} | set(deleted)) & locked)
    for e in entries:
        if e['id'] in locked:
            continue
        conn.execute("""INSERT INTO answer_bank (user_id, id, q, answer, data, updated_at) VALUES (?, ?, ?, ?, ?, ?)
                        ON CONFLICT(user_id, id) DO UPDATE SET q = excluded.q, answer = excluded.answer, data = excluded.data,
                          updated_at = excluded.updated_at""",
                     (uid(conn), e['id'], e.get('q') or '', e.get('answer') or '', json.dumps(e, ensure_ascii=False), now()))
    for entry_id in deleted:
        if entry_id not in locked:
            conn.execute('DELETE FROM answer_bank WHERE user_id = ? AND id = ?', (uid(conn), entry_id))
    conn.commit()
    return skipped


# ---------- field recipes (docs/no-stop-filler.md, step 5) ----------
RECIPE_ACTIONS = ('click', 'type', 'key', 'scroll')


def clean_recipe_steps(steps):
    """The steps as they may be kept: known actions only, an answer only as "{answer}", at most 8."""
    out = []
    for s in (steps if isinstance(steps, list) else [])[:8]:
        if not isinstance(s, dict) or s.get('action') not in RECIPE_ACTIONS:
            return None
        path = s.get('path') if isinstance(s.get('path'), list) else []
        step = {'action': s['action'], 'where': 'popup' if s.get('where') == 'popup' else 'field',
                'path': [int(i) for i in path[:20] if isinstance(i, int) and 0 <= i < 500], 'role': str(s.get('role') or '')[:30],
                'text': str(s.get('text') or '')[:120], 'key': str(s.get('key') or '')[:12]}
        if s['action'] == 'type' and step['text'] != '{answer}':
            return None  # typed words are the answer, kept as a placeholder: never the person's own words
        out.append(step)
    return out or None


def get_recipe(conn, site, signature):
    row = conn.execute('SELECT steps FROM field_recipes WHERE user_id = ? AND site = ? AND signature = ?', (uid(conn), site, signature)).fetchone()
    if not row:
        return None
    conn.execute('UPDATE field_recipes SET uses = uses + 1 WHERE user_id = ? AND site = ? AND signature = ?', (uid(conn), site, signature))
    conn.commit()
    return json.loads(row['steps'])


def save_recipe(conn, site, signature, steps, question=''):
    steps = clean_recipe_steps(steps)
    if not site or not signature or not steps:
        return False
    conn.execute("""INSERT INTO field_recipes (user_id, site, signature, question, steps, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(user_id, site, signature) DO UPDATE SET steps = excluded.steps, question = excluded.question, updated_at = excluded.updated_at""",
                 (uid(conn), site[:200], signature[:200], question[:300], json.dumps(steps), now(), now()))
    conn.commit()
    return True


def forget_recipe(conn, site, signature):
    conn.execute('DELETE FROM field_recipes WHERE user_id = ? AND site = ? AND signature = ?', (uid(conn), site, signature))
    conn.commit()


# ---------- resumes ----------
def log_resume(conn, job_url, company, role, tech_stack, folder_path, source, jd, context_key=None):
    conn.execute("""INSERT INTO resumes (user_id, job_url, company, role, tech_stack, folder_path, source, job_description, created_at, context_key)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                 (uid(conn), job_url, company, role, tech_stack, folder_path, source, jd, now(), context_key))
    conn.commit()


def saved_resume(conn, job_url, context_key):
    """This person's newest tailored resume for this job made from exactly the same inputs, as (folder, created_at), or None."""
    if not job_url or not context_key:
        return None
    return conn.execute("""SELECT folder_path, created_at FROM resumes WHERE user_id = ? AND job_url = ? AND source = 'tailored'
                           AND context_key = ? ORDER BY id DESC LIMIT 1""", (uid(conn), job_url, context_key)).fetchone()
