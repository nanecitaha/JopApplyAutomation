#!/usr/bin/env python3
"""The sign-in front door for Job Apply: several people on one app, each reaching only their own (docs/multi-user.md).

People ask for access on its Request access page; the admin approves them on its Admin page; then they sign in with
their email, password and a code from an authenticator app, and reach their own dashboard. Their Account page shows
their status, makes their key for the extension (shown once: only its fingerprint is kept), takes their uploads, and
shows their AI use. Everyone is in the one database's users table; every sign-in attempt is in user_sign_ins.

It passes a signed-in person's requests to the dashboard on 127.0.0.1, naming them with its own secret
(private/gateway-secret), never with a cookie or anything the browser sent. It listens on 127.0.0.1 only. HTTPS comes
from a reverse proxy in front of it (Caddy), the only thing open to the internet. Standard library only.

    python gateway/gateway.py set-password EMAIL           (the admin's first, after the migration)
    python gateway/gateway.py serve --public-origin https://jobs.example.com [--listen 127.0.0.1:8470]
    python gateway/gateway.py list | reset-2fa EMAIL | unlock EMAIL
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
import struct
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
SETUP_SECONDS = 10 * 60            # to finish setting up the code after the password was right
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
}
LOCKED_BANK = ('first_name', 'last_name', 'full_name', 'legal_name', 'preferred_name')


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


def new_totp_secret():
    return base64.b32encode(secrets.token_bytes(20)).decode().rstrip('=')


def totp(secret, step):
    key = base64.b32decode(secret + '=' * (-len(secret) % 8))
    mac = hmac.new(key, struct.pack('>Q', step), hashlib.sha1).digest()
    offset = mac[-1] & 0x0F
    return '%06d' % ((struct.unpack('>I', mac[offset:offset + 4])[0] & 0x7FFFFFFF) % 1_000_000)


def totp_step(secret, code, now, last_step):
    """The time step the code belongs to (30 seconds, one step either way for clock drift), or None. A code is used once."""
    code = re.sub(r'\s', '', code or '')
    if not re.fullmatch(r'\d{6}', code):
        return None
    current = int(now // 30)
    for step in (current - 1, current, current + 1):
        if step > (last_step or 0) and hmac.compare_digest(totp(secret, step), code):
            return step
    return None


def otpauth_uri(account, secret, issuer='Job Apply'):
    return f'otpauth://totp/{quote(issuer)}:{quote(account)}?secret={secret}&issuer={quote(issuer)}&period=30&digits=6'


def fingerprint(value):
    return hashlib.sha256(str(value).encode()).hexdigest()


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
        """Changes when the password, the code, the role or the status change: a session made before is ended. (A new
        key for the extension doesn't sign the web page out.)"""
        return fingerprint('|'.join(str(user[k] or '') for k in ('password_hash', 'totp_secret', 'status', 'role')))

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

    def decide(self, user_id, by, approve, note=None, ip=None):
        """Approves (folder made, name locked into their answer bank) or rejects a pending person."""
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
        else:
            self.write("UPDATE users SET status = 'rejected', decided_at = ?, decided_by = ?, decision_note = ? WHERE id = ?",
                       (stamp, by, note, user_id))
        self.activity(by, 'admin.approve' if approve else 'admin.reject', user_id, ip=ip)

    def remove(self, user_id, by, ip=None):
        """Their sign-in, sessions and key stop at once. Their rows stay (for records and billing)."""
        user = self.by_id(user_id)
        if not user or user['role'] == 'admin':
            raise ValueError('That person can not be removed here.')
        self.write("UPDATE users SET status = 'removed', key_hash = NULL, decided_at = ?, decided_by = ? WHERE id = ?",
                   (now_iso(self.clock()), by, user_id))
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

    def set_limits(self, user_id, token_limit, cost_limit, price, by, ip=None):
        number = lambda v, kind: None if str(v).strip() == '' else kind(v)
        token_limit, cost_limit, price = number(token_limit, int), number(cost_limit, float), number(price, float)
        if any(v is not None and v < 0 for v in (token_limit, cost_limit, price)):
            raise ValueError('Limits and the price are 0 or more.')
        self.write('UPDATE users SET ai_token_limit = ?, ai_cost_limit_usd = ?, price_per_usd = COALESCE(?, price_per_usd) WHERE id = ?',
                   (token_limit, cost_limit, price, user_id))
        self.activity(by, 'admin.limits', user_id, {'tokens': token_limit, 'usd': cost_limit, 'price': price}, ip=ip)

    def new_key(self, user_id, ip=None):
        """A new key for the extension. Returned once, to show; only its fingerprint is kept. The old one stops working."""
        key = secrets.token_urlsafe(32)
        self.write('UPDATE users SET key_hash = ?, key_created_at = ? WHERE id = ?', (fingerprint(key), now_iso(self.clock()), user_id))
        self.activity(user_id, 'key.new', ip=ip)
        return key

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

    def sign_in_row(self, user_id, name_tried, ip, agent, result, session=None):
        cur = self.write("""INSERT INTO user_sign_ins (user_id, name_tried, at, ip, user_agent, via, result, session_id, last_active_at)
                            VALUES (?, ?, ?, ?, ?, 'dashboard', ?, ?, ?)""",
                         (user_id, (name_tried or '')[:200], now_iso(self.clock()), ip, (agent or '')[:300], result,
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

    def create(self, user, row_id, setup=False):
        token = secrets.token_urlsafe(32)
        now = self.clock()
        with self.lock:
            self.by_token[token] = {'id': user['id'], 'stamp': People.stamp(user), 'created': now, 'seen': now, 'noted': now,
                                    'row': row_id, 'setup': setup, 'csrf': secrets.token_urlsafe(24)}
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
            limit = SETUP_SECONDS if s['setup'] else IDLE_SECONDS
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


def login_page(csrf, message=''):
    return page('Sign in to Job Apply', f'''{message_html(message)}<form class="narrow" method="post" action="/_gw/login">
<input type="hidden" name="csrf" value="{esc(csrf)}">
<label>Email<input name="email" type="email" autocomplete="username" autocapitalize="none" required></label>
<label>Password<input name="password" type="password" autocomplete="current-password" required></label>
<label>Code from your authenticator app (leave empty the first time)<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]*"></label>
<button>Sign in</button></form><p class="narrow">New here? <a href="/_gw/request">Ask for access</a>.</p>''')


def request_page(csrf, message='', done=False):
    if done:
        return page('Request sent', '<p class="narrow">Thanks. The admin will look at your request. Sign in any time to see whether it was '
                                    'approved.</p><p><a href="/_gw/login">Sign in</a></p>')
    return page('Ask for access to Job Apply', f'''{message_html(message)}
<p class="narrow note">Your request waits for the admin. Job Apply records your sign-ins (time, address, browser), what you do in
it, and its AI use for you, to run it and to bill AI use. It never records your password, keys or codes.</p>
<form class="narrow" method="post" action="/_gw/request"><input type="hidden" name="csrf" value="{esc(csrf)}">
<label>Full name (as on your resume; only the admin can change it later)<input name="name" autocomplete="name" required></label>
<label>Email<input name="email" type="email" autocomplete="email" autocapitalize="none" required></label>
<label>Password ({PASSWORD_RULE})<input name="password" type="password" autocomplete="new-password" minlength="{MIN_PASSWORD}" required></label>
<label>Password again<input name="again" type="password" autocomplete="new-password" required></label>
<button>Send request</button></form>''')


def setup_page(csrf, account, secret, message=''):
    return page('Set up your sign-in code', f'''{message_html(message)}<div class="narrow">
<p>Add this to an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, ...), then type the code it shows.
From now on you sign in with it.</p><p>Secret: <span class="key">{esc(secret)}</span></p>
<p class="note">Or as a link: <span class="key">{esc(otpauth_uri(account, secret))}</span></p></div>
<form class="narrow" method="post" action="/_gw/setup"><input type="hidden" name="csrf" value="{esc(csrf)}">
<label>Code from the app<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]*" required></label>
<button>Finish</button></form>''')


def nav_html(user, csrf):
    admin = '<a href="/_gw/admin">Admin</a>' if user['role'] == 'admin' else ''
    dashboard = '<a href="/">Dashboard</a>' if user['status'] == 'approved' else ''
    return (f'<nav>{dashboard}<a href="/_gw/account">Account</a>{admin}<form method="post" action="/_gw/logout" style="display:inline">'
            f'<input type="hidden" name="csrf" value="{esc(csrf)}"><button style="margin:0">Sign out</button></form></nav>')


def money(v):
    return f'${float(v or 0):,.4f}'


def account_page(people, user, csrf, message='', ok=False, new_key=None):
    status = {'pending': 'Waiting for the admin to approve your request.', 'approved': 'Approved.',
              'rejected': 'Your request was not approved.', 'removed': 'Your access was removed.'}[user['status']]
    parts = [message_html(message, ok), f'<p>{esc(user["name"])} &middot; {esc(user["email"])}</p><p><b>{esc(status)}</b></p>']
    if user['status'] == 'approved':
        if new_key:
            parts.append(f'<p class="ok">Your new key. Copy it now: it is shown only this once.</p><p class="key">{esc(new_key)}</p>'
                         '<p class="note">In the Job Apply extension: Settings, Access key. Any key made before stops working.</p>')
        made = f'Your key was made {esc((user["key_created_at"] or "")[:16].replace("T", " "))} UTC.' if user['key_hash'] else 'You have no key yet.'
        parts.append(f'''<h2>Key for the extension</h2><p>{made}</p><form method="post" action="/_gw/account/key">
<input type="hidden" name="csrf" value="{esc(csrf)}"><button>{"Make a new key" if user["key_hash"] else "Make my key"}</button></form>''')
        rows = ''.join(f'<option value="{k}">{esc(v[0])}</option>' for k, v in UPLOADS.items())
        files = people.all('SELECT kind, file_name, size, uploaded_at FROM user_files WHERE user_id = ? AND replaced_at IS NULL ORDER BY kind', (user['id'],))
        listed = ''.join(f'<tr><td>{esc(UPLOADS.get(f["kind"], (f["kind"],))[0])}</td><td>{esc(f["file_name"])}</td><td>{f["size"]:,} bytes</td>'
                         f'<td>{esc(f["uploaded_at"][:16].replace("T", " "))}</td></tr>' for f in files) or '<tr><td colspan="4">Nothing yet.</td></tr>'
        parts.append(f'''<h2>Your files</h2><table><tr><th>What</th><th>File</th><th>Size</th><th>Uploaded (UTC)</th></tr>{listed}</table>
<form method="post" action="/_gw/account/upload" enctype="multipart/form-data"><input type="hidden" name="csrf" value="{esc(csrf)}">
<label>What it is<select name="kind">{rows}</select></label><label>File<input name="file" type="file" required></label><button>Upload</button></form>''')
        month = now_iso()[:7]
        bill = people.one('SELECT ai_calls, input_tokens, output_tokens, cost_usd, charge_usd FROM billing WHERE user_id = ? AND month = ?', (user['id'], month))
        limits = [f'{user["ai_token_limit"]:,} tokens' if user['ai_token_limit'] is not None else '',
                  f'${user["ai_cost_limit_usd"]:g}' if user['ai_cost_limit_usd'] is not None else '']
        parts.append(f'''<h2>AI use</h2><p>This month: {(bill["ai_calls"] if bill else 0):,} calls, {((bill["input_tokens"] + bill["output_tokens"]) if bill else 0):,} tokens,
{money(bill["charge_usd"] if bill else 0)} to pay. All time: {user["ai_tokens_used"]:,} tokens.</p>
<p>Your limit: {esc(" and ".join(x for x in limits if x) or "none set")}.</p>''')
    return page('Your account', ''.join(parts), nav_html(user, csrf))


def admin_page(people, me, csrf, message='', ok=False):
    hidden = f'<input type="hidden" name="csrf" value="{esc(csrf)}">'
    pending = people.all("SELECT id, name, email, created_at FROM users WHERE status = 'pending' ORDER BY created_at")
    rows = ''.join(f'''<tr><td>{esc(p["name"])}</td><td>{esc(p["email"])}</td><td>{esc(p["created_at"][:16].replace("T", " "))}</td><td>
<form method="post" action="/_gw/admin/decide">{hidden}<input type="hidden" name="id" value="{esc(p["id"])}"><button name="decision" value="approve">Approve</button>
<button name="decision" value="reject">Reject</button></form></td></tr>''' for p in pending) or '<tr><td colspan="4">No requests waiting.</td></tr>'
    people_rows = []
    for p in people.all("SELECT * FROM users WHERE status IN ('approved', 'removed', 'rejected') ORDER BY role, name"):
        signins = people.one("SELECT COUNT(*) AS n FROM user_sign_ins WHERE user_id = ? AND result = 'ok'", (p['id'],))['n']
        limits = f'''<form method="post" action="/_gw/admin/limits">{hidden}<input type="hidden" name="id" value="{esc(p["id"])}">
<input name="tokens" value="{esc(p["ai_token_limit"] if p["ai_token_limit"] is not None else "")}" placeholder="tokens" aria-label="Token limit">
<input name="usd" value="{esc(p["ai_cost_limit_usd"] if p["ai_cost_limit_usd"] is not None else "")}" placeholder="$" aria-label="Dollar limit">
<input name="price" value="{esc(p["price_per_usd"])}" aria-label="Price per dollar of AI cost"><button>Save</button></form>'''
        remove = (f'<form method="post" action="/_gw/admin/remove">{hidden}<input type="hidden" name="id" value="{esc(p["id"])}"><button>Remove</button></form>'
                  if p['role'] != 'admin' and p['status'] == 'approved' else '')
        rename = f'''<form method="post" action="/_gw/admin/rename">{hidden}<input type="hidden" name="id" value="{esc(p["id"])}">
<input name="name" value="{esc(p["name"])}" aria-label="Name" style="width:10em"><button>Rename</button></form>'''
        people_rows.append(f'''<tr><td>{rename}<br>{esc(p["email"])}<br><span class="note">{esc(p["role"])}, {esc(p["status"])}</span></td>
<td>{esc((p["last_seen_at"] or "never")[:16].replace("T", " "))}<br><span class="note">{esc(p["last_seen_ip"] or "")}</span><br>{signins} sign-ins</td>
<td>{p["ai_tokens_used"]:,} tokens<br>{money(p["ai_cost_usd"])} cost</td><td>{limits}</td><td>{remove}</td></tr>''')
    bills = people.all('SELECT b.*, u.name FROM billing b JOIN users u ON u.id = b.user_id ORDER BY b.month DESC, u.name LIMIT 60')
    bill_rows = ''.join(f'''<tr><td>{esc(b["month"])}</td><td>{esc(b["name"])}</td><td>{b["ai_calls"]:,}</td><td>{b["input_tokens"] + b["output_tokens"]:,}</td>
<td>{money(b["cost_usd"])}</td><td>{money(b["charge_usd"])}</td><td><form method="post" action="/_gw/admin/paid">{hidden}
<input type="hidden" name="id" value="{esc(b["user_id"])}"><input type="hidden" name="month" value="{esc(b["month"])}">
<button name="paid" value="{0 if b["paid"] else 1}">{"Paid" if b["paid"] else "Mark paid"}</button></form></td></tr>''' for b in bills) or '<tr><td colspan="7">No AI use yet.</td></tr>'
    signins = people.all('SELECT s.at, s.ip, s.result, s.name_tried, u.name FROM user_sign_ins s LEFT JOIN users u ON u.id = s.user_id ORDER BY s.id DESC LIMIT 30')
    signin_rows = ''.join(f'<tr><td>{esc(s["at"][:19].replace("T", " "))}</td><td>{esc(s["name"] or s["name_tried"])}</td><td>{esc(s["ip"])}</td><td>{esc(s["result"])}</td></tr>'
                          for s in signins) or '<tr><td colspan="4">None yet.</td></tr>'
    body = f'''{message_html(message, ok)}<h2>Requests</h2><table><tr><th>Name</th><th>Email</th><th>Asked (UTC)</th><th></th></tr>{rows}</table>
<h2>People</h2><p class="note">Limits: tokens and dollars of AI cost (empty: none). Price: what you charge per dollar of AI cost.</p>
<table><tr><th>Person</th><th>Last seen (UTC)</th><th>AI use</th><th>Limits and price</th><th></th></tr>{"".join(people_rows)}</table>
<h2>Billing</h2><table><tr><th>Month</th><th>Person</th><th>Calls</th><th>Tokens</th><th>Cost</th><th>To charge</th><th></th></tr>{bill_rows}</table>
<h2>Recent sign-ins</h2><table><tr><th>When (UTC)</th><th>Who</th><th>Address</th><th>Result</th></tr>{signin_rows}</table>'''
    return page('Admin', body, nav_html(me, csrf))


def cookie_of(header, name):
    for part in (header or '').split(';'):
        k, _, v = part.strip().partition('=')
        if k == name:
            return v
    return None


def load_gateway_secret(path):
    """The secret the dashboard checks to know a request comes from here. Made once, readable by this account only."""
    try:
        with open(path, encoding='utf-8') as f:
            secret = f.read().strip()
        if secret:
            return secret
    except FileNotFoundError:
        pass
    secret = secrets.token_urlsafe(32)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        return load_gateway_secret(path)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        f.write(secret + '\n')
    return secret


# ---------- the gateway ----------

class Gateway:
    def __init__(self, people, public_origin, secret, dashboard_port=4173, clock=time.time, backend_host='127.0.0.1', log=None):
        self.people = people
        self.public_origin = public_origin.rstrip('/')
        self.secret = secret
        self.dashboard_port = dashboard_port
        self.clock = clock
        self.sessions = Sessions(clock)
        self.backend_host = backend_host
        self.log = log or (lambda line: print(line, flush=True))  # flushed: IIS writes it to a file as it comes
        self.ip_fails = {}
        self.ip_lock = threading.Lock()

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

    def sign_in(self, address, password, code, ip, agent=''):
        """(token, None) signed in; (token, 'setup') the password was right and the code still has to be set up; or
        (None, message). The message never says which part was wrong."""
        wrong = 'That email, password or code is not right.'
        p = self.people
        if self.ip_blocked(ip):
            p.sign_in_row(None, address, ip, agent, 'blocked_ip')
            return None, 'Too many tries from this address. Wait 15 minutes.'
        user = p.by_email(address) if EMAIL.fullmatch((address or '').strip()) else None
        now = self.clock()
        if user and user['locked_until'] and user['locked_until'] > now_iso(now):
            check_password(password or '', DUMMY_HASH)
            self.ip_failed(ip)
            p.sign_in_row(user['id'], address, ip, agent, 'locked')
            return None, 'This account is locked for 15 minutes after too many wrong tries.'
        ok_password = check_password(password or '', user['password_hash'] if user else DUMMY_HASH)
        if not user or not ok_password:
            self.ip_failed(ip)
            if user:
                fails = user['failed_sign_ins'] + 1
                lock = now_iso(now + LOCK_SECONDS) if fails >= MAX_FAILS else None
                p.write('UPDATE users SET failed_sign_ins = ?, locked_until = ? WHERE id = ?', (0 if lock else fails, lock, user['id']))
            p.sign_in_row(user['id'] if user else None, address, ip, agent, 'wrong_password')
            return None, wrong
        if user['status'] in ('rejected', 'removed'):
            p.sign_in_row(user['id'], address, ip, agent, 'not_approved')
            return None, 'Your request was not approved.' if user['status'] == 'rejected' else 'Your access was removed.'
        if not user['totp_secret']:
            # First sign-in: the password was right; the code is set up next, in a short session that can do nothing else.
            row = p.sign_in_row(user['id'], address, ip, agent, 'ok')
            return self.sessions.create(user, row, setup=True), 'setup'
        step = totp_step(user['totp_secret'], code, now, user['totp_last_step'])
        if step is None:
            self.ip_failed(ip)
            fails = user['failed_sign_ins'] + 1
            lock = now_iso(now + LOCK_SECONDS) if fails >= MAX_FAILS else None
            p.write('UPDATE users SET failed_sign_ins = ?, locked_until = ? WHERE id = ?', (0 if lock else fails, lock, user['id']))
            p.sign_in_row(user['id'], address, ip, agent, 'wrong_code')
            return None, wrong
        p.write('UPDATE users SET failed_sign_ins = 0, locked_until = NULL, totp_last_step = ? WHERE id = ?', (step, user['id']))
        user = p.by_id(user['id'])
        row = p.sign_in_row(user['id'], address, ip, agent, 'ok')
        token = self.sessions.create(user, row)
        p.session_row(user['id'], row, token)
        self.log(f'signed in: {user["email"]} from {ip}')
        return token, None

    def finish_setup(self, token, code):
        s, _ = self.sessions.find(token)
        if not s or not s['setup']:
            return None, 'Sign in again.'
        user = self.people.by_id(s['id'])
        secret = s.get('secret')
        step = totp_step(secret, code, self.clock(), 0) if secret else None
        if not step:
            return None, "That code didn't match. Check the phone's clock and try again."
        self.people.write('UPDATE users SET totp_secret = ?, totp_last_step = ? WHERE id = ?', (secret, step, user['id']))
        self.sessions.end(token)
        user = self.people.by_id(user['id'])
        new = self.sessions.create(user, s['row'])
        self.people.session_row(user['id'], s['row'], new)
        return new, None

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
                self.send_response(status)
                for k, v in {**SECURITY_HEADERS, 'Content-Type': content_type, 'Cache-Control': 'no-store',
                             'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
                             'Content-Length': str(len(data)), **(headers or {})}.items():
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
                return self.rfile.read(length) if length else b''

            def form(self):
                return {k: v[0] for k, v in parse_qs(self.body().decode('utf-8', 'replace')).items()}

            def handle_one_request(self):
                self.status_sent = None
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
                path = urlsplit(self.path).path
                cookies = self.headers.get('Cookie')
                unsafe = self.command not in ('GET', 'HEAD')
                if unsafe and not gw.same_origin(self.headers):
                    return self.reply(403, page('Not allowed', '<p>This request did not come from the Job Apply page.</p>'))
                try:
                    if path in ('/_gw/login', '/_gw/request', '/_gw/setup'):
                        return self.anonymous(path, cookies)
                    token = cookie_of(cookies, SESSION_COOKIE)
                    user, session = gw.user_for(token, self.client_ip())
                    if not user or session['setup']:
                        if self.command == 'GET' and 'text/html' in (self.headers.get('Accept') or ''):
                            return self.go('/_gw/login')
                        return self.reply(401, json.dumps({'error': 'Signed out. Reload the page to sign in.'}), 'application/json')
                    self.who = user['email']
                    if path.startswith('/_gw/'):
                        return self.signed_in(path, user, session, token)
                    if path == '/open':
                        return self.reply(404, page('Not found', ''))
                    if user['status'] != 'approved':
                        return self.go('/_gw/account') if self.command == 'GET' else self.reply(403, page('Not approved yet', ''))
                    return self.proxy(user)
                except ValueError as e:
                    return self.reply(413 if str(e) == 'too large' else 400, page('Not accepted', f'<p class="err">{esc(e)}</p>'))

            def anonymous(self, path, cookies):
                ip = self.client_ip()
                if path == '/_gw/login':
                    if not unsafe_method(self):
                        return self.anonymous_form(login_page)
                    form = self.form()
                    if not self.anonymous_csrf_ok(form):
                        return self.anonymous_form(lambda c: login_page(c, 'The sign-in page expired. Try again.'), 403)
                    token, outcome = gw.sign_in(form.get('email'), form.get('password'), form.get('code'), ip, self.headers.get('User-Agent'))
                    if not token:
                        return self.anonymous_form(lambda c: login_page(c, outcome), 401)
                    self.who = (form.get('email') or '').strip()
                    return self.go('/_gw/setup' if outcome == 'setup' else '/', self.session_cookie(token))
                if path == '/_gw/setup':
                    token = cookie_of(cookies, SESSION_COOKIE)
                    s, _ = gw.sessions.find(token)
                    if not s or not s['setup']:
                        return self.go('/_gw/login')
                    user = gw.people.by_id(s['id'])
                    s.setdefault('secret', new_totp_secret())
                    if not unsafe_method(self):
                        return self.reply(200, setup_page(s['csrf'], user['email'], s['secret']))
                    form = self.form()
                    if not hmac.compare_digest(s['csrf'], form.get('csrf', '')):
                        return self.reply(403, setup_page(s['csrf'], user['email'], s['secret'], 'The page expired. Try again.'))
                    new, message = gw.finish_setup(token, form.get('code'))
                    if not new:
                        return self.reply(401, setup_page(s['csrf'], user['email'], s['secret'], message))
                    return self.go('/', self.session_cookie(new))
                # /_gw/request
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
                        return self.reply(403, page('The page expired', '<p><a href="/_gw/account">Go back</a> and try again.</p>'))
                else:
                    form, upload = {}, None
                if path == '/_gw/logout' and unsafe_method(self):
                    s = gw.sessions.end(token)
                    if s:
                        people.session_ended(s['id'], s['row'], 'signed_out')
                    return self.go('/_gw/login', [f'{SESSION_COOKIE}=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'])
                if path == '/_gw/account':
                    return self.reply(200, account_page(people, user, session['csrf']))
                if path == '/_gw/account/key' and unsafe_method(self) and user['status'] == 'approved':
                    key = people.new_key(user['id'], ip)
                    return self.reply(200, account_page(people, people.by_id(user['id']), session['csrf'], new_key=key))
                if path == '/_gw/account/upload' and unsafe_method(self) and user['status'] == 'approved':
                    try:
                        note = people.save_upload(user, form.get('kind'), *(upload or ('', b'')), ip=ip)
                    except ValueError as e:
                        return self.reply(400, account_page(people, user, session['csrf'], str(e)))
                    return self.reply(200, account_page(people, user, session['csrf'], note, ok=True))
                if path.startswith('/_gw/admin'):
                    if user['role'] != 'admin' or user['status'] != 'approved':
                        return self.reply(404, page('Not found', ''))
                    if path == '/_gw/admin':
                        return self.reply(200, admin_page(people, user, session['csrf']))
                    if not unsafe_method(self):
                        return self.reply(405, page('Not allowed', ''))
                    try:
                        target = form.get('id', '')
                        if path == '/_gw/admin/decide':
                            people.decide(target, user['id'], form.get('decision') == 'approve', ip=ip)
                            note = 'Approved: they can sign in, set up their code and make their key.' if form.get('decision') == 'approve' else 'Rejected.'
                        elif path == '/_gw/admin/limits':
                            people.set_limits(target, form.get('tokens', ''), form.get('usd', ''), form.get('price', ''), user['id'], ip)
                            note = 'Limits saved.'
                        elif path == '/_gw/admin/remove':
                            people.remove(target, user['id'], ip)
                            note = 'Removed: their sign-in and key stopped working.'
                        elif path == '/_gw/admin/rename':
                            people.rename(target, form.get('name'), user['id'], ip)
                            note = 'Name changed.'
                        elif path == '/_gw/admin/paid':
                            people.write('UPDATE billing SET paid = ?, paid_at = ? WHERE user_id = ? AND month = ?',
                                         (int(form.get('paid') == '1'), now_iso() if form.get('paid') == '1' else None, target, form.get('month')))
                            note = 'Billing updated.'
                        else:
                            return self.reply(404, page('Not found', ''))
                    except (ValueError, TypeError) as e:
                        return self.reply(400, admin_page(people, user, session['csrf'], str(e)))
                    return self.reply(200, admin_page(people, user, session['csrf'], note, ok=True))
                return self.reply(404, page('Not found', ''))

            def proxy(self, user):
                data = self.body()
                port = gw.dashboard_port
                headers = {k: v for k in FORWARDED_REQUEST_HEADERS if (v := self.headers.get(k))}
                headers.update({'Host': f'127.0.0.1:{port}', GATEWAY_HEADER: gw.secret, USER_HEADER: user['id']})
                if data:
                    headers['Content-Length'] = str(len(data))
                conn = http.client.HTTPConnection(gw.backend_host, port, timeout=120)
                try:
                    conn.request(self.command, self.path, body=data or None, headers=headers)
                    res = conn.getresponse()
                except OSError:
                    conn.close()
                    return self.reply(502, page('Job Apply is not running', '<p>Job Apply is not running on the server right now. '
                                                                           'Try again in a few minutes.</p>'))
                try:
                    self.send_response(res.status)
                    for k, v in res.getheaders():
                        if k.lower() not in HOP_BY_HOP and k.lower() not in (h.lower() for h in SECURITY_HEADERS):
                            self.send_header(k, v)
                    for k, v in SECURITY_HEADERS.items():
                        self.send_header(k, v)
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
    fields, upload = {}, None
    if not message.is_multipart():
        raise ValueError('The upload could not be read.')
    for part in message.iter_parts():
        name = part.get_param('name', header='content-disposition')
        if not name:
            continue
        file_name = part.get_filename()
        data = part.get_payload(decode=True) or b''
        if file_name is not None:
            upload = (os.path.basename(file_name.replace('\\', '/')), data)
        else:
            fields[name] = data.decode('utf-8', 'replace')
    return fields, upload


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


def app_config():
    path = os.environ.get('JOB_APPLY_CONFIG') or os.path.join(ROOT, 'private', 'config.json')
    with open(path, encoding='utf-8') as f:
        config = json.load(f)
    db = config.get('db_path') or 'data/jobs.db'
    db = db if os.path.isabs(db) else os.path.join(ROOT, db)
    return path, db, int((config.get('ports') or {}).get('dashboard') or 4173)


def main(argv=None):
    config_path, default_db, default_port = app_config()
    parser = argparse.ArgumentParser(description='The sign-in front door for Job Apply.')
    parser.add_argument('--db', default=default_db, help='the app database (default: %(default)s)')
    sub = parser.add_subparsers(dest='command', required=True)
    s = sub.add_parser('serve')
    s.add_argument('--listen', help='default: the port IIS gives (ASPNETCORE_PORT), else 127.0.0.1:8470')
    s.add_argument('--public-origin', required=True, help='the address people use, like https://jobs.example.com')
    s.add_argument('--dashboard-port', type=int, default=default_port)
    for cmd in ('set-password', 'reset-2fa', 'unlock'):
        sub.add_parser(cmd).add_argument('email')
    sub.add_parser('list')
    args = parser.parse_args(argv)
    people = People(args.db)

    if args.command == 'serve':
        if not urlsplit(args.public_origin).scheme == 'https':
            raise SystemExit('--public-origin must be an https:// address.')
        secret = load_gateway_secret(os.path.join(os.path.dirname(os.path.abspath(config_path)), 'gateway-secret'))
        return serve(Gateway(people, args.public_origin, secret, args.dashboard_port), listen_address(args.listen))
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
    elif args.command == 'reset-2fa':
        people.write('UPDATE users SET totp_secret = NULL, totp_last_step = NULL WHERE id = ?', (user['id'],))
        print('Done. They set up a new code at their next sign-in (after their password).')
    elif args.command == 'unlock':
        people.write('UPDATE users SET failed_sign_ins = 0, locked_until = NULL WHERE id = ?', (user['id'],))
        print('Done.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
