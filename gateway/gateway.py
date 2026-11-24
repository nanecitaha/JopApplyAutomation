#!/usr/bin/env python3
"""The sign-in front door for Job Apply: several people on one app, each reaching only their own (docs/multi-user.md).

People ask for access on its Request access page; the admin approves them on its Admin page; then they sign in with
their email and password, and reach their own dashboard. Their Account page shows
their status and the Chromes their Smart Filler signed in on, takes their uploads, and shows their AI use. Their key
for Smart Filler is made when they're approved, never shown to them, and shown to admins (docs/phase-2-extension.md). Everyone is in the one database's users table; every sign-in attempt is in user_sign_ins.

It passes a signed-in person's requests to the dashboard on 127.0.0.1, naming them with its own secret
(private/gateway-secret), never with a cookie or anything the browser sent. It listens on 127.0.0.1 only. HTTPS comes
from a reverse proxy in front of it (Caddy), the only thing open to the internet. Standard library only.

    python gateway/gateway.py set-password EMAIL           (the admin's first, after the migration)
    python gateway/gateway.py serve --public-origin https://jobs.example.com [--listen 127.0.0.1:8470]
    python gateway/gateway.py list | unlock EMAIL
"""
import argparse
import base64
import email.parser
import email.policy
import getpass
import hashlib
import hmac
import html
import http.client
import json
import os
import re
import secrets
import sqlite3
import sys
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlsplit

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GATEWAY_HEADER = 'X-Job-Apply-Gateway'
USER_HEADER = 'X-Job-Apply-User'
SESSION_COOKIE = '__Host-ja_gw'
LOGIN_COOKIE = '__Host-ja_gw_login'
IDLE_SECONDS = 8 * 3600            # signed out after this long without a request
SESSION_SECONDS = 7 * 24 * 3600    # and after this long in any case
MAX_FAILS = 5                      # wrong sign-ins in a row before a person is locked
LOCK_SECONDS = 15 * 60
IP_FAILS = 20                      # wrong sign-ins (or access requests) from one address in IP_WINDOW before it's refused
IP_WINDOW = 15 * 60
MIN_PASSWORD = 12
PASSWORD_RULE = f'at least {MIN_PASSWORD} characters, with an upper case letter, a lower case letter, a number and a special character'


def password_problem(password):
    """What a new password is missing, or None when it is good enough."""
    password = password or ''
    missing = [what for what, ok in (
        (f'{MIN_PASSWORD} characters', len(password) >= MIN_PASSWORD),
        ('an upper case letter', any(c.isupper() for c in password)),
        ('a lower case letter', any(c.islower() for c in password)),
        ('a number', any(c.isdigit() for c in password)),
        ('a special character', any(not c.isalnum() and not c.isspace() for c in password)),
    ) if not ok]
    return f'The password needs {", ".join(missing)}.' if missing else None
MAX_BODY = 10_000_000
SCRYPT = {'n': 2 ** 15, 'r': 8, 'p': 1}
EMAIL = re.compile(r'^[^@\s<>"]{1,64}@[^@\s<>"]{1,190}\.[^@\s<>"]{2,}$')
HOP_BY_HOP = {'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer',
              'transfer-encoding', 'upgrade', 'content-length', 'set-cookie'}
FORWARDED_REQUEST_HEADERS = ('content-type', 'accept', 'accept-language', 'user-agent', 'range', 'if-none-match',
                             'if-modified-since')
SECURITY_HEADERS = {
    'Strict-Transport-Security': 'max-age=31536000',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    # Not no-referrer: with it, browsers send "Origin: null" on form posts, and the form's Origin check fails.
    'Referrer-Policy': 'same-origin',
}
# What a person may upload on their Account page, where it goes in their folder, and what it must look like.
UPLOADS = {
    'template': ('Resume template (.docx)', ('.docx',), 'private/Template.docx', lambda b: b[:2] == b'PK'),
    'resume_pdf': ('Backup resume (.pdf)', ('.pdf',), 'private/resume-backup.pdf', lambda b: b[:5] == b'%PDF-'),
    'experience': ('Work and school history (experience.json)', ('.json',), 'private/experience.json', 'json'),
    'answer_style': ('How you like answers written (.md or .txt)', ('.md', '.txt'), 'private/answer-style.md', 'text'),
    'answer_bank': ('Answer bank export (.json)', ('.json',), 'private/answer-bank.json', 'json'),
    'cover_letter': ('Cover letter (.docx)', ('.docx',), 'private/cover-letter.docx', lambda b: b[:2] == b'PK'),
}
LOCKED_BANK = ('first_name', 'last_name', 'full_name', 'legal_name', 'preferred_name')
# The standard Getting started questions everyone must answer (load-questions; Admin > Questions).
STANDARD_QUESTIONS = os.path.join(ROOT, 'gateway', 'standard-questions.json')
DECLINE = "I don't wish to answer"  # offered on every sensitive choice (same words as server/onboarding.py)


def now_iso(t=None):
    return datetime.fromtimestamp(time.time() if t is None else t, timezone.utc).isoformat()


# ---------- passwords and authenticator codes ----------

def hash_password(password):
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, maxmem=128 * 1024 * 1024, dklen=32, **SCRYPT)
    return '$'.join(['scrypt', str(SCRYPT['n']), str(SCRYPT['r']), str(SCRYPT['p']),
                     base64.b64encode(salt).decode(), base64.b64encode(digest).decode()])


def check_password(password, stored):
    try:
        kind, n, r, p, salt, digest = stored.split('$')
        assert kind == 'scrypt'
        got = hashlib.scrypt(password.encode(), salt=base64.b64decode(salt), n=int(n), r=int(r), p=int(p),
                             maxmem=128 * 1024 * 1024, dklen=32)
        return hmac.compare_digest(got, base64.b64decode(digest))
    except (ValueError, AssertionError, TypeError):
        return False


DUMMY_HASH = hash_password(secrets.token_urlsafe(16))  # checked for unknown emails, so they take as long as known ones


def fingerprint(value):
    return hashlib.sha256(str(value).encode()).hexdigest()


def extension_key(secret, user_id, salt):
    """A person's key for Smart Filler (docs/phase-2-extension.md, section 1). Never stored: worked out from the
    gateway's secret and the person's key_salt, so the database alone gives no keys. A new salt is a new key."""
    digest = hmac.new(secret.encode(), f'extension-key:{user_id}:{salt}'.encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).decode().rstrip('=')


DEVICE = re.compile(r'^[A-Za-z0-9_-]{8,64}$')
KEY_HEADER = 'X-Job-Apply-Key'
DEVICE_HEADER = 'X-Job-Apply-Device'
VERSION_HEADER = 'X-Job-Apply-Version'
EXT_CALLS = 240                    # Smart Filler calls per person per minute
# What Smart Filler may reach on the app's server through /ext/ (docs/phase-2-extension.md, section 3). /ext/tailor is the
# server's /tailor. Anything else is 404.
EXT_SERVER = {'/bank', '/bank/upsert', '/tailor', '/generate', '/cover-letter', '/tech-stack', '/ai/answer', '/ai/choose',
              '/ai/repair', '/ai/field-step', '/ai/workday-step', '/job-check', '/job-location', '/filler-for', '/next-job', '/mark-applied', '/batch/start',
              '/batch/next', '/batch/stop', '/spend', '/test',
              '/experience', '/smart-fill/record'}  # Workday in Smart Filler (docs/phase-3-workday.md)
EXT_SERVER_PATTERN = re.compile(r'^/applications/\d{1,12}/(submitting|finish)$')
# These start the Workday filler on the VPS itself: admins only.
EXT_ADMIN_PATTERN = re.compile(r'^/smart-fill/(start|[0-9a-f]{10}|[0-9a-f]{10}/stop)$')


FILLER_DIR = os.path.join(ROOT, 'filler')
STATIC_DIR = os.path.join(ROOT, 'gateway', 'static', 'extension')
# What goes into a person's Smart Filler download: the extension's own files only.
ZIP_SKIP_DIRS = {'test-harness', 'node_modules', '.git', '__pycache__'}
ZIP_SKIP_FILES = {'package.json', 'package-lock.json', '.gitignore', 'connection.json', '.DS_Store', 'sync-finder.mjs', 'sync-engine.mjs'}


def filler_manifest():
    with open(os.path.join(FILLER_DIR, 'manifest.json'), encoding='utf-8') as f:
        return json.load(f)


JOB_DETAILS_MARKER = '{{JOB_DETAILS}}'  # where the job's tech stack goes in a resume template (server/server.py PLACEHOLDER)


def template_has_marker(path, marker=JOB_DETAILS_MARKER):
    """Whether a .docx resume (a path, or its bytes) has the marker, even when Word split it across several runs (the
    XML tags are dropped before looking). Standard library only."""
    import io
    import zipfile
    try:
        with zipfile.ZipFile(io.BytesIO(path) if isinstance(path, bytes) else path) as z:
            xml = z.read('word/document.xml').decode('utf-8', 'replace')
    except (OSError, KeyError, zipfile.BadZipFile):
        return False
    return marker in re.sub(r'<[^>]+>', '', xml)


TEMPLATE_HELP = '''<details open style="max-width:44em;margin:.8em 0"><summary><b>What's a resume template?</b></summary>
<p>Your normal Word resume (.docx) with two markers typed in, so each job gets its own version:</p>
<ul><li><code>{{JOB_DETAILS}}</code> where the job's skills should go, like in your Skills section. For each job it becomes the
tools that job asks for that you have, like "Python, AWS, React".</li>
<li><code>{{LOCATION}}</code> (optional) where your city is, in your contact line. It becomes your city, or the job's city.</li></ul>
<p>Type them exactly like that, with the two curly brackets on each side. Everything else in your resume stays as it is.</p>
<div style="display:flex;gap:1em;flex-wrap:wrap">
<figure style="flex:1;min-width:16em;margin:0"><img src="/gateway/extension/img/template-example.png" alt="A resume template with the two markers highlighted"
 style="width:100%;aspect-ratio:816/520;object-fit:cover;object-position:top;border:1px solid #ccc;border-radius:6px">
<figcaption class="note">Your template, with the markers (highlighted here)</figcaption></figure>
<figure style="flex:1;min-width:16em;margin:0"><img src="/gateway/extension/img/template-tailored.png" alt="The same resume as a company gets it for one job"
 style="width:100%;aspect-ratio:816/520;object-fit:cover;object-position:top;border:1px solid #ccc;border-radius:6px">
<figcaption class="note">What a company gets for a job asking for Python, AWS, PostgreSQL, React and Docker</figcaption></figure></div>
<p><a href="/gateway/extension/sample-template.docx">Download this sample template</a> to see where the markers go.</p></details>'''


def extension_id_of(public_key_b64):
    """Chrome's id for an extension with this manifest key: the first 32 hex digits of the key's SHA-256, as a-p."""
    digest = hashlib.sha256(base64.b64decode(public_key_b64)).hexdigest()[:32]
    return ''.join(chr(ord('a') + int(c, 16)) for c in digest)


def extension_zip(public_origin, key, name):
    """A person's Smart Filler: the extension's files, plus connection.json with the website's address and their key.
    Made in memory for each download; never saved."""
    import io
    import zipfile
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as z:
        for folder, dirs, files in os.walk(FILLER_DIR):
            dirs[:] = sorted(d for d in dirs if d not in ZIP_SKIP_DIRS)
            for file_name in sorted(files):
                if file_name in ZIP_SKIP_FILES:
                    continue
                path = os.path.join(folder, file_name)
                z.write(path, 'smart-filler/' + os.path.relpath(path, FILLER_DIR).replace(os.sep, '/'))
        z.writestr('smart-filler/connection.json', json.dumps({'site': public_origin, 'server': public_origin + '/ext', 'key': key,
                                                               'for': name}, indent=2) + '\n')
    return buffer.getvalue()


# Smart Filler's searches (the dashboard's /ext/crawl/*, finder/src/extCrawl.js).
EXT_DASHBOARD_PATTERN = re.compile(r'^/ext/(crawl/(plan|settings|requests|requests/taken|run/start|run/finish|jobs|boards|apply-links|postings|work)'
                                   r'|accounts/(site|save))$')  # accounts: job-site accounts (docs/site-accounts.md)


def ext_route(path):
    """Where an /ext/ call goes: ('server' | 'dashboard', its path there, admins only?), or None."""
    inner = path[len('/ext'):]
    if inner in EXT_SERVER or EXT_SERVER_PATTERN.fullmatch(inner):
        return 'server', inner, False
    if EXT_ADMIN_PATTERN.fullmatch(inner):
        return 'server', inner, True
    if EXT_DASHBOARD_PATTERN.fullmatch(path):
        return 'dashboard', path, False
    return None


# ---------- the people (users table) ----------

class People:
    """The users table and what is recorded about sign-ins, in the app's one database. One connection, one lock."""

    def __init__(self, db_path, data_dir=None, clock=time.time):
        sys.path.insert(0, os.path.join(ROOT, 'server'))
        import store  # the app's own way of opening the database: schema, and it refuses the old one-person shape
        self.store = store
        self.conn = store.connect(db_path)
        self.conn.close()
        self.conn = sqlite3.connect(db_path, timeout=10, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute('PRAGMA busy_timeout = 5000')
        self.lock = threading.Lock()
        self.data_dir = data_dir or os.path.dirname(os.path.abspath(db_path))
        self.clock = clock

    def one(self, sql, args=()):
        with self.lock:
            return self.conn.execute(sql, args).fetchone()

    def all(self, sql, args=()):
        with self.lock:
            return self.conn.execute(sql, args).fetchall()

    def write(self, sql, args=()):
        with self.lock:
            cur = self.conn.execute(sql, args)
            self.conn.commit()
            return cur

    def by_email(self, address):
        return self.one('SELECT * FROM users WHERE email = ?', ((address or '').strip(),))

    def by_id(self, user_id):
        return self.one('SELECT * FROM users WHERE id = ?', (user_id,))

    @staticmethod
    def stamp(user):
        """Changes when the password, the role or the status change: a session made before is ended. (A new
        key for the extension doesn't sign the web page out.)"""
        return fingerprint('|'.join(str(user[k] or '') for k in ('password_hash', 'status', 'role')))

    def request(self, name, address, password):
        """A new person asking for access: pending, nothing unlocked. Returns their id."""
        name = ' '.join((name or '').split())
        address = (address or '').strip()
        if not (2 <= len(name) <= 80):
            raise ValueError('Enter your full name.')
        if not EMAIL.fullmatch(address):
            raise ValueError('Enter a valid email address.')
        problem = password_problem(password)
        if problem:
            raise ValueError(problem)
        if self.by_email(address):
            raise ValueError('There is already a request or an account for that email.')
        user_id = str(uuid.uuid4())
        self.write("""INSERT INTO users (id, name, email, role, status, password_hash, created_at, folder)
                      VALUES (?, ?, ?, 'user', 'pending', ?, ?, ?)""",
                   (user_id, name, address, hash_password(password), now_iso(self.clock()), f'data/users/{user_id}'))
        return user_id

    def folder(self, user):
        if user['folder'] in ('', '.'):
            return ROOT
        if not re.fullmatch(r'[0-9a-f-]{36}', user['id']):
            raise ValueError('bad id')
        return os.path.join(self.data_dir, 'users', user['id'])

    def activity(self, user_id, action, target=None, detail=None, ip=None, via='dashboard'):
        self.write('INSERT INTO user_activity (user_id, at, action, target, detail, ip, via) VALUES (?, ?, ?, ?, ?, ?, ?)',
                   (user_id, now_iso(self.clock()), action, target, json.dumps(detail)[:2000] if detail is not None else None, ip, via))

    def decide(self, user_id, by, approve, note=None, ip=None, key_secret=None):
        """Approves (folder made, name locked into their answer bank, their Smart Filler key made when the gateway's
        secret is given) or rejects a pending person."""
        user = self.by_id(user_id)
        if not user or user['status'] != 'pending':
            raise ValueError('That request is not waiting any more.')
        stamp = now_iso(self.clock())
        if approve:
            folder = self.folder(user)
            for sub in ('private', 'resumes'):
                os.makedirs(os.path.join(folder, sub), exist_ok=True)
            first, _, last = user['name'].partition(' ')
            with self.lock:
                for entry_id, q, answer in (('first_name', 'First name', first), ('last_name', 'Last name', last or ''),
                                            ('full_name', 'Full name', user['name'])):
                    data = json.dumps({'id': entry_id, 'q': q, 'answer': answer, 'aliases': [q.lower()], 'notAliases': [], 'hints': [],
                                       'verify': False, 'options': [], 'uses': 0, 'locked': True})
                    self.conn.execute("""INSERT INTO answer_bank (user_id, id, q, answer, data, updated_at) VALUES (?, ?, ?, ?, ?, ?)
                                         ON CONFLICT(user_id, id) DO UPDATE SET answer = excluded.answer, data = excluded.data,
                                           updated_at = excluded.updated_at""", (user_id, entry_id, q, answer, data, stamp))
                self.conn.execute("UPDATE users SET status = 'approved', decided_at = ?, decided_by = ?, decision_note = ? WHERE id = ?",
                                  (stamp, by, note, user_id))
                self.conn.commit()
            if key_secret:
                self.make_key(user_id, key_secret, by, ip)
        else:
            self.write("UPDATE users SET status = 'rejected', decided_at = ?, decided_by = ?, decision_note = ? WHERE id = ?",
                       (stamp, by, note, user_id))
        self.activity(by, 'admin.approve' if approve else 'admin.reject', user_id, ip=ip)

    def remove(self, user_id, by, ip=None):
        """Their sign-in, sessions and key stop at once. Their rows stay (for records and billing)."""
        user = self.by_id(user_id)
        if not user or user['role'] == 'admin':
            raise ValueError('That person can not be removed here.')
        stamp = now_iso(self.clock())
        with self.lock:
            self.conn.execute("UPDATE users SET status = 'removed', key_hash = NULL, key_salt = NULL, decided_at = ?, decided_by = ? WHERE id = ?",
                              (stamp, by, user_id))
            self.conn.execute('UPDATE user_devices SET removed_at = ? WHERE user_id = ? AND removed_at IS NULL', (stamp, user_id))
            self.conn.commit()
        self.activity(by, 'admin.remove', user_id, ip=ip)

    def rename(self, user_id, name, by, ip=None):
        """The admin changes a person's locked name (and so their name answers)."""
        name = ' '.join((name or '').split())
        if not (2 <= len(name) <= 80):
            raise ValueError('Enter the full name.')
        first, _, last = name.partition(' ')
        with self.lock:
            self.conn.execute('UPDATE users SET name = ? WHERE id = ?', (name, user_id))
            for entry_id, answer in (('first_name', first), ('last_name', last), ('full_name', name)):
                self.conn.execute('UPDATE answer_bank SET answer = ?, data = json_set(data, \'$.answer\', ?), updated_at = ? WHERE user_id = ? AND id = ?',
                                  (answer, answer, now_iso(self.clock()), user_id, entry_id))
            self.conn.commit()
        self.activity(by, 'admin.rename', user_id, ip=ip)

    def set_price(self, user_id, price, by, ip=None):
        """What a person pays per dollar of AI cost. Their wallet is charged at it from then on."""
        try:
            price = float(price)
        except (TypeError, ValueError):
            raise ValueError('The price is a number, like 1 or 1.5.')
        if price < 0:
            raise ValueError('The price is 0 or more.')
        self.write('UPDATE users SET price_per_usd = ? WHERE id = ?', (price, user_id))
        self.activity(by, 'admin.price', user_id, {'price': price}, ip=ip)

    def wallet(self, user_id):
        """Prepaid AI credit in dollars: added by the admin, charged for AI use (cost x price), and left."""
        added = self.one('SELECT COALESCE(SUM(amount_usd), 0) AS n FROM wallet_credits WHERE user_id = ?', (user_id,))['n']
        charged = self.one('SELECT COALESCE(SUM(charge_usd), 0) AS n FROM billing WHERE user_id = ?', (user_id,))['n']
        return {'added': added, 'charged': charged, 'left': added - charged}

    def change_credit(self, user_id, amount, add, by, ip=None):
        """The admin adds dollars to a person's wallet, or takes them back."""
        try:
            amount = round(float(amount), 2)
        except (TypeError, ValueError):
            raise ValueError('Enter an amount in dollars, like 5 or 2.50.')
        if not 0 < amount <= 10000:
            raise ValueError('Enter an amount above $0.')
        if not self.by_id(user_id):
            raise ValueError('bad id')
        amount = amount if add else -amount
        self.write('INSERT INTO wallet_credits (user_id, amount_usd, at, by_user) VALUES (?, ?, ?, ?)', (user_id, amount, now_iso(self.clock()), by))
        self.activity(by, 'admin.credit', user_id, {'usd': amount}, ip=ip)
        return self.wallet(user_id)

    # ---------- Getting started (docs/onboarding-and-messages.md) ----------

    def questions(self, published_only=True):
        where = 'WHERE published_at IS NOT NULL ' if published_only else ''
        return [dict(r, options=json.loads(r['options'] or '[]'), bank_ids=json.loads(r['bank_ids'] or '[]'))
                for r in self.all(f'SELECT * FROM onboarding_questions {where}ORDER BY position, id')]

    def answers(self, user_id):
        return {r['question_id']: r['answer'] for r in self.all('SELECT question_id, answer FROM onboarding_answers WHERE user_id = ?', (user_id,))}

    def has_file(self, user_id, kind):
        return bool(self.one('SELECT 1 FROM user_files WHERE user_id = ? AND kind = ? AND replaced_at IS NULL', (user_id, kind)))

    def start_state(self, user):
        """Where a person is in Getting started. The admin is always 'done'. In order:
        'files' (their resume and cover letter), 'resume' (read the resume with the AI, or answer by hand), 'review'
        (check what the AI drafted from it), 'questions' (the ones still open), 'done'. Someone who finished before
        new required questions were published goes through the steps they're missing before the dashboard again."""
        if user['role'] == 'admin':
            return 'done'
        row = self.one('SELECT completed_at, questions_done_at, prefilled_at, setup_at FROM onboarding WHERE user_id = ?', (user['id'],))
        if not self.has_file(user['id'], 'template') or not self.has_file(user['id'], 'cover_letter'):
            return 'files'
        given = self.answers(user['id'])
        open_ = [q for q in self.questions() if not given.get(q['id'])]
        if not (row and row['prefilled_at']) and any(q.get('from_resume') for q in open_):
            return 'resume'
        if self.one("SELECT 1 FROM onboarding_drafts WHERE user_id = ? AND status = 'draft'", (user['id'],)):
            return 'review'
        # Required ones must be answered; optional ones are still shown once, until they've been through the list.
        if any(q['required'] for q in open_) or (open_ and not (row and row['questions_done_at'])):
            return 'questions'
        # Last: their job search set up from their resume and answers, checked once (also by people who finished before).
        if not (row and row['setup_at']):
            return 'setup'
        return 'done'

    # ----- the last step: set up their job search from resume and answers -----

    def setup_draft(self, user_id):
        row = self.one("SELECT data, note FROM onboarding_setup WHERE user_id = ? AND status = 'draft'", (user_id,))
        return {**json.loads(row['data']), 'note': row['note']} if row else None

    def settings_of(self, user_id):
        return {r['key']: json.loads(r['value']) for r in self.all('SELECT key, value FROM settings WHERE user_id = ?', (user_id,))}

    def set_setting(self, user_id, key, value):
        self.write('INSERT INTO settings (user_id, key, value) VALUES (?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value',
                   (user_id, key, json.dumps(value)))

    def apply_setup(self, user, form, ip=None):
        """What they confirmed on the "I set these up for you" page: settings, saved searches and their work history file.
        A work history file they already have is never replaced. Returns what was saved, in words."""
        draft = self.setup_draft(user['id'])
        if not draft:
            raise ValueError('There is nothing to set up any more. Reload the page.')
        uid, done = user['id'], []
        terms = lambda v: [t for t in dict.fromkeys(' '.join(x.split()).lower() for x in str(v or '').split(',')) if t][:20]
        if form.get('keep_standard'):
            self.set_setting(uid, 'standard_answers', str(form.get('standard_answers') or '').strip()[:5000])
            done.append('standard answers')
        self.set_setting(uid, 'title_include', terms(form.get('title_include')))
        self.set_setting(uid, 'title_exclude', terms(form.get('title_exclude')))
        self.set_setting(uid, 'skip_citizen_required', bool(form.get('skip_citizen_required')))
        self.set_setting(uid, 'skip_clearance_required', bool(form.get('skip_clearance_required')))
        self.set_setting(uid, 'home_location', ' '.join(str(form.get('home_location') or '').split())[:120])
        # Used only when a form has no "decline" option (docs/no-stop-filler.md, rule 3). Only the listed choices are kept.
        fallbacks = {k: str(form.get(f'eeo_{k}') or '') for k in EEO_FALLBACK_CHOICES}
        self.set_setting(uid, 'eeo_fallbacks', {k: v for k, v in fallbacks.items() if v in EEO_FALLBACK_CHOICES[k]})
        file_name = re.sub(r'[^A-Za-z0-9_.-]+', '_', str(form.get('file_name') or '').strip())[:80]
        if file_name:
            self.set_setting(uid, 'file_name', file_name if file_name.lower().endswith('.docx') else file_name + '.docx')
        done.append('job titles and filters')
        stamp = now_iso(self.clock())
        kept = 0
        for n, s in enumerate(draft.get('searches') or []):
            if form.get(f'search_{n}'):
                kept += self.write('INSERT OR IGNORE INTO saved_searches (user_id, label, url, max_jobs, created_at) VALUES (?, ?, ?, 50, ?)',
                                   (uid, s['label'][:120], s['url'], stamp)).rowcount
        if kept:
            done.append(f'{kept} saved search{"" if kept == 1 else "es"}')
        if form.get('keep_experience') and draft.get('experience') and not self.has_file(uid, 'experience'):
            self.save_upload(user, 'experience', 'experience.json', json.dumps(draft['experience'], indent=2, ensure_ascii=False).encode(), ip=ip)
            done.append('your work history')
        self.write("UPDATE onboarding_setup SET status = 'applied', decided_at = ? WHERE user_id = ?", (stamp, uid))
        self.begin(uid)
        self.write('UPDATE onboarding SET setup_at = ? WHERE user_id = ?', (stamp, uid))
        self.activity(uid, 'getting_started.setup', detail={'saved': done}, ip=ip)
        return done

    # ----- their resume template made from the resume they have (server/resume_builder.py) -----

    def resume_draft(self, user_id):
        """Their resume's fields while they edit them: {'data', 'status' (draft | built | used), 'source', 'built_at'}."""
        row = self.one("SELECT data, status, source, built_at FROM onboarding_resume WHERE user_id = ? AND status != 'used'", (user_id,))
        return {**dict(row), 'data': json.loads(row['data'])} if row else None

    def private_path(self, user, name):
        return os.path.join(self.folder(user), 'private', name)

    def save_resume_source(self, user, file_name, data, ip=None):
        """The resume they have: a PDF becomes their backup resume (and is read from), a .docx that already has the
        markers becomes their template, any other .docx is kept to be read from. Returns 'pdf', 'template' or 'docx'."""
        lower = (file_name or '').lower()
        if lower.endswith('.pdf'):
            self.save_upload(user, 'resume_pdf', file_name, data, ip=ip)
            return 'pdf'
        if not lower.endswith('.docx') or data[:2] != b'PK':
            raise ValueError('Your resume must be a PDF or a Word (.docx) file.')
        if template_has_marker(data):
            self.save_upload(user, 'template', file_name, data, ip=ip)
            return 'template'
        path = self.private_path(user, 'resume-source.docx')
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path + '.part', 'wb') as f:
            f.write(data)
        os.replace(path + '.part', path)
        self.activity(user['id'], 'file.upload', 'resume_source', {'size': len(data)}, ip=ip)
        return 'docx'

    def use_built_resume(self, user, ip=None):
        """The template built from their fields becomes their template."""
        path = self.private_path(user, 'template-built.docx')
        if not os.path.isfile(path):
            raise ValueError('There is no built resume to use. Build it again.')
        with open(path, 'rb') as f:
            self.save_upload(user, 'template', 'Template.docx', f.read(), ip=ip)
        self.write("UPDATE onboarding_resume SET status = 'used' WHERE user_id = ?", (user['id'],))

    def edit_resume_again(self, user_id):
        self.write("UPDATE onboarding_resume SET status = 'draft' WHERE user_id = ? AND status = 'built'", (user_id,))

    def skip_setup(self, user_id):
        self.begin(user_id)
        stamp = now_iso(self.clock())
        self.write("UPDATE onboarding_setup SET status = 'skipped', decided_at = ? WHERE user_id = ? AND status = 'draft'", (stamp, user_id))
        self.write('UPDATE onboarding SET setup_at = ? WHERE user_id = ? AND setup_at IS NULL', (stamp, user_id))

    def complete_if_ready(self, user):
        """Marks Getting started done when nothing is left. True when it was finished just now (the first time)."""
        if self.start_state(user) != 'done' or user['role'] == 'admin':
            return False
        self.begin(user['id'])
        stamp = now_iso(self.clock())
        cur = self.write('UPDATE onboarding SET completed_at = ?, questions_done_at = COALESCE(questions_done_at, ?) WHERE user_id = ? AND completed_at IS NULL',
                         (stamp, stamp, user['id']))
        if cur.rowcount:
            self.activity(user['id'], 'getting_started.done')
        return bool(cur.rowcount)

    def skip_resume_reading(self, user_id):
        """They'd rather answer the questions themselves."""
        self.begin(user_id)
        self.write('UPDATE onboarding SET prefilled_at = ? WHERE user_id = ? AND prefilled_at IS NULL', (now_iso(self.clock()), user_id))

    def drafts(self, user_id):
        return [dict(r, options=json.loads(r['options'] or '[]')) for r in
                self.all("SELECT * FROM onboarding_drafts WHERE user_id = ? AND status = 'draft' ORDER BY question_id IS NULL, id", (user_id,))]

    def save_review(self, user, form, ip=None):
        """What they confirmed on the "from your resume" page. An answer to one of the questions is saved like any
        answer (and fills its answer bank entries); an extra question's answer goes into their answer bank as its own
        entry. An emptied answer isn't kept: that question is asked later, an extra one is dropped. Returns how many kept."""
        drafts = self.drafts(user['id'])
        for d in drafts:  # check everything first, so one wrong choice saves nothing
            value = ' '.join(str(form.get(f'd{d["id"]}') or '').split())
            if value and d['kind'] == 'yes_no' and value not in ('Yes', 'No'):
                raise ValueError(f'{d["question"]}: choose Yes or No.')
            if value and d['kind'] == 'choice' and value not in d['options']:
                raise ValueError(f'{d["question"]}: choose one of the choices.')
        kept = 0
        stamp = now_iso(self.clock())
        for d in drafts:
            value = ' '.join(str(form.get(f'd{d["id"]}') or '').split())[:300]
            if value and d['question_id']:
                self.save_answer(user, d['question_id'], [value], ip)
            elif value:
                bank_id = f'resume_{d["id"]}'
                data = {'id': bank_id, 'q': d['question'], 'answer': value, 'aliases': [d['question'].lower()], 'notAliases': [],
                        'hints': [], 'options': ['Yes', 'No'] if d['kind'] == 'yes_no' else [], 'verify': False, 'uses': 0,
                        'createdAt': stamp, 'updatedAt': stamp, 'source': 'resume'}
                self.write("""INSERT INTO answer_bank (user_id, id, q, answer, data, updated_at) VALUES (?, ?, ?, ?, ?, ?)
                              ON CONFLICT(user_id, id) DO UPDATE SET q = excluded.q, answer = excluded.answer, data = excluded.data,
                                updated_at = excluded.updated_at""",
                           (user['id'], bank_id, d['question'][:2000], value, json.dumps(data, ensure_ascii=False), stamp))
            self.write('UPDATE onboarding_drafts SET status = ?, decided_at = ? WHERE user_id = ? AND id = ?',
                       ('confirmed' if value else 'dropped', stamp, user['id'], d['id']))
            kept += bool(value)
        self.activity(user['id'], 'getting_started.resume_checked', detail={'kept': kept, 'of': len(drafts)}, ip=ip)
        return kept

    def load_standard_questions(self, by=None, ip=None):
        """Replaces the question list with the standard 50 (gateway/standard-questions.json), published and required.
        Choices named by options_from come from the admin's answer bank entry; sensitive ones also offer DECLINE.
        Returns how many."""
        with open(STANDARD_QUESTIONS, encoding='utf-8') as f:
            wanted = json.load(f)['questions']
        admin = self.one("SELECT id FROM users WHERE role = 'admin' ORDER BY created_at LIMIT 1")
        stamp = now_iso(self.clock())
        rows = []
        for n, q in enumerate(wanted, start=1):
            kind, options = q['kind'], list(q.get('options') or [])
            if q.get('options_from') and admin:
                entry = self.one('SELECT data FROM answer_bank WHERE user_id = ? AND id = ?', (admin['id'], q['options_from']))
                options = [str(o) for o in (json.loads(entry['data']).get('options') or [])] if entry else []
                options = [o for o in dict.fromkeys(' '.join(o.split())[:120] for o in options) if o and o.lower() not in ('select', 'select...', 'please select')]
            if kind in ('choice', 'multi') and not options:
                kind = 'text'  # no choices to offer: they type it
            if q.get('sensitive') and kind in ('choice', 'multi') and DECLINE not in options:
                options.append(DECLINE)
            bank_ids = [b for b in q['bank_ids'] if b not in LOCKED_BANK]
            rows.append((n, q['question'], kind, json.dumps(options if kind in ('choice', 'multi') else []), json.dumps(bank_ids), q.get('help') or None,
                         stamp, 1 if q.get('resume') else 0))
        with self.lock:
            self.conn.execute('DELETE FROM onboarding_questions')
            self.conn.executemany("""INSERT INTO onboarding_questions (position, question, kind, options, bank_ids, required, help, published_at, from_resume)
                                     VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)""", rows)
            self.conn.commit()
        if by:
            self.activity(by, 'admin.questions.standard', detail={'count': len(rows)}, ip=ip)
        return len(rows)

    def begin(self, user_id):
        self.write('INSERT OR IGNORE INTO onboarding (user_id, started_at) VALUES (?, ?)', (user_id, now_iso(self.clock())))

    def save_answer(self, user, question_id, values, ip=None):
        """One answer: checked against the question, kept, and written into the person's answer bank under every bank id
        the question stands for (matching hints come from the admin's entry; the answer is theirs alone)."""
        q = next((q for q in self.questions() if str(q['id']) == str(question_id)), None)
        if not q:
            raise ValueError('That question is not asked any more. Reload the page.')
        values = [' '.join(str(v).split()) if q['kind'] != 'long' else str(v).strip() for v in values]
        values = [v[:4000] for v in values if v]
        if q['kind'] in ('choice', 'yes_no'):
            allowed = q['options'] if q['kind'] == 'choice' else ['Yes', 'No']
            values = values[:1]
            if values and values[0] not in allowed:
                raise ValueError('Choose one of the choices.')
        elif q['kind'] == 'multi':
            if any(v not in q['options'] for v in values):
                raise ValueError('Choose from the choices.')
        else:
            values = values[:1]
        answer = '; '.join(values)
        if q['required'] and not answer:
            raise ValueError('This question needs an answer.')
        stamp = now_iso(self.clock())
        admin = self.one("SELECT id FROM users WHERE role = 'admin' ORDER BY created_at LIMIT 1")
        with self.lock:
            self.conn.execute("""INSERT INTO onboarding (user_id, started_at) VALUES (?, ?) ON CONFLICT(user_id) DO NOTHING""", (user['id'], stamp))
            self.conn.execute("""INSERT INTO onboarding_answers (user_id, question_id, answer, at) VALUES (?, ?, ?, ?)
                                 ON CONFLICT(user_id, question_id) DO UPDATE SET answer = excluded.answer, at = excluded.at""",
                              (user['id'], q['id'], answer, stamp))
            for bank_id in (q['bank_ids'] or [f'getting_started_{q["id"]}']):
                if bank_id in LOCKED_BANK:
                    continue
                row = self.conn.execute('SELECT data FROM answer_bank WHERE user_id = ? AND id = ?', (admin['id'], bank_id)).fetchone() if admin else None
                template = json.loads(row['data']) if row else {}
                data = {'id': bank_id, 'q': template.get('q') or q['question'], 'answer': answer,
                        'aliases': template.get('aliases') or [q['question'].lower()], 'notAliases': template.get('notAliases') or [],
                        'hints': template.get('hints') or [], 'options': template.get('options') or q['options'], 'verify': False,
                        'uses': 0, 'createdAt': stamp, 'updatedAt': stamp, 'source': 'getting_started'}
                self.conn.execute("""INSERT INTO answer_bank (user_id, id, q, answer, data, updated_at) VALUES (?, ?, ?, ?, ?, ?)
                                     ON CONFLICT(user_id, id) DO UPDATE SET answer = excluded.answer, data = excluded.data,
                                       updated_at = excluded.updated_at""",
                                  (user['id'], bank_id, data['q'][:2000], answer, json.dumps(data, ensure_ascii=False), stamp))
            self.conn.commit()
        if STYLE_QUESTION.search(q['question']) and answer:
            # How they want answers written: their answer style file, which the AI reads for them.
            path = os.path.join(self.folder(user), 'private', 'answer-style.md')
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, 'w', encoding='utf-8') as f:
                f.write(answer + '\n')
        return q

    def finish_start(self, user):
        """Their files are in (the first step). What's next comes from start_state."""
        if not self.has_file(user['id'], 'template'):
            raise ValueError('Upload your resume (.docx) first.')
        if not self.has_file(user['id'], 'cover_letter'):
            raise ValueError('Upload a cover letter, or have one written from your resume.')
        self.begin(user['id'])
        self.activity(user['id'], 'getting_started.files')

    def note_generated_letter(self, user, ip=None):
        stamp = now_iso(self.clock())
        path = os.path.join(self.folder(user), 'private', 'cover-letter.docx')
        size = os.path.getsize(path) if os.path.isfile(path) else 0
        with self.lock:
            self.conn.execute('UPDATE user_files SET replaced_at = ? WHERE user_id = ? AND kind = ? AND replaced_at IS NULL', (stamp, user['id'], 'cover_letter'))
            self.conn.execute('INSERT INTO user_files (user_id, kind, file_name, size, sha256, path, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
                              (user['id'], 'cover_letter', 'cover-letter.docx (written from your resume)', size, '', 'private/cover-letter.docx', stamp))
            self.conn.execute('INSERT INTO onboarding (user_id, started_at) VALUES (?, ?) ON CONFLICT(user_id) DO NOTHING', (user['id'], stamp))
            self.conn.execute("UPDATE onboarding SET cover_letter_source = 'generated' WHERE user_id = ?", (user['id'],))
            self.conn.commit()
        self.activity(user['id'], 'getting_started.cover_letter', 'generated', ip=ip)

    # The admin's list of questions.
    def edit_question(self, question_id, form, by, ip=None):
        text = ' '.join((form.get('question') or '').split())[:300]
        if not text:
            raise ValueError('A question needs its wording.')
        kind = form.get('kind') if form.get('kind') in QUESTION_KINDS else 'text'
        options = [' '.join(o.split())[:120] for o in (form.get('options') or '').splitlines() if o.strip()][:40]
        if kind in ('choice', 'multi') and not options:
            raise ValueError('A choice question needs its choices, one per line.')
        if kind not in ('choice', 'multi'):
            options = []
        required = 1 if form.get('required') else 0
        help_text = ' '.join((form.get('help') or '').split())[:300]
        if question_id == 'new':
            position = (self.one('SELECT COALESCE(MAX(position), 0) AS n FROM onboarding_questions')['n'] or 0) + 1
            published = self.one('SELECT MAX(published_at) AS p FROM onboarding_questions')['p']
            self.write('INSERT INTO onboarding_questions (position, question, kind, options, bank_ids, required, help, published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                       (position, text, kind, json.dumps(options), '[]', required, help_text, published))
        else:
            self.write('UPDATE onboarding_questions SET question = ?, kind = ?, options = ?, required = ?, help = ? WHERE id = ?',
                       (text, kind, json.dumps(options), required, help_text, int(question_id)))
        self.activity(by, 'admin.question.save', str(question_id), ip=ip)

    def move_question(self, question_id, step, by, ip=None):
        rows = self.all('SELECT id FROM onboarding_questions ORDER BY position, id')
        ids = [r['id'] for r in rows]
        i = ids.index(int(question_id))
        j = max(0, min(len(ids) - 1, i + step))
        ids[i], ids[j] = ids[j], ids[i]
        with self.lock:
            for n, qid in enumerate(ids, start=1):
                self.conn.execute('UPDATE onboarding_questions SET position = ? WHERE id = ?', (n, qid))
            self.conn.commit()

    def delete_question(self, question_id, by, ip=None):
        self.write('DELETE FROM onboarding_questions WHERE id = ?', (int(question_id),))
        self.activity(by, 'admin.question.delete', str(question_id), ip=ip)

    def publish_questions(self, by, ip=None):
        n = self.one('SELECT COUNT(*) AS n FROM onboarding_questions')['n']
        if not n:
            raise ValueError('There are no questions to publish.')
        self.write('UPDATE onboarding_questions SET published_at = ?', (now_iso(self.clock()),))
        self.activity(by, 'admin.question.publish', None, {'count': n}, ip=ip)
        return n

    # ---------- messages with the admin ----------

    def send_message(self, conversation_of, sender, kind, body, ip=None):
        body = (body or '').strip()[:5000]
        if not body:
            raise ValueError('Write a message first.')
        from_admin = sender['role'] == 'admin' and sender['id'] != conversation_of
        kind = kind if kind in MESSAGE_TYPES else 'other'
        if not self.by_id(conversation_of):
            raise ValueError('bad id')
        with self.lock:
            self.conn.execute('INSERT INTO messages (user_id, sender_id, from_admin, type, body, at) VALUES (?, ?, ?, ?, ?, ?)',
                              (conversation_of, sender['id'], int(from_admin), kind, body, now_iso(self.clock())))
            if not from_admin:  # a new message from the person opens the conversation again
                self.conn.execute("UPDATE messages SET status = 'open' WHERE user_id = ?", (conversation_of,))
            self.conn.commit()
        self.activity(sender['id'], 'message.send', conversation_of, {'type': kind}, ip=ip)

    def conversation(self, user_id, seen_by_admin):
        """Oldest first. Marks the other side's messages read for whoever is looking."""
        rows = self.all('SELECT m.*, u.name AS sender_name FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.user_id = ? ORDER BY m.id', (user_id,))
        self.write('UPDATE messages SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND from_admin = ?',
                   (now_iso(self.clock()), user_id, 0 if seen_by_admin else 1))
        return rows

    def unread_for_person(self, user_id):
        return self.one('SELECT COUNT(*) AS n FROM messages WHERE user_id = ? AND from_admin = 1 AND read_at IS NULL', (user_id,))['n']

    def unread_for_admin(self):
        return self.one('SELECT COUNT(*) AS n FROM messages WHERE user_id IS NOT NULL /* every person */ AND from_admin = 0 AND read_at IS NULL')['n']

    def conversations(self, kind='', status=''):
        """Every conversation for the admin, latest first: who, last message, unread count, types used, open or done."""
        rows = self.all("""SELECT u.id, u.name, u.email, MAX(m.id) AS last_id, MAX(m.at) AS last_at,
                                  SUM(CASE WHEN m.from_admin = 0 AND m.read_at IS NULL THEN 1 ELSE 0 END) AS unread,
                                  GROUP_CONCAT(DISTINCT m.type) AS types, MIN(m.status) AS status
                           FROM messages m JOIN users u ON u.id = m.user_id WHERE m.user_id IS NOT NULL /* every person */
                           GROUP BY u.id ORDER BY last_at DESC""")
        out = []
        for r in rows:
            if kind and kind not in (r['types'] or '').split(','):
                continue
            if status and r['status'] != status:
                continue
            last = self.one('SELECT body, from_admin FROM messages WHERE id = ? AND user_id = ?', (r['last_id'], r['id']))
            out.append(dict(r, last=last['body'], last_from_admin=last['from_admin']))
        return out

    def set_conversation_status(self, user_id, status, by, ip=None):
        if status not in ('open', 'done'):
            raise ValueError('bad status')
        self.write('UPDATE messages SET status = ? WHERE user_id = ?', (status, user_id))
        self.activity(by, f'admin.message.{status}', user_id, ip=ip)

    # ----- Smart Filler keys and the Chromes that signed in with them (docs/phase-2-extension.md) -----

    @staticmethod
    def key_column(user):
        """Where a person's Smart Filler key fingerprint goes. An admin's key_hash stays the server's own key
        (private/access-key, used by the VPS's own fillers and tools), so theirs goes in ext_key_hash."""
        return 'ext_key_hash' if user['role'] == 'admin' else 'key_hash'

    def make_key(self, user_id, secret, by=None, ip=None):
        """A new Smart Filler key: a new salt, its fingerprint kept, the old key stopped, and every Chrome has to sign in
        once again."""
        user = self.by_id(user_id)
        if not user or user['status'] != 'approved':
            raise ValueError('Only an approved person gets a key.')
        salt = secrets.token_hex(16)
        with self.lock:
            self.conn.execute(f'UPDATE users SET key_salt = ?, {self.key_column(user)} = ?, key_created_at = ? WHERE id = ?',
                              (salt, fingerprint(extension_key(secret, user_id, salt)), now_iso(self.clock()), user_id))
            self.conn.execute('UPDATE user_devices SET signed_in_at = NULL WHERE user_id = ?', (user_id,))
            self.conn.commit()
        self.activity(user_id, 'key.new', detail={'by': by or user_id}, ip=ip)

    def key_of(self, user, secret):
        """The person's current Smart Filler key, to show an admin or to put in their download, or None."""
        if not user or not user['key_salt']:
            return None
        return extension_key(secret, user['id'], user['key_salt'])

    def ensure_keys(self, secret):
        """At start: every approved person has a Smart Filler key, and each fingerprint matches the gateway's secret (a
        new secret means new keys). Returns how many were made or fixed."""
        changed = 0
        for u in self.all("SELECT * FROM users WHERE status = 'approved'"):
            if not u['key_salt']:
                self.make_key(u['id'], secret, 'start')
                changed += 1
            elif u[self.key_column(u)] != fingerprint(extension_key(secret, u['id'], u['key_salt'])):
                self.write(f'UPDATE users SET {self.key_column(u)} = ? WHERE id = ?', (fingerprint(extension_key(secret, u['id'], u['key_salt'])), u['id']))
                changed += 1
        return changed

    def by_key(self, key):
        """The approved person whose key this is (an admin's server key or Smart Filler key too), or None."""
        if not key:
            return None
        return self.one("SELECT * FROM users WHERE (key_hash = ? OR ext_key_hash = ?) AND status = 'approved'", (fingerprint(key), fingerprint(key)))

    def device_signed_in(self, user_id, device, ip, agent, version=None):
        """This Chrome did its one-time sign-in: from now on its key alone is enough."""
        stamp = now_iso(self.clock())
        self.write("""INSERT INTO user_devices (user_id, device, first_seen_at, last_seen_at, last_ip, extension_version, browser, signed_in_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                      ON CONFLICT(user_id, device) DO UPDATE SET last_seen_at = excluded.last_seen_at, last_ip = excluded.last_ip,
                        extension_version = COALESCE(excluded.extension_version, extension_version),
                        browser = COALESCE(excluded.browser, browser), signed_in_at = excluded.signed_in_at, removed_at = NULL""",
                   (user_id, device, stamp, stamp, ip, (version or '')[:20] or None, (agent or '')[:200] or None, stamp))
        self.activity(user_id, 'extension.sign_in', device, ip=ip, via='extension')

    def device_allowed(self, user_id, device):
        """Whether this Chrome did its one-time sign-in since the key was made, and wasn't removed since."""
        return bool(device) and bool(self.one('SELECT 1 FROM user_devices WHERE user_id = ? AND device = ? AND signed_in_at IS NOT NULL AND removed_at IS NULL',
                                              (user_id, device)))

    def devices(self, user_id):
        return self.all('SELECT * FROM user_devices WHERE user_id = ? AND signed_in_at IS NOT NULL AND removed_at IS NULL ORDER BY last_seen_at DESC', (user_id,))

    def remove_device(self, user_id, row_id, by, ip=None):
        """One Chrome stops working until it signs in again."""
        cur = self.write('UPDATE user_devices SET removed_at = ?, signed_in_at = NULL WHERE user_id = ? AND id = ? AND removed_at IS NULL',
                         (now_iso(self.clock()), user_id, row_id))
        if not cur.rowcount:
            raise ValueError('That Chrome is not signed in.')
        self.activity(by, 'extension.remove', str(row_id), ip=ip)

    def save_upload(self, user, kind, file_name, data, ip=None):
        """One upload into the person's folder (replacing the last of its kind). An answer bank export also fills their
        answer bank (their name stays as the admin set it). Returns a line saying what happened."""
        if kind not in UPLOADS:
            raise ValueError('Choose what the file is.')
        label, endings, rel, check = UPLOADS[kind]
        if not file_name.lower().endswith(endings):
            raise ValueError(f'{label}: the file must end in {" or ".join(endings)}.')
        if not data:
            raise ValueError('That file is empty.')
        parsed = None
        if check == 'json':
            try:
                parsed = json.loads(data.decode('utf-8'))
            except (UnicodeDecodeError, ValueError):
                raise ValueError(f'{label}: that is not a valid JSON file.')
        elif check == 'text':
            try:
                data.decode('utf-8')
            except UnicodeDecodeError:
                raise ValueError(f'{label}: that is not a text file.')
        elif not check(data):
            raise ValueError(f'{label}: that is not a {endings[0]} file.')
        path = os.path.join(self.folder(user), *rel.split('/'))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path + '.part', 'wb') as f:
            f.write(data)
        os.replace(path + '.part', path)
        stamp = now_iso(self.clock())
        note = f'{label}: saved.'
        with self.lock:
            self.conn.execute('UPDATE user_files SET replaced_at = ? WHERE user_id = ? AND kind = ? AND replaced_at IS NULL', (stamp, user['id'], kind))
            self.conn.execute('INSERT INTO user_files (user_id, kind, file_name, size, sha256, path, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
                              (user['id'], kind, os.path.basename(file_name)[:200], len(data), hashlib.sha256(data).hexdigest(), rel, stamp))
            if kind == 'answer_bank':
                entries = (parsed or {}).get('entries') if isinstance(parsed, dict) else None
                if not isinstance(entries, dict):
                    raise ValueError('That answer bank file has no entries.')
                n = 0
                for entry_id, e in entries.items():
                    if entry_id in LOCKED_BANK or not isinstance(e, dict):
                        continue
                    e = {**e, 'id': entry_id}
                    self.conn.execute("""INSERT INTO answer_bank (user_id, id, q, answer, data, updated_at) VALUES (?, ?, ?, ?, ?, ?)
                                         ON CONFLICT(user_id, id) DO UPDATE SET q = excluded.q, answer = excluded.answer,
                                           data = excluded.data, updated_at = excluded.updated_at""",
                                      (user['id'], str(entry_id)[:100], str(e.get('q') or '')[:2000], str(e.get('answer') or '')[:5000],
                                       json.dumps(e, ensure_ascii=False)[:50000], stamp))
                    n += 1
                note = f'{label}: {n} answers added to your answer bank (your name stays as set).'
            self.conn.commit()
        self.activity(user['id'], 'file.upload', kind, {'size': len(data)}, ip=ip)
        return note

    def sign_in_row(self, user_id, name_tried, ip, agent, result, session=None, via='dashboard'):
        cur = self.write("""INSERT INTO user_sign_ins (user_id, name_tried, at, ip, user_agent, via, result, session_id, last_active_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                         (user_id, (name_tried or '')[:200], now_iso(self.clock()), ip, (agent or '')[:300], via, result,
                          fingerprint(session)[:32] if session else None, now_iso(self.clock()) if session else None))
        return cur.lastrowid

    def session_active(self, row_id, user_id, ip):
        self.write('UPDATE user_sign_ins SET last_active_at = ? WHERE user_id = ? AND id = ?', (now_iso(self.clock()), user_id, row_id))
        self.write('UPDATE users SET last_seen_at = ?, last_seen_ip = ? WHERE id = ?', (now_iso(self.clock()), ip, user_id))

    def session_ended(self, user_id, row_id, reason):
        self.write('UPDATE user_sign_ins SET ended_at = ?, end_reason = ? WHERE user_id = ? AND id = ? AND ended_at IS NULL',
                   (now_iso(self.clock()), reason, user_id, row_id))

    def session_row(self, user_id, row_id, token):
        self.write('UPDATE user_sign_ins SET session_id = ? WHERE user_id = ? AND id = ?', (fingerprint(token)[:32], user_id, row_id))


# ---------- sessions ----------

class Sessions:
    """Signed-in browsers, in memory: a restart signs everyone out. Each also has its row in user_sign_ins."""

    def __init__(self, clock=time.time):
        self.clock = clock
        self.lock = threading.Lock()
        self.by_token = {}

    def create(self, user, row_id):
        token = secrets.token_urlsafe(32)
        now = self.clock()
        with self.lock:
            self.by_token[token] = {'id': user['id'], 'stamp': People.stamp(user), 'created': now, 'seen': now, 'noted': now,
                                    'row': row_id, 'csrf': secrets.token_urlsafe(24)}
        return token

    def find(self, token):
        """(session, why it ended or None). why: idle or expired when the time ran out."""
        if not token:
            return None, None
        now = self.clock()
        with self.lock:
            s = self.by_token.get(token)
            if not s:
                return None, None
            limit = IDLE_SECONDS
            why = 'idle' if now - s['seen'] > limit else 'expired' if now - s['created'] > SESSION_SECONDS else None
            if why:
                del self.by_token[token]
                return None, (s, why)
            s['seen'] = now
            return s, None

    def end(self, token):
        with self.lock:
            return self.by_token.pop(token, None)


# ---------- pages ----------

STYLE = '''body{font:16px system-ui,sans-serif;max-width:46em;margin:2em auto;padding:0 16px;color:#222;background:#fff}
form.narrow,p.narrow{max-width:24em}label{display:block;margin:.8em 0}input,select{display:block;width:100%;box-sizing:border-box;
font-size:16px;padding:.5em;margin-top:.25em}button{font-size:16px;padding:.5em 1em;margin-top:.6em}
table{border-collapse:collapse;width:100%;margin:.6em 0 1.4em}th,td{text-align:left;padding:.35em .5em;border-bottom:1px solid #ddd;
vertical-align:top;font-size:14px}td form{display:inline}td input{display:inline;width:6em;padding:.25em}td button{margin:0;padding:.25em .6em;font-size:14px}
.err{color:#b00020}.ok{color:#1b5e20}.note{color:#555}code,.key{font-family:ui-monospace,monospace;word-break:break-all;background:#f3f3f3;padding:.1em .3em}
nav{margin-bottom:1.2em}nav a{margin-right:1em}
a.button{display:inline-block;background:#2563eb;color:#fff;padding:.6em 1.2em;border-radius:6px;text-decoration:none;font-weight:600}
@media (prefers-color-scheme:dark){body{color:#eee;background:#161616}input,select{background:#222;color:#eee;border:1px solid #555}
th,td{border-color:#333}.err{color:#ff8a80}.ok{color:#a5d6a7}.note{color:#aaa}code,.key{background:#2a2a2a}}'''


def page(title, body, nav=''):
    return f'''<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{html.escape(title)}</title><style>{STYLE}</style>
<body>{nav}<h1>{html.escape(title)}</h1>{body}</body></html>'''


def esc(value):
    return html.escape('' if value is None else str(value))


def message_html(message, ok=False):
    return f'<p class="{"ok" if ok else "err"}">{esc(message)}</p>' if message else ''


def return_to(where):
    """Where sign-in may send someone back to: only the Smart Filler page (its update link opens it signed out)."""
    where = where or ''
    return where if re.fullmatch(r'/gateway/extension(/download)?(\?[A-Za-z0-9=&_-]{0,40})?', where) else ''


def login_page(csrf, message='', next_path=''):
    back = f'<input type="hidden" name="next" value="{esc(next_path)}">' if return_to(next_path) else ''
    return page('Sign in to Job Apply', f'''{message_html(message)}<form class="narrow" method="post" action="/gateway/login">
<input type="hidden" name="csrf" value="{esc(csrf)}">{back}
<label>Email<input name="email" type="email" autocomplete="username" autocapitalize="none" required></label>
<label>Password<input name="password" type="password" autocomplete="current-password" required></label>
<button>Sign in</button></form><p class="narrow">New here? <a href="/gateway/request">Ask for access</a>.</p>''')


def request_page(csrf, message='', done=False):
    if done:
        return page('Request sent', '<p class="narrow">Thanks. The admin will look at your request. Sign in any time to see whether it was '
                                    'approved.</p><p><a href="/gateway/login">Sign in</a></p>')
    return page('Ask for access to Job Apply', f'''{message_html(message)}
<p class="narrow note">Your request waits for the admin. Job Apply records your sign-ins (time, address, browser), what you do in
it, and its AI use for you, to run it and to bill AI use. It never records your password, keys or codes.</p>
<form class="narrow" method="post" action="/gateway/request"><input type="hidden" name="csrf" value="{esc(csrf)}">
<label>Full name (as on your resume; only the admin can change it later)<input name="name" autocomplete="name" required></label>
<label>Email<input name="email" type="email" autocomplete="email" autocapitalize="none" required></label>
<label>Password ({PASSWORD_RULE})<input name="password" type="password" autocomplete="new-password" minlength="{MIN_PASSWORD}" required></label>
<label>Password again<input name="again" type="password" autocomplete="new-password" required></label>
<button>Send request</button></form>''')


def nav_html(user, csrf, people=None):
    done = people is None or people.start_state(user) == 'done'
    admin = ''
    if user['role'] == 'admin':
        waiting = people.unread_for_admin() if people else 0
        admin = (f'<a href="/gateway/admin">Admin</a><a href="/gateway/admin/questions">Questions</a>'
                 f'<a href="/gateway/admin/messages">Messages{f" ({waiting})" if waiting else ""}</a>')
        mine = ''
    else:
        unread = people.unread_for_person(user['id']) if people else 0
        mine = f'<a href="/gateway/messages">Messages{f" ({unread})" if unread else ""}</a>' if user['status'] == 'approved' else ''
    dashboard = ('<a href="/">Dashboard</a>' if done else '<a href="/gateway/start">Getting started</a>') if user['status'] == 'approved' else ''
    filler = '<a href="/gateway/extension">Smart Filler</a>' if user['status'] == 'approved' else ''
    return (f'<nav>{dashboard}{filler}{mine}<a href="/gateway/account">Account</a>{admin}<form method="post" action="/gateway/logout" style="display:inline">'
            f'<input type="hidden" name="csrf" value="{esc(csrf)}"><button style="margin:0">Sign out</button></form></nav>')


def money(v):
    return f'${float(v or 0):,.4f}'


def dollars(v):
    v = float(v or 0)
    return f'-${-v:,.2f}' if v < -0.005 else f'${max(v, 0):,.2f}'


def account_page(people, user, csrf, message='', ok=False):
    status = {'pending': 'Waiting for the admin to approve your request.', 'approved': 'Approved.',
              'rejected': 'Your request was not approved.', 'removed': 'Your access was removed.'}[user['status']]
    parts = [message_html(message, ok), f'<p>{esc(user["name"])} &middot; {esc(user["email"])}</p><p><b>{esc(status)}</b></p>']
    if user['status'] == 'approved':
        # The key itself is never shown here: it goes into the person's Smart Filler download (docs/phase-2-extension.md).
        devices = people.devices(user['id'])
        hidden = f'<input type="hidden" name="csrf" value="{esc(csrf)}">'
        rows = ''.join(f'''<tr><td>{esc((d["browser"] or "Chrome")[:80])}</td><td>{when(d["signed_in_at"])}</td><td>{when(d["last_seen_at"])}<br>
<span class="note">{esc(d["last_ip"] or "")}</span></td><td><form method="post" action="/gateway/account/device/remove">{hidden}
<input type="hidden" name="id" value="{d["id"]}"><button>Remove</button></form></td></tr>''' for d in devices) or '<tr><td colspan="4">None yet.</td></tr>'
        parts.append(f'''<h2>Smart Filler</h2><p class="note">Smart Filler is linked to your account when you download it: there is
nothing to copy or paste. Each Chrome signs in once with your email and password.</p>
<table><tr><th>Chrome</th><th>Signed in (UTC)</th><th>Last used (UTC)</th><th></th></tr>{rows}</table>''')
        rows = ''.join(f'<option value="{k}">{esc(v[0])}</option>' for k, v in UPLOADS.items())
        files = people.all('SELECT kind, file_name, size, uploaded_at FROM user_files WHERE user_id = ? AND replaced_at IS NULL ORDER BY kind', (user['id'],))
        listed = ''.join(f'<tr><td>{esc(UPLOADS.get(f["kind"], (f["kind"],))[0])}</td><td>{esc(f["file_name"])}</td><td>{f["size"]:,} bytes</td>'
                         f'<td>{esc(f["uploaded_at"][:16].replace("T", " "))}</td></tr>' for f in files) or '<tr><td colspan="4">Nothing yet.</td></tr>'
        parts.append(f'''<h2>Your files</h2><table><tr><th>What</th><th>File</th><th>Size</th><th>Uploaded (UTC)</th></tr>{listed}</table>
<form method="post" action="/gateway/account/upload" enctype="multipart/form-data"><input type="hidden" name="csrf" value="{esc(csrf)}">
<label>What it is<select name="kind">{rows}</select></label><label>File<input name="file" type="file" required></label><button>Upload</button></form>''')
        month = now_iso()[:7]
        bill = people.one('SELECT ai_calls, input_tokens, output_tokens, cost_usd, charge_usd FROM billing WHERE user_id = ? AND month = ?', (user['id'], month))
        wallet = people.wallet(user['id'])
        left = ('Not limited (admin).' if user['role'] == 'admin' else
                f'<strong>{dollars(wallet["left"])} left</strong> of {dollars(wallet["added"])} added.' +
                (' Your AI is stopped until the admin adds credit.' if wallet['left'] <= 0 else ''))
        parts.append(f'''<h2>AI use</h2><p>Wallet: {left}</p>
<p>This month: {(bill["ai_calls"] if bill else 0):,} calls, {((bill["input_tokens"] + bill["output_tokens"]) if bill else 0):,} tokens,
{dollars(bill["charge_usd"] if bill else 0)} charged. All time: {user["ai_tokens_used"]:,} tokens, {dollars(wallet["charged"])} charged.</p>''')
    return page('Your account', ''.join(parts), nav_html(user, csrf, people))


EXTENSION_STEPS = (
    ('step-1-unzip', 'Unzip it into a folder you keep',
     'Right-click <b>smart-filler.zip</b> and choose <b>Extract All</b> (on a Mac, double-click it). Put the <b>smart-filler</b> '
     'folder somewhere it can stay, like Documents. Chrome runs Smart Filler from that folder: if you delete the folder, '
     'Smart Filler stops.'),
    ('step-2-extensions', 'Open Chrome\'s extensions page',
     'In Chrome, type <b>chrome://extensions</b> in the address bar and press Enter.'),
    ('step-3-developer-mode', 'Turn on Developer mode',
     'At the top right of that page, switch on <b>Developer mode</b>. It only lets you add an extension from a folder.'),
    ('step-4-load-unpacked', 'Load the folder',
     'Click <b>Load unpacked</b> and choose the <b>smart-filler</b> folder (the one with manifest.json inside). '
     '<b>Smart Filler</b> appears in the list.'),
    ('step-5-pin', 'Pin it and open it',
     'Click the puzzle piece next to the address bar, then the pin next to <b>Smart Filler</b>. Click its icon: '
     'its panel opens on the right side of Chrome.'),
    ('step-6-sign-in', 'Sign in once',
     'The panel asks for your email and password: the same ones as this website. That links this Chrome to your account. '
     'It doesn\'t ask again on this Chrome.'),
    ('step-7-search', 'Find jobs and apply',
     'Sign in to LinkedIn in Chrome as you normally do (only if you want LinkedIn searches). Then press <b>Find jobs</b> '
     'on your dashboard here: Smart Filler runs the searches in your Chrome and the jobs show up on your dashboard. '
     'Open a job application and press <b>Fill this page</b> in the panel; you check it and press Submit yourself.'),
)
EXTENSION_FAQ = (
    ('Chrome says "Disable developer mode extensions"',
     'Chrome shows that bubble for every extension added from a folder. Press the X (not Disable). It\'s safe to keep.'),
    ('Why does it ask to "read and change all your data on all websites"?',
     'Smart Filler fills application forms on any company\'s job site, so it needs to work on every site. It only reads a '
     'page when it searches or fills it.'),
    ('What does it send to the website?',
     'The jobs it finds, the job descriptions, the questions on an application form and what it filled in, so your '
     'dashboard and answers stay up to date. It never sends your passwords, your cookies, or pages from other sites.'),
    ('LinkedIn shows a check or asks me to sign in',
     'Smart Filler stops that search at once and tells you. Sign in to LinkedIn or finish the check yourself, wait a '
     'while, and run the search again. It never tries to get around a check.'),
    ('Workday: Chrome says "Smart Filler started debugging this browser"',
     'That bar shows while Smart Filler fills a Workday application: Workday\'s forms only take real clicks and typing, '
     'which Chrome allows through that switch. It works only in that tab and goes away when the fill ends. Press '
     '<b>Cancel</b> on it to stop the fill. Keep the Smart Filler panel open while it fills.'),
    ('Workday asks me to sign in or create an account',
     'Sign in or create your account yourself, in that tab (Chrome can save the password for you). Smart Filler waits, '
     'then goes on by itself. It never makes accounts or types passwords for you.'),
    ('How many jobs can I find?',
     'Up to 50 new jobs per search or job board, and 4 searches or boards in a row (200 jobs). Then start applying: '
     'the next search opens after you started an application and 6 hours have passed. With 500 jobs waiting, apply to '
     'some before searching again.'),
    ('How do I update it?',
     'When the panel says a new version is ready, download it here again, unzip it, put its files into your '
     'smart-filler folder (replace the old ones), and press the round Reload arrow on Smart Filler in '
     'chrome://extensions. You stay signed in.'),
    ('It asks me to sign in again',
     'This happens after the admin made you a new key, after you removed this Chrome on your Account page, or on a new '
     'Chrome. Download Smart Filler again if it says it isn\'t linked any more.'),
    ('How do I remove it?',
     'On chrome://extensions, click <b>Remove</b> on Smart Filler, then delete the smart-filler folder. Remove the Chrome '
     'on your Account page too.'),
)


def extension_help_page(people, user, csrf, version, ready, has_key, welcome=False):
    """The Download Smart Filler page: the button, the steps with their pictures, and the usual questions."""
    chromes = len(people.devices(user['id']))
    if welcome:
        status = ('<p class="ok"><b>Getting started is done.</b> One last step: add Smart Filler to Chrome. It runs your job '
                  'searches and fills applications; nothing runs until it is in your Chrome.</p>')
    elif chromes:
        status = f'<p class="ok">Smart Filler is signed in on {chromes} Chrome{"" if chromes == 1 else "s"}. You\'re set.</p>'
    else:
        status = ('<p class="err"><b>Smart Filler isn\'t in your Chrome yet.</b> Your searches wait until it is: download it, '
                  'add it to Chrome (steps below) and sign in once.</p>') if ready else ''
    if not ready:
        button = '<p>Finish <a href="/gateway/start">Getting started</a> first, then come back here.</p>'
    elif not has_key:
        button = '<p class="err">Your Smart Filler key isn\'t made yet. Ask the admin.</p>'
    else:
        button = (f'<p><a class="button" href="/gateway/extension/download">Download Smart Filler</a> '
                  f'<span class="note">version {esc(version)}, made for you: it is linked to your account, so there is nothing '
                  'to type in. Don\'t share the file.</span></p>')
    steps = []
    for i, (name, title, text) in enumerate(EXTENSION_STEPS, 1):
        picture = (f'<img src="/gateway/extension/img/{name}.png" alt="{esc(title)}" style="max-width:100%;border:1px solid #ddd;border-radius:6px">'
                   if os.path.isfile(os.path.join(STATIC_DIR, name + '.png')) else '')
        steps.append(f'<h3>{i}. {esc(title)}</h3><p>{text}</p>{picture}')
    faq = ''.join(f'<h3>{esc(q)}</h3><p>{a}</p>' for q, a in EXTENSION_FAQ)
    body = (f'{status}<p>Smart Filler is the Chrome extension that finds jobs for you and fills applications, in your own Chrome, '
            f'signed in to your own accounts. This website keeps your jobs, resumes and answers.</p>{button}'
            f'<h2>Add it to Chrome</h2>{"".join(steps)}<h2>Questions</h2>{faq}')
    return page('Smart Filler', body, nav_html(user, csrf, people))


def admin_key_cell(people, p, hidden):
    """A person's Smart Filler key on the Admin page: when it was made, how many Chromes use it, Show key, New key."""
    if p['status'] != 'approved':
        return ''
    if not p['key_salt']:
        return '<span class="note">No key yet: made when the gateway starts.</span>'
    chromes = people.one('SELECT COUNT(*) AS n FROM user_devices WHERE user_id = ? AND signed_in_at IS NOT NULL AND removed_at IS NULL', (p['id'],))['n']
    target = f'<input type="hidden" name="id" value="{esc(p["id"])}">'
    admin_note = '<br><span class="note">For your own Chrome; the server keeps its own key.</span>' if p['role'] == 'admin' else ''
    return (f'<span class="note">made {when(p["key_created_at"])}, {chromes} Chrome{"" if chromes == 1 else "s"} signed in</span>{admin_note}'
            f'<form method="post" action="/gateway/admin/key/show">{hidden}{target}<button>Show key</button></form>'
            f'<form method="post" action="/gateway/admin/key/new">{hidden}{target}<button>New key</button></form>')


def admin_page(people, me, csrf, message='', ok=False, shown_key=None):
    hidden = f'<input type="hidden" name="csrf" value="{esc(csrf)}">'
    shown = (f'<p class="ok">Smart Filler key of {esc(shown_key[0])}:</p><p class="key">{esc(shown_key[1])}</p>'
             '<p class="note">Only admins see it. It is inside their download already; they never need to type it.</p>') if shown_key else ''
    pending = people.all("SELECT id, name, email, created_at FROM users WHERE status = 'pending' ORDER BY created_at")
    rows = ''.join(f'''<tr><td>{esc(p["name"])}</td><td>{esc(p["email"])}</td><td>{esc(p["created_at"][:16].replace("T", " "))}</td><td>
<form method="post" action="/gateway/admin/decide">{hidden}<input type="hidden" name="id" value="{esc(p["id"])}"><button name="decision" value="approve">Approve</button>
<button name="decision" value="reject">Reject</button></form></td></tr>''' for p in pending) or '<tr><td colspan="4">No requests waiting.</td></tr>'
    people_rows = []
    for p in people.all("SELECT * FROM users WHERE status IN ('approved', 'removed', 'rejected') ORDER BY role, name"):
        signins = people.one("SELECT COUNT(*) AS n FROM user_sign_ins WHERE user_id = ? AND result = 'ok'", (p['id'],))['n']
        wallet = people.wallet(p['id'])
        balance = ('<span class="note">not limited (admin)</span>' if p['role'] == 'admin' else
                   f'<strong class="{"err" if wallet["left"] <= 0 else "ok"}">{dollars(wallet["left"])} left</strong>')
        credit = f'''{balance}<br><span class="note">{dollars(wallet["added"])} added, {dollars(wallet["charged"])} used</span>
<form method="post" action="/gateway/admin/credit">{hidden}<input type="hidden" name="id" value="{esc(p["id"])}">
<input name="usd" inputmode="decimal" placeholder="$" aria-label="Dollars"><button name="action" value="add">Add</button><button name="action" value="remove">Remove</button></form>'''
        price = f'''<form method="post" action="/gateway/admin/price">{hidden}<input type="hidden" name="id" value="{esc(p["id"])}">
<input name="price" value="{esc(f"{p['price_per_usd']:g}")}" inputmode="decimal" aria-label="Price per dollar of AI cost"><button>Save</button></form>'''
        remove = (f'<form method="post" action="/gateway/admin/remove">{hidden}<input type="hidden" name="id" value="{esc(p["id"])}"><button>Remove</button></form>'
                  if p['role'] != 'admin' and p['status'] == 'approved' else '')
        rename = f'''<form method="post" action="/gateway/admin/rename">{hidden}<input type="hidden" name="id" value="{esc(p["id"])}">
<input name="name" value="{esc(p["name"])}" aria-label="Name" style="width:10em"><button>Rename</button></form>'''
        people_rows.append(f'''<tr><td>{rename}<br>{esc(p["email"])}<br><span class="note">{esc(p["role"])}, {esc(p["status"])}</span></td>
<td>{esc((p["last_seen_at"] or "never")[:16].replace("T", " "))}<br><span class="note">{esc(p["last_seen_ip"] or "")}</span><br>{signins} sign-ins</td>
<td>{p["ai_tokens_used"]:,} tokens<br>{money(p["ai_cost_usd"])} cost<br>{dollars(wallet["charged"])} charged</td><td>{credit}</td><td>{price}</td>
<td>{admin_key_cell(people, p, hidden)}</td><td>{remove}</td></tr>''')
    bills = people.all('SELECT b.*, u.name FROM billing b JOIN users u ON u.id = b.user_id ORDER BY b.month DESC, u.name LIMIT 60')
    bill_rows = ''.join(f'''<tr><td>{esc(b["month"])}</td><td>{esc(b["name"])}</td><td>{b["ai_calls"]:,}</td><td>{b["input_tokens"] + b["output_tokens"]:,}</td>
<td>{money(b["cost_usd"])}</td><td>{money(b["charge_usd"])}</td><td><form method="post" action="/gateway/admin/paid">{hidden}
<input type="hidden" name="id" value="{esc(b["user_id"])}"><input type="hidden" name="month" value="{esc(b["month"])}">
<button name="paid" value="{0 if b["paid"] else 1}">{"Paid" if b["paid"] else "Mark paid"}</button></form></td></tr>''' for b in bills) or '<tr><td colspan="7">No AI use yet.</td></tr>'
    signins = people.all('SELECT s.at, s.ip, s.result, s.name_tried, u.name FROM user_sign_ins s LEFT JOIN users u ON u.id = s.user_id ORDER BY s.id DESC LIMIT 30')
    signin_rows = ''.join(f'<tr><td>{esc(s["at"][:19].replace("T", " "))}</td><td>{esc(s["name"] or s["name_tried"])}</td><td>{esc(s["ip"])}</td><td>{esc(s["result"])}</td></tr>'
                          for s in signins) or '<tr><td colspan="4">None yet.</td></tr>'
    body = f'''{message_html(message, ok)}{shown}<h2>Requests</h2><table><tr><th>Name</th><th>Email</th><th>Asked (UTC)</th><th></th></tr>{rows}</table>
<h2>People</h2><p class="note">AI use is all time. Wallet: prepaid credit in dollars; each AI call takes its cost times the
person's price, and their AI stops at $0. Price: what you charge per $1 of AI cost (1 = at cost).</p>
<table><tr><th>Person</th><th>Last seen (UTC)</th><th>AI use (all time)</th><th>Wallet</th><th>Price per $1</th><th>Smart Filler key</th><th></th></tr>{"".join(people_rows)}</table>
<h2>Billing</h2><table><tr><th>Month</th><th>Person</th><th>Calls</th><th>Tokens</th><th>Cost</th><th>To charge</th><th></th></tr>{bill_rows}</table>
<h2>Recent sign-ins</h2><table><tr><th>When (UTC)</th><th>Who</th><th>Address</th><th>Result</th></tr>{signin_rows}</table>'''
    return page('Admin', body, nav_html(me, csrf, people))


MESSAGE_TYPES = {'question': 'Question', 'issue': 'Issue', 'billing': 'Billing', 'feature': 'Feature request', 'other': 'Other'}
QUESTION_KINDS = {'text': 'Short answer', 'long': 'A few sentences', 'choice': 'One choice', 'multi': 'Several choices', 'yes_no': 'Yes or no'}
STYLE_QUESTION = re.compile(r'how to answer for you', re.I)


def when(stamp):
    return esc((stamp or '')[:16].replace('T', ' '))


def question_field(q, answer):
    """The input for one Getting started question, filled with the answer given so far."""
    req = ' required' if q['required'] else ''
    if q['kind'] == 'long':
        return f'<textarea name="answer" rows="6" style="width:100%;font-size:16px"{req}>{esc(answer)}</textarea>'
    if q['kind'] in ('choice', 'yes_no'):
        options = q['options'] if q['kind'] == 'choice' else ['Yes', 'No']
        return ''.join(f'<label style="display:flex;gap:.5em;align-items:center"><input type="radio" name="answer" value="{esc(o)}" style="width:auto;margin:0"'
                       f'{" checked" if o == answer else ""}{req}>{esc(o)}</label>' for o in options)
    if q['kind'] == 'multi':
        chosen = set((answer or '').split('; '))
        return ''.join(f'<label style="display:flex;gap:.5em;align-items:center"><input type="checkbox" name="answer" value="{esc(o)}" style="width:auto;margin:0"'
                       f'{" checked" if o in chosen else ""}>{esc(o)}</label>' for o in q['options'])
    return f'<input name="answer" value="{esc(answer)}"{req}>'


def start_page(people, user, csrf, message='', ok=False, at=None, letter=None):
    state = people.start_state(user)
    questions = people.questions()
    given = people.answers(user['id'])
    nav = nav_html(user, csrf, people)
    returning = bool(people.one('SELECT 1 FROM onboarding WHERE user_id = ? AND completed_at IS NOT NULL', (user['id'],)))
    missing = sum(1 for q in questions if q['required'] and not given.get(q['id']))
    intro = (f'<p class="err"><b>Please answer {missing} new question{"" if missing == 1 else "s"}.</b> Job applications ask these, and '
             'Smart Filler fills them from your answers. Your dashboard opens again when they are done; answers are saved as you go.</p>'
             if returning and missing else
             '<p class="note">Getting started: your resume and cover letter, then I read your resume and answer what I can for you '
             'to check, then the questions it doesn\'t answer. Smart Filler fills job applications from these answers. '
             'Everything is saved as you go.</p>')
    hidden = f'<input type="hidden" name="csrf" value="{esc(csrf)}">'
    if state == 'done':
        return page('Getting started', '<p class="ok">All done.</p><p><a href="/">Open your dashboard</a></p>', nav)
    if state == 'resume' and at is None:
        wallet = people.wallet(user['id'])
        body = f'''{message_html(message, ok)}{intro}<h2>Let me read your resume first</h2>
<p>I can answer the questions your resume already answers (like your school, graduation year, current job, LinkedIn and
address) and draft a few more about your own skills. You check every answer before it's saved, then answer the rest.
It takes about half a minute and uses a little AI credit ({dollars(wallet["left"])} left).</p>
<form method="post" action="/gateway/start/read-resume">{hidden}<button>Read my resume</button></form>
<form method="post" action="/gateway/start/skip-resume">{hidden}<button>I'll answer them myself</button></form>'''
        return page('Getting started', body, nav)
    if state == 'review' and at is None:
        return page('Getting started', review_html(people.drafts(user['id']), hidden, message, ok), nav)
    if state == 'setup' and at is None:
        draft = people.setup_draft(user['id'])
        if draft:
            return page('Getting started', setup_html(draft, people.settings_of(user['id']), people.has_file(user['id'], 'experience'), hidden, message, ok), nav)
        body = f'''{message_html(message, ok)}<h2>One last step: your job search</h2>
<p>From your resume and answers I can set up your standard answers, the job titles you apply to, a few saved searches and
your work history, for you to check. It takes about half a minute and uses a little AI credit.</p>
<form method="post" action="/gateway/start/run-setup">{hidden}<button>Set up my job search</button></form>
<form method="post" action="/gateway/start/setup-skip">{hidden}<button>Skip: I'll set it up on the dashboard</button></form>'''
        return page('Getting started', body, nav)
    if questions and (at is not None or state == 'questions'):
        skipped = bool(people.one('SELECT 1 FROM onboarding WHERE user_id = ? AND questions_done_at IS NOT NULL', (user['id'],)))
        index = at if at is not None else next((i for i, q in enumerate(questions) if not given.get(q['id']) and (q['required'] or not skipped)), 0)
        index = max(0, min(index, len(questions) - 1))
        q = questions[index]
        back = (f'<button name="go" value="{index - 1}" formnovalidate>Back</button> ' if index else '')
        skip = ('' if q['required'] or index + 1 >= len(questions) else
                f' <button name="go" value="{len(questions)}" formnovalidate>Skip the optional questions</button>')
        required_note = '' if q['required'] else '<p class="note">Optional: you can leave it empty.</p>'
        body = f'''{message_html(message, ok)}{intro}<p class="note">Question {index + 1} of {len(questions)}</p>
<form method="post" action="/gateway/start/answer" style="max-width:36em"><input type="hidden" name="csrf" value="{esc(csrf)}">
<input type="hidden" name="question" value="{q["id"]}"><h2 style="font-size:1.2em">{esc(q["question"])}</h2>
{f'<p class="note">{esc(q["help"])}</p>' if q["help"] else ''}{question_field(q, given.get(q["id"], ""))}{required_note}
<p>{back}<button name="go" value="{index + 1}">{"Next" if index + 1 < len(questions) else "Save and continue"}</button>{skip}</p></form>'''
        return page('Getting started', body, nav)
    has = lambda kind: people.has_file(user['id'], kind)
    wallet = people.wallet(user['id'])
    mark = lambda kind: ' <span class="ok">(uploaded: choose a file only to replace it)</span>' if has(kind) else ''
    field = lambda kind, note, need=False: (f'<label>{esc(UPLOADS[kind][0])}{note}{mark(kind)}<input name="{kind}" type="file" '
                                            f'accept="{",".join(UPLOADS[kind][1])}"{" required" if need and not has(kind) else ""}></label>')
    letter_note = ('' if has('cover_letter') else
                   f'<p class="note">No cover letter? Leave it empty and the app writes one from your resume (AI, charged to your wallet: {dollars(wallet["left"])} left).'
                   + (" Your wallet is empty, so upload your own, or <a href='/gateway/messages'>ask the admin</a> for credit." if wallet["left"] <= 0 else '') + '</p>')
    letter_html = (f'<h3>Your cover letter</h3><div style="white-space:pre-wrap;border:1px solid #888;padding:.8em;max-width:40em">{esc(letter)}</div>' if letter else '')
    # Their resume being turned into a template: check the fields, then see it.
    draft = people.resume_draft(user['id']) if not has('template') and at is None else None
    if draft and draft['status'] == 'draft':
        return page('Getting started', resume_edit_html(draft['data'], hidden, message), nav)
    if draft and draft['status'] == 'built':
        return page('Getting started', message_html(message, ok) + resume_preview_html(draft, hidden), nav)
    source = (' <span class="ok">(uploaded: choose a file only to replace it)</span>'
              if has('resume_pdf') or os.path.isfile(people.private_path(user, 'resume-source.docx')) else '')
    body = f'''{message_html(message, ok)}{intro}<h2>Your resume and cover letter</h2>
<form method="post" action="/gateway/start/finish" enctype="multipart/form-data" style="max-width:36em"><input type="hidden" name="csrf" value="{esc(csrf)}">
<label>Your resume (PDF or Word){source}<input name="source" type="file" accept=".pdf,.docx"{"" if has("template") or source else " required"}></label>
<p class="note">I read it and put it in our standard design, with your words, ready to be tailored for each job. You check
every part and see it before it's used.</p>
{field("cover_letter", " (optional)")}{letter_note}
<details style="margin:.6em 0"><summary>Already have a resume template with the markers? Upload it instead</summary>
{field("template", " (optional)")}{TEMPLATE_HELP}</details>
<p><button>Save and continue</button></p><p class="note">Next, I read your resume (about half a minute).</p></form>{letter_html}'''
    return page('Getting started', body, nav)


MAX_JOBS_SHOWN = 15


def resume_fields_from_form(form):
    """The edit page's fields, back into the shape server/resume_builder.py builds from (it cleans them again)."""
    get = lambda k: str(form.get(k) or '').strip()
    lines = lambda k: [l.strip() for l in get(k).splitlines() if l.strip()]
    jobs = []
    for n in range(MAX_JOBS_SHOWN + 1):
        job = {k: get(f'j{n}_{k}') for k in ('company', 'title', 'location', 'dates', 'tools')}
        job['points'] = [p.lstrip('•-* ').strip() for p in lines(f'j{n}_points')]
        if job['company'] or job['title']:
            jobs.append(job)
    skills = []
    for line in lines('skills'):
        category, sep, items = line.partition(':')
        skills.append({'category': category.strip(), 'items': items.strip()} if sep else {'category': 'Skills', 'items': line})
    sections = []
    for block in re.split(r'\n\s*\n', get('sections')):
        block_lines = [l.strip() for l in block.splitlines() if l.strip()]
        if len(block_lines) >= 2:
            sections.append({'heading': block_lines[0], 'lines': [l.lstrip('•-* ').strip() for l in block_lines[1:]]})
    return {**{k: get(k) for k in ('name', 'phone', 'email', 'location', 'linkedin', 'website', 'github', 'summary')},
            'jobs': jobs, 'skills': skills, 'education': lines('education'), 'sections': sections}


def resume_edit_html(fields, hidden, message=''):
    """Their resume read into fields: every one editable. Jobs one block each, with an empty one to add a job."""
    field = lambda name, label, value, wide=False: f'<label>{label}<input name="{name}" value="{esc(value)}"></label>'
    area = lambda name, label, value, rows=4, note='': (f'<label>{label}{f" <span class=note>{note}</span>" if note else ""}'
                                                         f'<textarea name="{name}" rows="{rows}" style="width:100%;font-size:15px">{esc(value)}</textarea></label>')
    jobs = list(fields.get('jobs') or [])[:MAX_JOBS_SHOWN] + [{}]
    blocks = []
    for n, j in enumerate(jobs):
        title = f'Job {n + 1}' if j else 'Add a job (leave empty if not)'
        blocks.append(f'''<fieldset style="border:1px solid #888;border-radius:6px;margin:.6em 0;padding:.4em .9em"><legend>{title}</legend>
{field(f"j{n}_company", "Company", j.get("company", ""))}{field(f"j{n}_title", "Job title", j.get("title", ""))}
{field(f"j{n}_location", "Location", j.get("location", ""))}{field(f"j{n}_dates", "Dates (like Jul 2023 to present)", j.get("dates", ""))}
{field(f"j{n}_tools", "Tools used (optional, one line)", j.get("tools", ""))}
{area(f"j{n}_points", "What you did", chr(10).join(j.get("points") or []), 5, "one point per line")}
<p class="note">Empty the company and title to remove this job.</p></fieldset>''')
    skills = '\n'.join(f'{s["category"]}: {s["items"]}' if s.get('category') and s['category'].lower() != 'skills' else s.get('items', '')
                       for s in fields.get('skills') or [])
    sections = '\n\n'.join('\n'.join([s['heading'], *s['lines']]) for s in fields.get('sections') or [])
    return f'''{message_html(message)}<h2>I read your resume. Please check it.</h2>
<p class="note">Your words, sorted into the parts of the resume design every company will get. Fix anything that's wrong, then
press the button to see it.</p>
<form method="post" action="/gateway/start/resume-build" style="max-width:44em">{hidden}
<h3>You</h3>{field("name", "Full name", fields.get("name", ""))}{field("phone", "Phone", fields.get("phone", ""))}
{field("email", "Email", fields.get("email", ""))}{field("location", "City, State", fields.get("location", ""))}
{field("linkedin", "LinkedIn", fields.get("linkedin", ""))}{field("website", "Website (optional)", fields.get("website", ""))}
{field("github", "GitHub (optional)", fields.get("github", ""))}
<h3>Summary</h3>{area("summary", "", fields.get("summary", ""), 4)}
<h3>Experience</h3>{"".join(blocks)}
<h3>Skills</h3>{area("skills", "", skills, 5, "one group per line, like Languages: Python, SQL")}
<h3>Education</h3>{area("education", "", chr(10).join(fields.get("education") or []), 3, "one degree per line")}
<h3>Other sections (optional)</h3>{area("sections", "", sections, 4, "the heading on the first line, then one item per line; a blank line between sections")}
<p><button>See my resume</button></p></form>'''


def resume_preview_html(draft, hidden):
    """The resume built from their fields, before it becomes their template."""
    stamp = esc((draft.get('built_at') or '').replace(':', ''))
    return f'''<h2>This is your resume as companies will get it</h2>
<p class="note">In our standard design, with your words. For each job, the skills that job asks for are added
automatically, and your city goes in your contact line.</p>
<img src="/gateway/start/preview.png?v={stamp}" alt="Your resume, first page" style="width:100%;max-width:44em;border:1px solid #ccc;border-radius:6px">
<form method="post" action="/gateway/start/resume-use">{hidden}<button>Use it</button></form>
<form method="post" action="/gateway/start/resume-again">{hidden}<button>Change something</button></form>
<details style="max-width:44em;margin-top:1em"><summary>Or use your own Word template</summary>
<form method="post" action="/gateway/start/upload" enctype="multipart/form-data">{hidden}<input type="hidden" name="kind" value="template">
<label>Your template with the markers (.docx)<input name="file" type="file" accept=".docx" required></label><button>Upload it</button></form>
{TEMPLATE_HELP}</details>'''


def missing_marker_html(csrf, message=''):
    """The resume they uploaded has no {{JOB_DETAILS}}: upload one that has it, or go on with an untailored resume."""
    hidden = f'<input type="hidden" name="csrf" value="{esc(csrf)}">'
    return f'''{message_html(message)}<h2>Your resume has no <code>{{{{JOB_DETAILS}}}}</code> yet</h2>
<p class="err">Without it, every company gets the same resume: it can't be tailored to each job.</p>
<p>Open your resume in Word, type <code>{{{{JOB_DETAILS}}}}</code> where the job's skills should go (and <code>{{{{LOCATION}}}}</code>
where your city is, if you like), save it, and upload it here.</p>
<form method="post" action="/gateway/start/upload" enctype="multipart/form-data" style="max-width:36em">{hidden}
<input type="hidden" name="kind" value="template"><label>Resume template (.docx)<input name="file" type="file" accept=".docx" required></label>
<button>Upload it</button></form>
{TEMPLATE_HELP}
<form method="post" action="/gateway/start/finish">{hidden}<input type="hidden" name="untailored" value="1">
<button>Continue without tailoring</button></form>'''


EEO_FALLBACK_CHOICES = {
    'gender': ['Woman', 'Man', 'Non-binary'],
    'race': ['White', 'Black or African American', 'Asian', 'Hispanic or Latino', 'American Indian or Alaska Native',
             'Native Hawaiian or Other Pacific Islander', 'Two or More Races'],
    'hispanic': ['No', 'Yes'],
    'veteran': ['No', 'Yes'],
    'disability': ['No', 'Yes'],
}
EEO_LABELS = {'gender': 'Gender', 'race': 'Race / ethnicity', 'hispanic': 'Hispanic or Latino', 'veteran': 'Protected veteran', 'disability': 'Disability'}
EEO_PRESET = {'veteran': 'No', 'disability': 'No'}


def eeo_html(saved):
    saved = saved if isinstance(saved, dict) else {}
    rows = []
    for key, choices in EEO_FALLBACK_CHOICES.items():
        chosen = saved.get(key, EEO_PRESET.get(key, ''))
        opts = ''.join(f'<option{" selected" if c == chosen else ""}>{esc(c)}</option>' for c in choices)
        rows.append(f'<label>{EEO_LABELS[key]}<select name="eeo_{key}"><option value="">(none: leave it for me)</option>{opts}</select></label>')
    return ('<h3>If a form won\'t let you decline</h3><p class="note">Equal-opportunity questions are always answered '
            '"Decline to self-identify" when the form allows it. Some forms make you pick one: this is what to pick then. '
            'With none chosen, that application waits for you.</p>' + ''.join(rows))


def setup_html(draft, current, has_experience, hidden, message='', ok=False):
    """The "I set these up for you" page: everything editable, each part with its own keep box. What they already set
    themselves is shown instead of the suggestion, so saving never overwrites it."""
    pick = lambda key: current[key] if current.get(key) not in (None, '', [], False) else draft.get(key)
    mine = lambda key: ' <span class="note">(yours, kept)</span>' if current.get(key) not in (None, '', [], False) else ''
    check = lambda name, on, label: (f'<label style="display:flex;gap:.5em;align-items:center"><input type="checkbox" name="{name}" value="1" '
                                     f'style="width:auto;margin:0"{" checked" if on else ""}>{label}</label>')
    standard = pick('standard_answers') or ''
    note = (f'<p class="err">I couldn\'t use the AI this time ({esc(draft["note"])}), so only what follows from your answers is filled. '
            'You can add the rest later on your dashboard.</p>') if draft.get('note') else ''
    searches = ''.join(check(f'search_{n}', True, f'{esc(s["label"])} <a href="{esc(s["url"])}" target="_blank" rel="noopener">open</a>')
                       for n, s in enumerate(draft.get('searches') or [])) or '<p class="note">No searches suggested.</p>'
    exp = draft.get('experience')
    if has_experience:
        work = '<p class="note">You already have a work history file: it stays as it is.</p>'
    elif exp:
        jobs = ''.join(f'<li>{esc(j["title"])}, {esc(j["company"])} ({esc(j.get("from") or "?")} to {"now" if j.get("current") else esc(j.get("to") or "?")})</li>'
                       for j in exp.get('jobs') or [])
        schools = ''.join(f'<li>{esc(e["degree"])} {esc(e["field"])}, {esc(e["school"])} {esc(e.get("to") or "")}</li>' for e in exp.get('education') or [])
        skills = esc(', '.join(exp.get('skills') or []))
        work = (f'<ul>{jobs}{schools}</ul>' + (f'<p class="note">Skills: {skills}</p>' if skills else '') +
                check('keep_experience', True, 'Keep this work history (for the job and school boxes on Workday forms)'))
    else:
        work = '<p class="note">No work history found in your resume.</p>'
    return f'''{message_html(message, ok)}<h2>I set these up for you from your resume and answers. Please check them.</h2>
{note}<p class="note">Change anything you like; untick what you don't want. Nothing is saved until you press the button. You can
change all of it later on your dashboard.</p>
<form method="post" action="/gateway/start/setup" style="max-width:44em">{hidden}
<h3>Standard answers{mine("standard_answers")}</h3><p class="note">Your positions on pay, work authorization and work
questions: the AI uses them for similar questions on applications.</p>
<textarea name="standard_answers" rows="9" style="width:100%;font-size:15px">{esc(standard)}</textarea>
{check('keep_standard', bool(standard), 'Keep these standard answers')}
<h3>Which jobs</h3>
<label>Job titles to apply to (comma separated){mine("title_include")}<input name="title_include" value="{esc(", ".join(pick("title_include") or []))}"></label>
<label>Titles to skip{mine("title_exclude")}<input name="title_exclude" value="{esc(", ".join(pick("title_exclude") or []))}"></label>
{check('skip_citizen_required', bool(pick('skip_citizen_required')), 'Skip jobs that require U.S. citizenship')}
{check('skip_clearance_required', bool(pick('skip_clearance_required')), 'Skip jobs that require a security clearance')}
<h3>Your resume</h3>
<label>Where you live (goes on your tailored resume){mine("home_location")}<input name="home_location" value="{esc(pick("home_location") or "")}"></label>
<label>Resume file name companies see{mine("file_name")}<input name="file_name" value="{esc(pick("file_name") or "")}"></label>
{eeo_html(current.get('eeo_fallbacks'))}
<h3>Saved searches</h3><p class="note">Smart Filler runs these when you press Find jobs. Nothing runs now.</p>{searches}
<h3>Your work history</h3>{work}
<p><button>Save and continue</button></p></form>
<form method="post" action="/gateway/start/setup-skip">{hidden}<button>Skip all of this</button></form>'''


def review_html(drafts, hidden, message='', ok=False):
    """The "I answered these from your resume, please check" page: every draft, editable, saved together."""
    def field(d):
        name = f'd{d["id"]}'
        if d['kind'] in ('choice', 'yes_no'):
            options = d['options'] if d['kind'] == 'choice' else ['Yes', 'No']
            choices = ''.join(f'<option{" selected" if o == d["answer"] else ""}>{esc(o)}</option>' for o in options)
            return f'<select name="{name}"><option value="">(leave empty: ask me later)</option>{choices}</select>'
        return f'<input name="{name}" value="{esc(d["answer"])}">'

    def row(d):
        source = f'<span class="note">From your resume: “{esc(d["evidence"])}”</span>' if d['evidence'] else ''
        return f'<label style="max-width:40em">{esc(d["question"])}{field(d)}{source}</label>'
    found = [d for d in drafts if d['question_id']]
    extra = [d for d in drafts if not d['question_id']]
    parts = [message_html(message, ok), '<h2>I answered these from your resume. Please check them.</h2>',
             '<p class="note">Fix anything that\'s wrong. Empty an answer if you\'d rather answer it yourself: then it\'s asked '
             'next. Nothing is saved until you press the button.</p>',
             f'<form method="post" action="/gateway/start/review">{hidden}']
    if found:
        parts.append(f'<h3>{len(found)} of the usual questions</h3>' + ''.join(row(d) for d in found))
    if extra:
        parts.append(f'<h3>{len(extra)} more about your skills</h3><p class="note">Applications often ask these. Your answers are '
                     'kept for when they do; empty any you don\'t want.</p>' + ''.join(row(d) for d in extra))
    parts.append('<p><button>These are right, continue</button></p></form>')
    return ''.join(parts)


def messages_page(people, user, csrf, message='', ok=False):
    rows = people.conversation(user['id'], seen_by_admin=False)
    thread = ''.join(f'''<div style="margin:.6em 0;padding:.6em .8em;border:1px solid #888;border-radius:8px;max-width:40em;{"margin-left:3em" if not m["from_admin"] else ""}">
<div class="note">{"Admin" if m["from_admin"] else "You"} &middot; {esc(MESSAGE_TYPES.get(m["type"], m["type"]))} &middot; {when(m["at"])} UTC</div>
<div style="white-space:pre-wrap">{esc(m["body"])}</div></div>''' for m in rows) or '<p class="note">No messages yet.</p>'
    types = ''.join(f'<option value="{k}">{esc(v)}</option>' for k, v in MESSAGE_TYPES.items())
    body = f'''{message_html(message, ok)}<p class="note">Your conversation with the admin. Answers show up here.</p>{thread}
<form method="post" action="/gateway/messages/send" style="max-width:40em"><input type="hidden" name="csrf" value="{esc(csrf)}">
<label>Type<select name="type">{types}</select></label><label>Message<textarea name="body" rows="5" style="width:100%;font-size:16px" required></textarea></label>
<button>Send</button></form>'''
    return page('Messages', body, nav_html(user, csrf, people))


def admin_messages_page(people, me, csrf, person=None, kind='', status='', message='', ok=False):
    hidden = f'<input type="hidden" name="csrf" value="{esc(csrf)}">'
    filters = (f'<form method="get" action="/gateway/admin/messages" class="row"><label>Type<select name="type"><option value="">All</option>'
               + ''.join(f'<option value="{k}"{" selected" if k == kind else ""}>{esc(v)}</option>' for k, v in MESSAGE_TYPES.items())
               + f'</select></label><label>Status<select name="status"><option value="">All</option><option value="open"{" selected" if status == "open" else ""}>Open</option>'
               f'<option value="done"{" selected" if status == "done" else ""}>Done</option></select></label><button>Show</button></form>')
    conversations = people.conversations(kind, status)
    # Nobody chosen: the newest unread conversation opens by itself (else the newest open one), so the reply box is
    # right there. (The list alone hid it: you had to know to click a name.)
    if not person and conversations:
        chosen = next((c for c in conversations if c['unread']), None) or next((c for c in conversations if c['status'] == 'open'), None)
        person = chosen['id'] if chosen else None
    rows = ''.join(f'''<tr{' style="background:rgba(37,99,235,.08)"' if c["id"] == person else ""}><td><a href="/gateway/admin/messages?person={esc(c["id"])}#reply">{esc(c["name"])}</a><br><span class="note">{esc(c["email"])}</span></td>
<td>{"<b>" + str(c["unread"]) + " new</b>" if c["unread"] else ""}</td><td>{esc(", ".join(MESSAGE_TYPES.get(t, t) for t in (c["types"] or "").split(",")))}</td>
<td>{esc(c["status"])}</td><td>{when(c["last_at"])}</td><td>{"You: " if c["last_from_admin"] else ""}{esc((c["last"] or "")[:120])}</td>
<td><a class="button" href="/gateway/admin/messages?person={esc(c["id"])}#reply" style="padding:.3em .7em;font-size:14px">Open and reply</a></td></tr>'''
                   for c in conversations) or '<tr><td colspan="7">No messages.</td></tr>'
    detail = ''
    if person:
        who = people.by_id(person)
        if not who:
            raise ValueError('bad id')
        thread = ''.join(f'''<div style="margin:.6em 0;padding:.6em .8em;border:1px solid #888;border-radius:8px;max-width:40em;{"margin-left:3em" if m["from_admin"] else ""}">
<div class="note">{esc(m["sender_name"]) if not m["from_admin"] else "You"} &middot; {esc(MESSAGE_TYPES.get(m["type"], m["type"]))} &middot; {when(m["at"])} UTC</div>
<div style="white-space:pre-wrap">{esc(m["body"])}</div></div>''' for m in people.conversation(person, seen_by_admin=True))
        is_open = bool(people.one("SELECT 1 FROM messages WHERE user_id = ? AND status = 'open'", (person,)))
        detail = f'''<h2>Conversation with {esc(who["name"])}</h2>{thread or '<p class="note">No messages yet.</p>'}
<form method="post" action="/gateway/admin/messages/reply" style="max-width:40em" id="reply">{hidden}<input type="hidden" name="id" value="{esc(person)}">
<label>Your reply to {esc(who["name"])}<textarea name="body" rows="4" style="width:100%;font-size:16px" required></textarea></label><button>Send reply</button></form>
<form method="post" action="/gateway/admin/messages/status">{hidden}<input type="hidden" name="id" value="{esc(person)}">
<button name="status" value="{"done" if is_open else "open"}">{"Mark done" if is_open else "Open again"}</button></form>'''
    body = f'''{message_html(message, ok)}{filters}<table><tr><th>Person</th><th>Unread</th><th>Types</th><th>Status</th><th>Last (UTC)</th><th>Last message</th><th></th></tr>{rows}</table>{detail}'''
    return page('Messages', body, nav_html(me, csrf, people))


def admin_questions_page(people, me, csrf, message='', ok=False):
    hidden = f'<input type="hidden" name="csrf" value="{esc(csrf)}">'
    questions = people.questions(published_only=False)
    published = questions and all(q['published_at'] for q in questions)
    state = (f'<p class="ok">Published {when(questions[0]["published_at"])} UTC: new people answer these. Edits apply at once.</p>' if published else
             '<p class="err">Draft: nobody is asked these until you publish.</p>' if questions else
             '<p class="note">No questions yet. Build them from your answer bank, or add them one by one.</p>')
    kinds = lambda chosen: ''.join(f'<option value="{k}"{" selected" if k == chosen else ""}>{esc(v)}</option>' for k, v in QUESTION_KINDS.items())

    def editor(q, n):
        qid = q['id'] if q else 'new'
        return f'''<form method="post" action="/gateway/admin/questions/save" style="border-top:1px solid #888;padding:.6em 0;max-width:46em">{hidden}
<input type="hidden" name="id" value="{qid}"><b>{n}.</b><label>Question<input name="question" value="{esc(q["question"] if q else "")}" required></label>
<label>Kind<select name="kind">{kinds(q["kind"] if q else "text")}</select></label>
<label>Choices (one per line; for choice questions)<textarea name="options" rows="3" style="width:100%">{esc(chr(10).join(q["options"]) if q else "")}</textarea></label>
<label>Help (optional)<input name="help" value="{esc(q["help"] if q else "")}"></label>
<label style="display:flex;gap:.5em;align-items:center"><input type="checkbox" name="required" value="1" style="width:auto;margin:0"{" checked" if q and q["required"] else ""}>Required</label>
{f'<p class="note">Fills: {esc(", ".join(q["bank_ids"]) or "a new entry")}</p>' if q else ''}<button>{"Save" if q else "Add question"}</button>
{f'<button formaction="/gateway/admin/questions/move" name="step" value="-1" formnovalidate>Up</button><button formaction="/gateway/admin/questions/move" name="step" value="1" formnovalidate>Down</button><button formaction="/gateway/admin/questions/delete" formnovalidate>Delete</button>' if q else ''}</form>'''
    body = f'''{message_html(message, ok)}{state}
<form method="post" action="/gateway/admin/questions/standard">{hidden}<button>Use the standard 50 questions</button></form>
<p class="note">The 50 questions application forms ask most, all required, published at once. Everyone who isn't an admin
answers the ones they're missing before they reach the dashboard again. It replaces this list.</p>
<form method="post" action="/gateway/admin/questions/build">{hidden}<button>Build the questions from my answer bank</button></form>
<p class="note">The AI (on your account) reads your whole answer bank and your answer style, merges questions that ask the same
thing, and leaves out company-specific and work-history ones. It replaces this list as a draft. It can take a minute or two.</p>
{f'<form method="post" action="/gateway/admin/questions/publish">{hidden}<button>Publish these {len(questions)} questions</button></form>' if questions and not published else ''}
{"".join(editor(q, n) for n, q in enumerate(questions, start=1))}<h2>Add a question</h2>{editor(None, len(questions) + 1)}'''
    return page('Getting started questions', body, nav_html(me, csrf, people))


def cookie_of(header, name):
    for part in (header or '').split(';'):
        k, _, v = part.strip().partition('=')
        if k == name:
            return v
    return None


def read_gateway_secret(path):
    """The secret in the file, or '' when there is no file or it is blank."""
    try:
        with open(path, encoding='utf-8') as f:
            return f.read().strip()
    except FileNotFoundError:
        return ''


def load_gateway_secret(path):
    """The secret the dashboard checks to know a request comes from here. Made once, readable by this account only."""
    secret = read_gateway_secret(path)
    if secret:
        return secret
    secret = secrets.token_urlsafe(32)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        # Another gateway starting now may have just made it and be writing its secret: give it a moment.
        for _ in range(20):
            time.sleep(0.05)
            if existing := read_gateway_secret(path):
                return existing
        # Still blank: left by a start that stopped halfway, or emptied. Write the new secret into it.
        os.chmod(path, 0o600)
        fd = os.open(path, os.O_WRONLY | os.O_TRUNC)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        f.write(secret + '\n')
    return secret


# ---------- the gateway ----------

def host_only(value):
    """The host name of a Host header or netloc, lower case, without the port: '[::1]:443' -> '[::1]', 'A.com:8' -> 'a.com'."""
    value = (value or '').strip().lower()
    if value.startswith('['):
        return value.partition(']')[0] + ']'
    return value.partition(':')[0]


class Gateway:
    def __init__(self, people, public_origin, secret, dashboard_port=4173, clock=time.time, backend_host='127.0.0.1', log=None, server_port=5070,
                 redirect_hosts=(), extension_id=None):
        self.server_port = server_port
        # Smart Filler's fixed id (its manifest key): /ext/ calls must come from chrome-extension://<it>. Worked out from
        # filler/manifest.json when not given; None (any extension) only when the manifest has no key.
        try:
            manifest = filler_manifest()
        except (OSError, ValueError):
            manifest = {}
        self.extension_version = manifest.get('version', '')
        self.extension_id = extension_id or (extension_id_of(manifest['key']) if manifest.get('key') else None)
        self.people = people
        self.public_origin = public_origin.rstrip('/')
        # Old or other addresses (like the server's IP) that send people to public_origin with a 301. The new address
        # always comes from public_origin, never from the request.
        self.local_host = urlsplit(self.public_origin).netloc if urlsplit(self.public_origin).scheme == 'http' else None
        self.redirect_hosts = {host_only(h) for h in redirect_hosts} - {host_only(urlsplit(self.public_origin).netloc)}
        self.secret = secret
        self.dashboard_port = dashboard_port
        self.clock = clock
        self.sessions = Sessions(clock)
        self.backend_host = backend_host
        self.log = log or (lambda line: print(line, flush=True))  # flushed: IIS writes it to a file as it comes
        self.ip_fails = {}
        self.ip_lock = threading.Lock()
        self.ext_calls = {}

    # Failed sign-ins (and access requests) per address, so one address can't try many emails or flood requests.
    def ip_blocked(self, ip):
        now = self.clock()
        with self.ip_lock:
            recent = [t for t in self.ip_fails.get(ip, []) if now - t < IP_WINDOW]
            self.ip_fails[ip] = recent
            return len(recent) >= IP_FAILS

    def ip_failed(self, ip):
        with self.ip_lock:
            self.ip_fails.setdefault(ip, []).append(self.clock())

    def check_sign_in(self, address, password, ip, agent='', via='dashboard', must_be=None):
        """(user, row id, None) when the email and password are right, or (None, None, message). The message never says
        which part was wrong. must_be: the id the password has to belong to (Smart Filler's one-time sign-in, where the
        key already says who it is); another person's right password counts as a wrong one."""
        wrong = 'That email or password is not right.'
        p = self.people
        if self.ip_blocked(ip):
            p.sign_in_row(None, address, ip, agent, 'blocked_ip', via=via)
            return None, None, 'Too many tries from this address. Wait 15 minutes.'
        user = p.by_email(address) if EMAIL.fullmatch((address or '').strip()) else None
        now = self.clock()
        if user and user['locked_until'] and user['locked_until'] > now_iso(now):
            check_password(password or '', DUMMY_HASH)
            self.ip_failed(ip)
            p.sign_in_row(user['id'], address, ip, agent, 'locked', via=via)
            return None, None, 'This account is locked for 15 minutes after too many wrong tries.'
        ok_password = check_password(password or '', user['password_hash'] if user else DUMMY_HASH)
        if must_be and user and user['id'] != must_be:
            ok_password, user = False, None
        if not user or not ok_password:
            self.ip_failed(ip)
            if user:
                fails = user['failed_sign_ins'] + 1
                lock = now_iso(now + LOCK_SECONDS) if fails >= MAX_FAILS else None
                p.write('UPDATE users SET failed_sign_ins = ?, locked_until = ? WHERE id = ?', (0 if lock else fails, lock, user['id']))
            p.sign_in_row(user['id'] if user else None, address, ip, agent, 'wrong_password', via=via)
            return None, None, wrong
        if user['status'] in ('rejected', 'removed'):
            p.sign_in_row(user['id'], address, ip, agent, 'not_approved', via=via)
            return None, None, 'Your request was not approved.' if user['status'] == 'rejected' else 'Your access was removed.'
        p.write('UPDATE users SET failed_sign_ins = 0, locked_until = NULL WHERE id = ?', (user['id'],))
        user = p.by_id(user['id'])
        return user, p.sign_in_row(user['id'], address, ip, agent, 'ok', via=via), None

    def extension_sign_in(self, key, address, password, device, ip, agent='', version=None):
        """Smart Filler's one-time sign-in on a Chrome: the key in its download and the person's own email and password
        must name the same approved person. Then this Chrome's key alone is enough; no session is made.
        Returns (user, None) or (None, (status, message))."""
        if self.ip_blocked(ip):
            self.people.sign_in_row(None, address, ip, agent, 'blocked_ip', via='extension')
            return None, (429, 'Too many tries from this address. Wait 15 minutes.')
        if not DEVICE.fullmatch(device or ''):
            return None, (400, 'Smart Filler sent no Chrome id. Reload it on chrome://extensions and try again.')
        owner = self.people.by_key(key)
        if not owner:
            self.ip_failed(ip)
            return None, (401, 'This Smart Filler is not linked to an approved account any more. Download it again from the website.')
        user, _, message = self.check_sign_in(address, password, ip, agent, via='extension', must_be=owner['id'])
        if not user:
            return None, (429 if message.startswith('Too many') else 401, message)
        self.people.device_signed_in(user['id'], device, ip, agent, version)
        self.log(f'Smart Filler signed in: {user["email"]} from {ip}')
        return user, None

    def extension_caller(self, key, device, ip):
        """Who a Smart Filler call is from: (user, None), or (None, (status, message, extra fields)). The key must be an
        approved person's current one, from a Chrome that did its one-time sign-in; people who aren't admins must have
        finished Getting started; and each person has EXT_CALLS a minute."""
        if self.ip_blocked(ip):
            return None, (429, 'Too many tries from this address. Wait 15 minutes.', {})
        user = self.people.by_key(key)
        if not user:
            self.ip_failed(ip)
            return None, (401, 'This Smart Filler is not linked to an approved account any more. Download it again from the website.', {})
        if not self.people.device_allowed(user['id'], device):
            return None, (401, 'Sign in once in Smart Filler with your website email and password.', {'signIn': True})
        if user['role'] != 'admin' and self.people.start_state(user) != 'done':
            return None, (403, 'Finish Getting started on the website first.', {})
        now = self.clock()
        with self.ip_lock:
            recent = [t for t in self.ext_calls.get(user['id'], []) if now - t < 60]
            if len(recent) >= EXT_CALLS:
                self.ext_calls[user['id']] = recent
                return None, (429, 'Smart Filler is asking too fast. Wait a minute.', {})
            recent.append(now)
            self.ext_calls[user['id']] = recent
        return user, None

    def sign_in(self, address, password, ip, agent=''):
        """(token, None) signed in, or (None, message). The message never says which part was wrong."""
        p = self.people
        user, row, message = self.check_sign_in(address, password, ip, agent)
        if not user:
            return None, message
        token = self.sessions.create(user, row)
        p.session_row(user['id'], row, token)
        self.log(f'signed in: {user["email"]} from {ip}')
        return token, None

    def user_for(self, token, ip=''):
        """The signed-in person and their session, or (None, None). A session ends when its person's password, code,
        status or key changed since it began, or its time ran out; the end is recorded."""
        s, ended = self.sessions.find(token)
        if ended:
            self.people.session_ended(ended[0]['id'], ended[0]['row'], ended[1])
        if not s:
            return None, None
        user = self.people.by_id(s['id'])
        if not user or People.stamp(user) != s['stamp']:
            self.sessions.end(token)
            reason = 'removed' if not user or user['status'] == 'removed' else 'password_reset'
            self.people.session_ended(s['id'], s['row'], reason)
            return None, None
        if self.clock() - s['noted'] > 60:
            s['noted'] = self.clock()
            self.people.session_active(s['row'], user['id'], ip)
        return user, s

    def ask_server(self, path, user, timeout=300, body=None):
        """The app's server does the AI work of Getting started for the signed-in person (docs/onboarding-and-messages.md).
        Returns its JSON reply, or {'ok': False, 'message': ...} when it can't be reached."""
        conn = http.client.HTTPConnection(self.backend_host, self.server_port, timeout=timeout)
        try:
            conn.request('POST', path, body=json.dumps(body or {}).encode(), headers={'Content-Type': 'application/json', 'Host': f'127.0.0.1:{self.server_port}',
                                                            GATEWAY_HEADER: self.secret, USER_HEADER: user['id']})
            res = conn.getresponse()
            data = res.read()
            try:
                return json.loads(data)
            except ValueError:
                return {'ok': False, 'message': f'The app answered {res.status}.'}
        except OSError:
            return {'ok': False, 'message': 'Job Apply is not running on the server right now. Try again in a few minutes.'}
        finally:
            conn.close()

    def same_origin(self, headers):
        origin = headers.get('Origin')
        if origin:
            return origin.rstrip('/') == self.public_origin
        referer = headers.get('Referer')
        if referer:
            parts = urlsplit(referer)
            return f'{parts.scheme}://{parts.netloc}' == self.public_origin
        return False

    def handler(self):
        gw = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'
            server_version = 'JobApplyGateway'
            sys_version = ''

            def log_message(self, fmt, *args):
                pass  # one line per request is written in handle_one_request instead, without query strings

            def client_ip(self):
                # Behind the reverse proxy (the gateway only listens on 127.0.0.1): it appends the real address last.
                forwarded = self.headers.get('X-Forwarded-For')
                return address_only(forwarded.split(',')[-1]) if forwarded else self.client_address[0]

            def reply(self, status, body, content_type='text/html; charset=utf-8', headers=None):
                data = body.encode() if isinstance(body, str) else body
                # Answered before the request's body was read (a refusal): read it now and throw it away, or IIS, which
                # reuses the connection, would send the unread bytes on as the start of the next request. (Closing instead
                # can reset the connection on Windows and lose this answer.) Only a body too large to read closes it.
                length = int(self.headers.get('Content-Length') or 0) if not self.body_read else 0
                unread = length > MAX_BODY
                if 0 < length <= MAX_BODY:
                    self.rfile.read(length)
                    self.body_read = True
                if unread:
                    self.close_connection = True
                self.send_response(status)
                for k, v in {**SECURITY_HEADERS, 'Content-Type': content_type, 'Cache-Control': 'no-store',
                             'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'",
                             'Content-Length': str(len(data)), **({'Connection': 'close'} if unread else {}), **(headers or {})}.items():
                    for item in (v if isinstance(v, list) else [v]):
                        self.send_header(k, item)
                self.end_headers()
                if self.command != 'HEAD':
                    self.wfile.write(data)
                self.status_sent = status

            def go(self, where, cookies=()):
                return self.reply(303, '', headers={'Location': where, **({'Set-Cookie': list(cookies)} if cookies else {})})

            def body(self):
                length = int(self.headers.get('Content-Length') or 0)
                if length > MAX_BODY:
                    raise ValueError('too large')
                data = self.rfile.read(length) if length else b''
                self.body_read = True
                return data

            def form(self):
                parsed = parse_qs(self.body().decode('utf-8', 'replace'))
                form = {k: v[0] for k, v in parsed.items()}
                form['answer_list'] = parsed.get('answer', [])
                return form

            def handle_one_request(self):
                self.status_sent = None
                self.body_read = False
                self.who = '-'
                super().handle_one_request()
                if getattr(self, 'command', None) and self.status_sent:
                    gw.log(f'{time.strftime("%Y-%m-%d %H:%M:%S")} {self.client_ip()} {self.who} {self.command} '
                           f'{urlsplit(self.path).path[:200]} {self.status_sent}')

            def do_GET(self):
                self.route()

            def do_HEAD(self):
                self.route()

            def do_POST(self):
                self.route()

            def do_PUT(self):
                self.route()

            def do_DELETE(self):
                self.route()

            def do_PATCH(self):
                self.route()

            def json_reply(self, status, data):
                # Smart Filler shows "a new version is ready" when this is newer than itself.
                latest = {'X-Smart-Filler-Latest': gw.extension_version} if gw.extension_version else {}
                return self.reply(status, json.dumps(data), 'application/json', headers=latest)

            def extension(self, path):
                """Smart Filler's calls (docs/phase-2-extension.md). No cookie: its key says who it is. The page's
                Origin and form value don't apply; instead the call must come from the extension (or carry no Origin)."""
                origin = self.headers.get('Origin')
                wanted = f'chrome-extension://{gw.extension_id}' if gw.extension_id else None
                if origin and not (origin == wanted if wanted else origin.startswith('chrome-extension://')):
                    return self.json_reply(403, {'ok': False, 'message': 'Not allowed.'})
                if path == '/ext/sign-in':
                    if self.command != 'POST':
                        return self.json_reply(405, {'ok': False, 'message': 'Not allowed.'})
                    try:
                        body = json.loads(self.body() or b'{}')
                        if not isinstance(body, dict):
                            raise ValueError
                    except ValueError:
                        return self.json_reply(400, {'ok': False, 'message': 'Bad request.'})
                    user, problem = gw.extension_sign_in(self.headers.get(KEY_HEADER) or '', str(body.get('email') or ''),
                                                         str(body.get('password') or ''), str(body.get('device') or ''), self.client_ip(),
                                                         self.headers.get('User-Agent', ''), str(body.get('version') or ''))
                    if not user:
                        return self.json_reply(problem[0], {'ok': False, 'message': problem[1]})
                    self.who = user['email']
                    return self.json_reply(200, {'ok': True, 'name': user['name']})
                key = self.headers.get(KEY_HEADER) or ''
                user, problem = gw.extension_caller(key, self.headers.get(DEVICE_HEADER) or '', self.client_ip())
                if not user:
                    return self.json_reply(problem[0], {'ok': False, 'message': problem[1], **problem[2]})
                self.who = user['email']
                route = ext_route(path)
                if not route:
                    return self.json_reply(404, {'ok': False, 'message': 'Not found.'})
                target, inner, admins_only = route
                if admins_only and user['role'] != 'admin':
                    return self.json_reply(403, {'ok': False, 'message': 'Only admins can start this on the server.'})
                query = urlsplit(self.path).query
                extra = {'X-Forwarded-For': self.client_ip()}
                for name in (DEVICE_HEADER, VERSION_HEADER):
                    if self.headers.get(name):
                        extra[name] = self.headers.get(name)[:64]
                if target == 'server':
                    # The server checks the key itself, and that it names the same person as the gateway's header.
                    extra[KEY_HEADER] = key
                # The dashboard takes the person from the gateway's secret and header only (no key is sent to it).
                port = gw.server_port if target == 'server' else gw.dashboard_port
                try:
                    return self.proxy(user, port, inner + ('?' + query if query else ''), extra, as_json=True)
                except ValueError:  # the body is over MAX_BODY
                    return self.json_reply(413, {'ok': False, 'message': 'That is too large.'})

            def anonymous_form(self, render, status=200):
                """A page with a form for someone not signed in (sign-in, request): its CSRF value is also a cookie."""
                csrf = secrets.token_urlsafe(24)
                self.reply(status, render(csrf), headers={'Set-Cookie': f'{LOGIN_COOKIE}={csrf}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=900'})

            def anonymous_csrf_ok(self, form):
                expected = cookie_of(self.headers.get('Cookie'), LOGIN_COOKIE)
                return bool(expected) and hmac.compare_digest(expected, form.get('csrf', ''))

            def session_cookie(self, token):
                return [f'{SESSION_COOKIE}={token}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age={SESSION_SECONDS}',
                        f'{LOGIN_COOKIE}=; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=0']

            def route(self):
                if not self.path.startswith('/') or self.path.startswith('//'):
                    return self.reply(400, page('Bad request', ''))
                if gw.redirect_hosts and host_only(self.headers.get('Host')) in gw.redirect_hosts:
                    return self.reply(301, '', headers={'Location': gw.public_origin + self.path})
                # On the Mac's own http://localhost address, only that exact name is served (stops DNS rebinding).
                if gw.local_host and (self.headers.get('Host') or '').lower() != gw.local_host:
                    return self.reply(421, '')
                path = urlsplit(self.path).path
                if path.startswith('/ext/'):
                    return self.extension(path)
                canonical = gateway_path(path)
                if canonical != path:
                    if self.command not in ('GET', 'HEAD'):
                        return self.reply(404, page('Not found', ''))
                    query = urlsplit(self.path).query
                    return self.go(canonical + ('?' + query if query else ''))
                cookies = self.headers.get('Cookie')
                unsafe = self.command not in ('GET', 'HEAD')
                if unsafe and not gw.same_origin(self.headers):
                    return self.reply(403, page('Not allowed', '<p>This request did not come from the Job Apply page.</p>'))
                try:
                    if path in ('/gateway/login', '/gateway/request'):
                        return self.anonymous(path, cookies)
                    token = cookie_of(cookies, SESSION_COOKIE)
                    user, session = gw.user_for(token, self.client_ip())
                    if not user:
                        if self.command == 'GET' and 'text/html' in (self.headers.get('Accept') or ''):
                            query = urlsplit(self.path).query
                            back = return_to(path + ('?' + query if query else ''))
                            return self.go('/gateway/login' + ('?next=' + quote(back, safe='') if back else ''))
                        return self.reply(401, json.dumps({'error': 'Signed out. Reload the page to sign in.'}), 'application/json')
                    self.who = user['email']
                    if path.startswith('/gateway/'):
                        return self.signed_in(path, user, session, token)
                    if path == '/open':
                        return self.reply(404, page('Not found', ''))
                    if user['status'] != 'approved':
                        return self.go('/gateway/account') if self.command == 'GET' else self.reply(403, page('Not approved yet', ''))
                    if gw.people.start_state(user) != 'done':
                        if self.command == 'GET' and 'text/html' in (self.headers.get('Accept') or ''):
                            return self.go('/gateway/start')
                        return self.reply(403, json.dumps({'error': 'Finish Getting started first.'}), 'application/json')
                    return self.proxy(user)
                except ValueError as e:
                    return self.reply(413 if str(e) == 'too large' else 400, page('Not accepted', f'<p class="err">{esc(e)}</p>'))

            def anonymous(self, path, cookies):
                ip = self.client_ip()
                if path == '/gateway/login':
                    if not unsafe_method(self):
                        back = return_to((parse_qs(urlsplit(self.path).query).get('next') or [''])[0])
                        return self.anonymous_form(lambda c: login_page(c, next_path=back))
                    form = self.form()
                    back = return_to(form.get('next'))
                    if not self.anonymous_csrf_ok(form):
                        return self.anonymous_form(lambda c: login_page(c, 'The sign-in page expired. Try again.', back), 403)
                    token, outcome = gw.sign_in(form.get('email'), form.get('password'), ip, self.headers.get('User-Agent'))
                    if not token:
                        return self.anonymous_form(lambda c: login_page(c, outcome, back), 401)
                    self.who = (form.get('email') or '').strip()
                    return self.go(back or '/', self.session_cookie(token))
                # /gateway/request
                if not unsafe_method(self):
                    return self.anonymous_form(request_page)
                form = self.form()
                if not self.anonymous_csrf_ok(form):
                    return self.anonymous_form(lambda c: request_page(c, 'The page expired. Try again.'), 403)
                if gw.ip_blocked(ip):
                    return self.anonymous_form(lambda c: request_page(c, 'Too many tries from this address. Wait 15 minutes.'), 429)
                gw.ip_failed(ip)  # every request counts toward the address's limit, so nobody can flood the list
                if form.get('password') != form.get('again'):
                    return self.anonymous_form(lambda c: request_page(c, "The passwords don't match."), 400)
                try:
                    gw.people.request(form.get('name'), form.get('email'), form.get('password'))
                except ValueError as e:
                    return self.anonymous_form(lambda c: request_page(c, str(e)), 400)
                return self.reply(200, request_page('', done=True))

            def signed_in(self, path, user, session, token):
                ip = self.client_ip()
                people = gw.people
                if unsafe_method(self):
                    if self.headers.get('Content-Type', '').startswith('multipart/form-data'):
                        form, upload = multipart(self.headers.get('Content-Type'), self.body())
                    else:
                        form, upload = self.form(), None
                    if not hmac.compare_digest(session['csrf'], form.get('csrf', '')):
                        return self.reply(403, page('The page expired', '<p><a href="/gateway/account">Go back</a> and try again.</p>'))
                else:
                    form, upload = {}, None
                if path == '/gateway/logout' and unsafe_method(self):
                    s = gw.sessions.end(token)
                    if s:
                        people.session_ended(s['id'], s['row'], 'signed_out')
                    return self.go('/gateway/login', [f'{SESSION_COOKIE}=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'])
                if path == '/gateway/account':
                    return self.reply(200, account_page(people, user, session['csrf']))
                if path.startswith('/gateway/extension') and user['status'] == 'approved':
                    return self.extension_page(path, user, session)
                if path == '/gateway/account/device/remove' and unsafe_method(self) and user['status'] == 'approved':
                    try:
                        people.remove_device(user['id'], int(form.get('id') or 0), user['id'], ip)
                    except ValueError as e:
                        return self.reply(400, account_page(people, user, session['csrf'], str(e)))
                    return self.reply(200, account_page(people, user, session['csrf'], 'Removed: that Chrome has to sign in again.', ok=True))
                if path == '/gateway/account/upload' and unsafe_method(self) and user['status'] == 'approved':
                    try:
                        note = people.save_upload(user, form.get('kind'), *(upload or ('', b'')), ip=ip)
                    except ValueError as e:
                        return self.reply(400, account_page(people, user, session['csrf'], str(e)))
                    return self.reply(200, account_page(people, user, session['csrf'], note, ok=True))
                if path.startswith('/gateway/start') and user['status'] == 'approved':
                    return self.getting_started(path, user, session, form, upload, ip)
                if path.startswith('/gateway/messages') and user['status'] == 'approved':
                    if path == '/gateway/messages/send' and unsafe_method(self):
                        try:
                            people.send_message(user['id'], user, form.get('type'), form.get('body'), ip)
                        except ValueError as e:
                            return self.reply(400, messages_page(people, user, session['csrf'], str(e)))
                        return self.reply(200, messages_page(people, user, session['csrf'], 'Sent.', ok=True))
                    return self.reply(200, messages_page(people, user, session['csrf']))
                if path.startswith('/gateway/admin'):
                    if user['role'] != 'admin' or user['status'] != 'approved':
                        return self.reply(404, page('Not found', ''))
                    if path == '/gateway/admin':
                        return self.reply(200, admin_page(people, user, session['csrf']))
                    if path.startswith('/gateway/admin/messages') or path.startswith('/gateway/admin/questions'):
                        return self.admin_extra(path, user, session, form, ip)
                    if not unsafe_method(self):
                        return self.reply(405, page('Not allowed', ''))
                    try:
                        target = form.get('id', '')
                        if path == '/gateway/admin/decide':
                            people.decide(target, user['id'], form.get('decision') == 'approve', ip=ip, key_secret=gw.secret)
                            note = 'Approved: they can sign in, and their Smart Filler key is made.' if form.get('decision') == 'approve' else 'Rejected.'
                        elif path == '/gateway/admin/key/show':
                            person = people.by_id(target)
                            key = people.key_of(person, gw.secret)
                            if not key:
                                raise ValueError('That person has no Smart Filler key.')
                            people.activity(user['id'], 'admin.key.show', target, ip=ip)
                            return self.reply(200, admin_page(people, user, session['csrf'], shown_key=(person['name'], key)))
                        elif path == '/gateway/admin/key/new':
                            people.make_key(target, gw.secret, user['id'], ip)
                            note = 'New key made: their old download stops working. They download Smart Filler again and sign in once.'
                        elif path == '/gateway/admin/price':
                            people.set_price(target, form.get('price', ''), user['id'], ip)
                            note = 'Price saved.'
                        elif path == '/gateway/admin/credit':
                            add = form.get('action') != 'remove'
                            w = people.change_credit(target, form.get('usd', ''), add, user['id'], ip)
                            note = f'{"Added" if add else "Removed"} {dollars(form.get("usd"))}. Wallet: {dollars(w["left"])} left.'
                        elif path == '/gateway/admin/remove':
                            people.remove(target, user['id'], ip)
                            note = 'Removed: their sign-in and key stopped working.'
                        elif path == '/gateway/admin/rename':
                            people.rename(target, form.get('name'), user['id'], ip)
                            note = 'Name changed.'
                        elif path == '/gateway/admin/paid':
                            people.write('UPDATE billing SET paid = ?, paid_at = ? WHERE user_id = ? AND month = ?',
                                         (int(form.get('paid') == '1'), now_iso() if form.get('paid') == '1' else None, target, form.get('month')))
                            note = 'Billing updated.'
                        else:
                            return self.reply(404, page('Not found', ''))
                    except (ValueError, TypeError) as e:
                        return self.reply(400, admin_page(people, user, session['csrf'], str(e)))
                    return self.reply(200, admin_page(people, user, session['csrf'], note, ok=True))
                return self.reply(404, page('Not found', ''))

            def extension_page(self, path, user, session):
                """Download Smart Filler: the page with its steps, the person's own zip, and the step pictures."""
                people = gw.people
                ready = user['role'] == 'admin' or people.start_state(user) == 'done'
                shot = re.fullmatch(r'/gateway/extension/img/([a-z0-9-]{1,40})\.png', path)
                if shot:
                    file_path = os.path.join(STATIC_DIR, shot.group(1) + '.png')
                    if not os.path.isfile(file_path):
                        return self.reply(404, page('Not found', ''))
                    with open(file_path, 'rb') as f:
                        return self.reply(200, f.read(), 'image/png', headers={'Cache-Control': 'private, max-age=3600'})
                if path == '/gateway/extension/sample-template.docx' and not unsafe_method(self):
                    with open(os.path.join(STATIC_DIR, 'sample-resume-template.docx'), 'rb') as f:
                        return self.reply(200, f.read(), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                                          headers={'Content-Disposition': 'attachment; filename="sample-resume-template.docx"'})
                if path == '/gateway/extension/download' and not unsafe_method(self):
                    key = people.key_of(user, gw.secret)
                    if not ready or not key:
                        return self.go('/gateway/extension')
                    try:
                        data = extension_zip(gw.public_origin, key, user['name'])
                    except OSError as e:  # the gateway can't read filler\ (its app pool needs read access there)
                        gw.log(f'Smart Filler download failed: {e.__class__.__name__}')
                        return self.reply(503, page('Smart Filler', '<p class="err">The download isn\'t available right now. '
                                                                    'Tell the admin (Messages).</p>', nav_html(user, session['csrf'], people)))
                    people.activity(user['id'], 'extension.download', gw.extension_version, ip=self.client_ip())
                    return self.reply(200, data, 'application/zip', headers={'Content-Disposition': 'attachment; filename="smart-filler.zip"'})
                if path == '/gateway/extension':
                    welcome = 'welcome=1' in (urlsplit(self.path).query or '')
                    return self.reply(200, extension_help_page(people, user, session['csrf'], gw.extension_version, ready,
                                                               bool(people.key_of(user, gw.secret)), welcome=welcome),
                                      headers={'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; "
                                                                          "form-action 'self'; frame-ancestors 'none'"})
                return self.reply(404, page('Not found', ''))

            def getting_started(self, path, user, session, form, upload, ip):
                people, csrf = gw.people, session['csrf']
                if people.start_state(user) == 'done' and path != '/gateway/start':
                    return self.go('/')
                people.begin(user['id'])
                if path == '/gateway/start/preview.png' and not unsafe_method(self):
                    png = people.private_path(user, 'template-built.png')
                    if not os.path.isfile(png):
                        return self.reply(404, page('Not found', ''))
                    with open(png, 'rb') as f:
                        return self.reply(200, f.read(), 'image/png')
                if not unsafe_method(self):
                    query = parse_qs(urlsplit(self.path).query)
                    at = query.get('q', [None])[0]
                    return self.reply(200, start_page(people, user, csrf, at=int(at) if at and at.isdigit() else None))
                try:
                    if path == '/gateway/start/answer':
                        go = form.get('go', '')
                        q = None
                        values = form.get('answer_list') or []
                        try:
                            q = people.save_answer(user, form.get('question'), values, ip)
                        except ValueError as e:
                            index = next((i for i, x in enumerate(people.questions()) if str(x['id']) == str(form.get('question'))), 0)
                            back = go.isdigit() and int(go) < index
                            if not back:
                                return self.reply(400, start_page(people, user, csrf, str(e), at=index))
                        index = int(go) if go.isdigit() else None
                        if index is not None and index >= len(people.questions()):
                            index = None  # past the last question: through the list
                            people.write('UPDATE onboarding SET questions_done_at = COALESCE(questions_done_at, ?) WHERE user_id = ?',
                                         (now_iso(gw.clock()), user['id']))
                        if people.complete_if_ready(user):
                            return self.go('/gateway/extension?welcome=1')
                        if people.start_state(user) == 'setup' and index is None:
                            return self.run_setup(user, csrf)
                        return self.reply(200, start_page(people, user, csrf, at=index))
                    if path == '/gateway/start/run-setup':
                        return self.run_setup(user, csrf)
                    if path == '/gateway/start/setup':
                        saved = people.apply_setup(user, form, ip)
                        if people.complete_if_ready(user):
                            return self.go('/gateway/extension?welcome=1')
                        return self.reply(200, start_page(people, user, csrf, 'Saved: ' + ', '.join(saved) + '.', ok=True))
                    if path == '/gateway/start/setup-skip':
                        people.skip_setup(user['id'])
                        if people.complete_if_ready(user):
                            return self.go('/gateway/extension?welcome=1')
                        return self.go('/gateway/start')
                    if path == '/gateway/start/read-resume':
                        return self.read_resume(user, csrf)
                    if path == '/gateway/start/skip-resume':
                        people.skip_resume_reading(user['id'])
                        return self.go('/gateway/start')
                    if path == '/gateway/start/review':
                        kept = people.save_review(user, form, ip)
                        if people.complete_if_ready(user):
                            return self.go('/gateway/extension?welcome=1')
                        if people.start_state(user) == 'setup':
                            return self.run_setup(user, csrf)
                        return self.reply(200, start_page(people, user, csrf, f'Saved {kept} answer{"" if kept == 1 else "s"} from your resume. '
                                                                        'Now the questions your resume doesn\'t answer.', ok=True))
                    if path == '/gateway/start/upload':
                        if form.get('kind') not in ('template', 'resume_pdf', 'cover_letter'):
                            raise ValueError('Choose what the file is.')
                        note = people.save_upload(user, form.get('kind'), *(upload or ('', b'')), ip=ip)
                        if form.get('kind') == 'cover_letter':
                            people.write("UPDATE onboarding SET cover_letter_source = 'uploaded' WHERE user_id = ?", (user['id'],))
                        if form.get('kind') == 'template' and not template_has_marker(os.path.join(people.folder(user), 'private', 'Template.docx')):
                            return self.reply(200, page('Getting started', missing_marker_html(csrf, 'That one has no {{JOB_DETAILS}} either.'),
                                                        nav_html(user, csrf, people)))
                        return self.reply(200, start_page(people, user, csrf, note + ' Now press Save and continue.', ok=True))
                    if path == '/gateway/start/cover-letter':
                        reply = gw.ask_server('/onboarding/cover-letter', user)
                        if not reply.get('ok'):
                            raise ValueError(reply.get('message') or 'The cover letter could not be written.')
                        people.note_generated_letter(user, ip)
                        return self.reply(200, start_page(people, user, csrf, 'Your cover letter is written.', ok=True, letter=reply.get('text')))
                    if path == '/gateway/start/finish':
                        chosen_files = form.get('_files') or {}
                        made = people.save_resume_source(user, *chosen_files['source'], ip=ip) if chosen_files.get('source') else None
                        for kind in ('template', 'resume_pdf', 'cover_letter'):
                            chosen = chosen_files.get(kind)
                            if chosen:
                                people.save_upload(user, kind, *chosen, ip=ip)
                                if kind == 'cover_letter':
                                    people.write("UPDATE onboarding SET cover_letter_source = 'uploaded' WHERE user_id = ?", (user['id'],))
                        if not people.has_file(user['id'], 'template'):
                            # No template yet: their resume is read into fields to check, then built in the standard design.
                            source = made if made in ('pdf', 'docx') else ('pdf' if people.has_file(user['id'], 'resume_pdf') else
                                                                         'docx' if os.path.isfile(people.private_path(user, 'resume-source.docx')) else None)
                            if not source:
                                raise ValueError('Choose your resume (a PDF or a Word file).')
                            return self.read_resume_fields(user, csrf, source)
                        return self.after_files(user, csrf, form, ip)
                    if path == '/gateway/start/resume-build':
                        reply = gw.ask_server('/onboarding/resume-build', user, body=resume_fields_from_form(form))
                        if not reply.get('ok'):
                            raise ValueError(f'Your resume could not be built ({reply.get("message") or "no answer"}).')
                        return self.go('/gateway/start')
                    if path == '/gateway/start/resume-again':
                        people.edit_resume_again(user['id'])
                        return self.go('/gateway/start')
                    if path == '/gateway/start/resume-use':
                        people.use_built_resume(user, ip)
                        return self.after_files(user, csrf, {'untailored': '1'}, ip)
                except ValueError as e:
                    return self.reply(400, start_page(people, user, csrf, str(e)))
                return self.reply(404, page('Not found', ''))

            def after_files(self, user, csrf, form, ip):
                """Their template and cover letter are in: check the template can be tailored, write the cover letter
                if they gave none, then on to reading their resume, the questions, the setup."""
                people = gw.people
                # Without {{JOB_DETAILS}} nothing breaks, but every job gets the same, untailored resume: say so.
                if not form.get('untailored') and not template_has_marker(people.private_path(user, 'Template.docx')):
                    return self.reply(200, page('Getting started', missing_marker_html(csrf), nav_html(user, csrf, people)))
                if not people.has_file(user['id'], 'cover_letter'):
                    reply = gw.ask_server('/onboarding/cover-letter', user)
                    if not reply.get('ok'):
                        raise ValueError((reply.get('message') or 'The cover letter could not be written.') + ' You can upload your own instead.')
                    people.note_generated_letter(user, ip)
                people.finish_start(user)
                # Next: the AI reads the resume and answers what it can, for them to check.
                if people.start_state(user) == 'resume':
                    return self.read_resume(user, csrf)
                if people.start_state(user) == 'setup':
                    return self.run_setup(user, csrf)
                if people.complete_if_ready(user):
                    # Then Smart Filler, which runs their searches and fills applications (nothing runs without it).
                    return self.go('/gateway/extension?welcome=1')
                return self.go('/gateway/start')

            def read_resume_fields(self, user, csrf, source):
                """The AI reads the resume they have into fields, for them to check and edit (the next page)."""
                reply = gw.ask_server('/onboarding/resume-read', user, body={'source': source})
                if reply.get('ok'):
                    return self.go('/gateway/start')
                return self.reply(200, start_page(gw.people, user, csrf, f'I couldn\'t read your resume ({reply.get("message") or "no answer"}). '
                                                                         'Try again, or upload your own template with the markers instead.'))

            def run_setup(self, user, csrf):
                """The server sets up their job search from resume and answers (onboarding.setup_from_resume); they check it
                next. When the server can't be reached, they can skip it and set things up on the dashboard."""
                reply = gw.ask_server('/onboarding/setup', user)
                if reply.get('ok') or gw.people.setup_draft(user['id']):
                    return self.go('/gateway/start')
                return self.reply(200, start_page(gw.people, user, csrf, f'I couldn\'t set up your job search this time '
                                                                         f'({reply.get("message") or "no answer"}).'))

            def read_resume(self, user, csrf):
                """The AI reads their resume and drafts answers for them to check. When it can't (no AI credit, an
                unreadable resume), they answer the questions themselves, and are told why."""
                people = gw.people
                reply = gw.ask_server('/onboarding/prefill', user)
                if reply.get('ok'):
                    people.skip_resume_reading(user['id'])  # read (the server records it too): never asked to again
                    if not (reply.get('answers') or reply.get('extra')):
                        return self.reply(200, start_page(people, user, csrf, 'Your resume didn\'t answer any of these questions, so please answer them here.'))
                    return self.go('/gateway/start')
                people.skip_resume_reading(user['id'])
                return self.reply(200, start_page(people, user, csrf, f'I couldn\'t read your resume this time ({reply.get("message") or "no answer"}). '
                                                                     'Please answer the questions here.'))

            def admin_extra(self, path, user, session, form, ip):
                people, csrf = gw.people, session['csrf']
                query = {k: v[0] for k, v in parse_qs(urlsplit(self.path).query).items()}
                if path == '/gateway/admin/messages' and not unsafe_method(self):
                    return self.reply(200, admin_messages_page(people, user, csrf, query.get('person'), query.get('type', ''), query.get('status', '')))
                if path == '/gateway/admin/questions' and not unsafe_method(self):
                    return self.reply(200, admin_questions_page(people, user, csrf))
                if not unsafe_method(self):
                    return self.reply(405, page('Not allowed', ''))
                target = form.get('id', '')
                try:
                    if path == '/gateway/admin/messages/reply':
                        people.send_message(target, user, 'other', form.get('body'), ip)
                        return self.reply(200, admin_messages_page(people, user, csrf, target, message='Reply sent.', ok=True))
                    if path == '/gateway/admin/messages/status':
                        people.set_conversation_status(target, form.get('status'), user['id'], ip)
                        return self.reply(200, admin_messages_page(people, user, csrf, target, message='Updated.', ok=True))
                except ValueError as e:
                    return self.reply(400, admin_messages_page(people, user, csrf, message=str(e)))
                try:
                    if path == '/gateway/admin/questions/build':
                        reply = gw.ask_server('/onboarding/build-questions', user)
                        if not reply.get('ok'):
                            raise ValueError(reply.get('message') or 'The questions could not be built.')
                        note = f'Built {reply.get("count")} questions as a draft. Check them, then publish.'
                    elif path == '/gateway/admin/questions/save':
                        people.edit_question(target, form, user['id'], ip)
                        note = 'Saved.'
                    elif path == '/gateway/admin/questions/move':
                        people.move_question(target, -1 if form.get('step') == '-1' else 1, user['id'], ip)
                        note = 'Moved.'
                    elif path == '/gateway/admin/questions/delete':
                        people.delete_question(target, user['id'], ip)
                        note = 'Deleted.'
                    elif path == '/gateway/admin/questions/publish':
                        note = f'Published {people.publish_questions(user["id"], ip)} questions.'
                    elif path == '/gateway/admin/questions/standard':
                        note = f'Published the standard {people.load_standard_questions(user["id"], ip)} questions, all required.'
                    else:
                        return self.reply(404, page('Not found', ''))
                except (ValueError, TypeError) as e:
                    return self.reply(400, admin_questions_page(people, user, csrf, str(e)))
                return self.reply(200, admin_questions_page(people, user, csrf, note, ok=True))

            def proxy(self, user, port=None, path=None, extra=None, as_json=False):
                """The request, for this person, to the dashboard (or another app part on 127.0.0.1), and its answer back.
                Who it is comes from the gateway's secret and header only. extra: more headers for that part."""
                data = self.body()
                port = port or gw.dashboard_port
                headers = {k: v for k in FORWARDED_REQUEST_HEADERS if (v := self.headers.get(k))}
                headers.update({**(extra or {}), 'Host': f'127.0.0.1:{port}', GATEWAY_HEADER: gw.secret, USER_HEADER: user['id']})
                if data:
                    headers['Content-Length'] = str(len(data))
                # The app's server can take minutes (tailoring, the AI); its own limit is in IIS (requestTimeout).
                conn = http.client.HTTPConnection(gw.backend_host, port, timeout=300 if as_json else 120)
                try:
                    conn.request(self.command, path or self.path, body=data or None, headers=headers)
                    res = conn.getresponse()
                except OSError:
                    conn.close()
                    if as_json:
                        return self.json_reply(502, {'ok': False, 'message': 'Job Apply is not running on the server right now. Try again in a few minutes.'})
                    return self.reply(502, page('Job Apply is not running', '<p>Job Apply is not running on the server right now. '
                                                                           'Try again in a few minutes.</p>'))
                try:
                    self.send_response(res.status)
                    for k, v in res.getheaders():
                        if k.lower() not in HOP_BY_HOP and k.lower() not in (h.lower() for h in SECURITY_HEADERS):
                            self.send_header(k, v)
                    for k, v in SECURITY_HEADERS.items():
                        self.send_header(k, v)
                    if as_json and gw.extension_version:
                        self.send_header('X-Smart-Filler-Latest', gw.extension_version)
                    self.send_header('Transfer-Encoding', 'chunked')
                    self.end_headers()
                    self.status_sent = res.status
                    while self.command != 'HEAD' and (chunk := res.read(64 * 1024)):
                        self.wfile.write(b'%x\r\n%s\r\n' % (len(chunk), chunk))
                    if self.command != 'HEAD':
                        self.wfile.write(b'0\r\n\r\n')
                finally:
                    conn.close()

        return Handler


def unsafe_method(handler):
    return handler.command not in ('GET', 'HEAD')


def multipart(content_type, body):
    """The text fields and the one file of an upload form: ({name: value}, (file name, bytes) or None)."""
    message = email.parser.BytesParser(policy=email.policy.HTTP).parsebytes(
        b'Content-Type: ' + content_type.encode('latin-1') + b'\r\n\r\n' + body)
    fields, upload, files = {}, None, {}
    if not message.is_multipart():
        raise ValueError('The upload could not be read.')
    for part in message.iter_parts():
        name = part.get_param('name', header='content-disposition')
        if not name:
            continue
        file_name = part.get_filename()
        data = part.get_payload(decode=True) or b''
        if file_name is not None:
            if file_name and data:
                files[name] = (os.path.basename(file_name.replace('\\', '/')), data)
            upload = upload or files.get(name) or (os.path.basename(file_name.replace('\\', '/')), data)
        else:
            fields[name] = data.decode('utf-8', 'replace')
    fields['_files'] = files
    return fields, upload


def gateway_path(path):
    """The gateway's own pages live under /gateway/. Other capitalizations (/Gateway/admin) and the old /_gw/ addresses
    lead there; everything else is the dashboard's and stays as it is."""
    lower = path.lower()
    if lower in ('/gateway', '/gateway/', '/_gw', '/_gw/'):
        return '/gateway/account'
    for prefix in ('/gateway/', '/_gw/'):
        if lower.startswith(prefix):
            return '/gateway/' + path[len(prefix):].lower()
    return path


def address_only(value):
    """The visitor's address without the port IIS adds to it: 203.0.113.5:51234 and [2001:db8::1]:51234 become
    203.0.113.5 and 2001:db8::1, so the sign-in limits count the address, not each connection."""
    value = value.strip()
    if value.startswith('['):
        return value[1:value.find(']')] if ']' in value else value
    if value.count(':') == 1:
        return value.split(':')[0]
    return value


def listen_address(listen, env=os.environ):
    """--listen, else the port IIS gives the gateway when it runs it (ASPNETCORE_PORT), else 127.0.0.1:8470."""
    if listen:
        return listen
    port = env.get('ASPNETCORE_PORT')
    return f'127.0.0.1:{int(port)}' if port else '127.0.0.1:8470'


def serve(gateway, listen):
    host, _, port = listen.rpartition(':')
    if host not in ('127.0.0.1', 'localhost', '[::1]'):
        raise SystemExit('The gateway only listens on this machine. Put HTTPS (IIS or Caddy) in front of it.')
    server = ThreadingHTTPServer((host.strip('[]'), int(port)), gateway.handler())
    server.daemon_threads = True
    print(f'Job Apply gateway on http://{listen}/ for {gateway.public_origin}', flush=True)
    server.serve_forever()


# ---------- the command line ----------

def ask_password():
    while True:
        first = getpass.getpass(f'New password ({PASSWORD_RULE}): ')
        problem = password_problem(first)
        if problem:
            print(problem)
        elif getpass.getpass('Again: ') != first:
            print("They don't match.")
        else:
            return first


def local_origin(origin):
    """True for exactly http://localhost or http://localhost:<port>: the one plain-http address allowed."""
    return re.fullmatch(r'http://localhost(:[0-9]{1,5})?', origin.rstrip('/')) is not None


def app_config():
    path = os.environ.get('JOB_APPLY_CONFIG') or os.path.join(ROOT, 'private', 'config.json')
    with open(path, encoding='utf-8') as f:
        config = json.load(f)
    db = config.get('db_path') or 'data/jobs.db'
    db = db if os.path.isabs(db) else os.path.join(ROOT, db)
    ports = config.get('ports') or {}
    return path, db, int(ports.get('dashboard') or 4173), int(ports.get('server') or 5070)


def main(argv=None):
    config_path, default_db, default_port, server_port = app_config()
    parser = argparse.ArgumentParser(description='The sign-in front door for Job Apply.')
    parser.add_argument('--db', default=default_db, help='the app database (default: %(default)s)')
    sub = parser.add_subparsers(dest='command', required=True)
    s = sub.add_parser('serve')
    s.add_argument('--listen', help='default: the port IIS gives (ASPNETCORE_PORT), else 127.0.0.1:8470')
    s.add_argument('--public-origin', required=True, help='the address people use, like https://jobs.example.com')
    s.add_argument('--redirect-host', action='append', default=[], metavar='HOST',
                   help='an old address (like the server IP) to send to --public-origin with a 301; can be given more than once')
    s.add_argument('--extension-id', help="Smart Filler's fixed Chrome id: its calls must come from it (default: any extension)")
    s.add_argument('--dashboard-port', type=int, default=default_port)
    for cmd in ('set-password', 'unlock'):
        sub.add_parser(cmd).add_argument('email')
    sub.add_parser('list')
    sub.add_parser('load-questions', help='publish the standard 50 Getting started questions (gateway/standard-questions.json), all required')
    args = parser.parse_args(argv)
    people = People(args.db)

    if args.command == 'load-questions':
        print(f'Published {people.load_standard_questions()} questions, all required. Everyone who is not an admin answers the '
              'ones they are missing before reaching the dashboard again.')
        return 0

    if args.command == 'serve':
        if not (urlsplit(args.public_origin).scheme == 'https' or local_origin(args.public_origin)):
            raise SystemExit('--public-origin must be an https:// address.')
        secret = load_gateway_secret(os.path.join(os.path.dirname(os.path.abspath(config_path)), 'gateway-secret'))
        made = people.ensure_keys(secret)
        if made:
            print(f'Smart Filler keys made or brought up to date: {made}', flush=True)
        return serve(Gateway(people, args.public_origin, secret, args.dashboard_port, server_port=server_port,
                             redirect_hosts=args.redirect_host, extension_id=args.extension_id), listen_address(args.listen))
    if args.command == 'list':
        for u in people.all('SELECT name, email, role, status, last_seen_at FROM users ORDER BY role, name'):
            print(f'{u["name"]} <{u["email"]}>: {u["role"]}, {u["status"]}, last seen {u["last_seen_at"] or "never"}')
        return 0
    user = people.by_email(args.email)
    if not user:
        raise SystemExit(f'No one with the email {args.email}.')
    if args.command == 'set-password':
        people.write('UPDATE users SET password_hash = ?, failed_sign_ins = 0, locked_until = NULL WHERE id = ?', (hash_password(ask_password()), user['id']))
        print('Done. Anyone signed in as them is signed out.')
    elif args.command == 'unlock':
        people.write('UPDATE users SET failed_sign_ins = 0, locked_until = NULL WHERE id = ?', (user['id'],))
        print('Done.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
