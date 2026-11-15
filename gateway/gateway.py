#!/usr/bin/env python3
"""The sign-in front door for Job Apply, for reaching each person's dashboard from any browser.

Everyone keeps their own copy of the app (own account on this machine, own files, own ports). This one service sits in
front of all of them: it asks for a name, password and authenticator code, then passes that person's requests to their
own dashboard on 127.0.0.1, adding their copy's access key. It never reaches the server (5070): the extension and the
Workday filler use that on the machine itself.

It listens on 127.0.0.1 only. HTTPS comes from a reverse proxy in front of it (Caddy), the only thing open to the internet.
Standard library only.

    python gateway/gateway.py add-user NAME --dashboard-port 4173 --key-file PATH\\private\\access-key
    python gateway/gateway.py serve --public-origin https://jobs.example.com [--listen 127.0.0.1:8470]
    python gateway/gateway.py list | set-password NAME | reset-2fa NAME | unlock NAME | remove-user NAME
"""
import argparse
import base64
import contextlib
import getpass
import hashlib
import hmac
import html
import http.client
import json
import os
import re
import secrets
import struct
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlsplit

KEY_HEADER = 'X-Job-Apply-Key'
SESSION_COOKIE = '__Host-ja_gw'
LOGIN_COOKIE = '__Host-ja_gw_login'
IDLE_SECONDS = 8 * 3600            # signed out after this long without a request
SESSION_SECONDS = 7 * 24 * 3600    # and after this long in any case
MAX_FAILS = 5                      # wrong sign-ins in a row before a name is locked
LOCK_SECONDS = 15 * 60
IP_FAILS = 20                      # wrong sign-ins from one address in IP_WINDOW before it's refused
IP_WINDOW = 15 * 60
MIN_PASSWORD = 12
MAX_BODY = 10_000_000
SCRYPT = {'n': 2 ** 15, 'r': 8, 'p': 1}
NAME = re.compile(r'^[a-z][a-z0-9_.-]{1,31}$')
HOP_BY_HOP = {'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer',
              'transfer-encoding', 'upgrade', 'content-length', 'set-cookie'}
FORWARDED_REQUEST_HEADERS = ('content-type', 'accept', 'accept-language', 'user-agent', 'range', 'if-none-match',
                             'if-modified-since')
SECURITY_HEADERS = {
    'Strict-Transport-Security': 'max-age=31536000',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    # Not no-referrer: with it, browsers send "Origin: null" on form posts, and the sign-in form's Origin check fails.
    'Referrer-Policy': 'same-origin',
}


def default_users_file():
    if sys.platform == 'win32':
        base = os.path.join(os.environ.get('PROGRAMDATA', r'C:\ProgramData'), 'JobApplyGateway')
    elif sys.platform == 'darwin':
        base = '/Library/Application Support/JobApplyGateway'
    else:
        base = '/var/lib/job-apply-gateway'
    return os.path.join(base, 'users.json')


def lock_folder(folder):
    """Makes the user list's folder belong to administrators only (Windows) or this account only (macOS, Linux).

    It holds every copy's access key and code secret. On Windows any account may create folders and files in
    ProgramData and keeps owning what it made, and an owner can always change permissions, so the folder and
    everything in it are given to Administrators, not just restricted.
    """
    os.makedirs(folder, mode=0o700, exist_ok=True)
    if sys.platform == 'win32':
        for args in (['/setowner', '*S-1-5-32-544', '/T', '/C'],
                     ['/inheritance:r', '/grant:r', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-18:(OI)(CI)F', '/T', '/C']):
            done = subprocess.run(['icacls', folder, *args, '/Q'], capture_output=True, text=True, check=False)
            if done.returncode:
                raise SystemExit(f"Could not lock {folder} to administrators ({done.stdout.strip() or done.stderr.strip()}). "
                                 'Run the gateway as an administrator.')
    else:
        if os.stat(folder).st_uid != os.geteuid():
            raise SystemExit(f'{folder} belongs to another account. Remove it, then run this again.')
        os.chmod(folder, 0o700)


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


DUMMY_HASH = hash_password(secrets.token_urlsafe(16))  # checked for unknown names, so they take as long as known ones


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


def otpauth_uri(name, secret, issuer='Job Apply'):
    return f'otpauth://totp/{quote(issuer)}:{quote(name)}?secret={secret}&issuer={quote(issuer)}&period=30&digits=6'


# ---------- the user list ----------

class Users:
    """The people who may sign in, each with their dashboard's port and access key. Saved as JSON, written atomically."""

    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()
        lock_folder(os.path.dirname(os.path.abspath(path)))

    def _read(self):
        try:
            with open(self.path, encoding='utf-8') as f:
                return json.load(f)
        except FileNotFoundError:
            return {'users': {}}

    def _write(self, data):
        # A new file with a random name in the locked folder, so nobody can plant one for it to reuse.
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(os.path.abspath(self.path)), prefix='.users-', suffix='.tmp')
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                json.dump(data, f, indent=2)
            os.replace(tmp, self.path)
        except BaseException:
            with contextlib.suppress(OSError):
                os.remove(tmp)
            raise

    def get(self, name):
        with self.lock:
            return self._read()['users'].get(name)

    def all(self):
        with self.lock:
            return self._read()['users']

    def change(self, name, fn):
        """Applies fn to the user's record (None if there is none) and saves what it returns (None removes them)."""
        with self.lock:
            data = self._read()
            result = fn(data['users'].get(name))
            if result is None:
                data['users'].pop(name, None)
            else:
                data['users'][name] = result
            self._write(data)
            return result

    def add(self, name, password, dashboard_port, access_key):
        if not NAME.fullmatch(name):
            raise ValueError('Use 2-32 lower-case letters, digits, dots, dashes or underscores, starting with a letter.')
        if len(password) < MIN_PASSWORD:
            raise ValueError(f'The password needs at least {MIN_PASSWORD} characters.')
        if not (1024 <= int(dashboard_port) <= 65535):
            raise ValueError('The dashboard port must be from 1024 to 65535.')
        if not access_key:
            raise ValueError("That copy has no access key yet. Start its Job Apply once, then try again.")
        for other, u in self.all().items():
            if other != name and u['dashboard_port'] == int(dashboard_port):
                raise ValueError(f'Port {dashboard_port} already belongs to {other}.')
        secret = new_totp_secret()
        self.change(name, lambda old: {'password': hash_password(password), 'totp_secret': secret, 'totp_last_step': 0,
                                       'dashboard_port': int(dashboard_port), 'access_key': access_key,
                                       'failed': 0, 'locked_until': 0, 'version': (old or {}).get('version', 0) + 1})
        return secret


# ---------- sessions ----------

class Sessions:
    def __init__(self, clock=time.time):
        self.clock = clock
        self.lock = threading.Lock()
        self.by_token = {}

    def create(self, name, version):
        token = secrets.token_urlsafe(32)
        now = self.clock()
        with self.lock:
            self.by_token[token] = {'name': name, 'version': version, 'created': now, 'seen': now}
        return token

    def find(self, token):
        if not token:
            return None
        now = self.clock()
        with self.lock:
            s = self.by_token.get(token)
            if s and (now - s['seen'] > IDLE_SECONDS or now - s['created'] > SESSION_SECONDS):
                del self.by_token[token]
                s = None
            if s:
                s['seen'] = now
            return s

    def end(self, token):
        with self.lock:
            self.by_token.pop(token, None)


# ---------- the web side ----------

def page(title, body):
    return f'''<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{html.escape(title)}</title>
<style>body{{font:16px system-ui,sans-serif;max-width:22em;margin:3em auto;padding:0 16px;color:#222;background:#fff}}
label{{display:block;margin:.8em 0}}input{{display:block;width:100%;box-sizing:border-box;font-size:16px;padding:.5em;margin-top:.25em}}
button{{font-size:16px;padding:.6em 1.2em;margin-top:.8em}}.err{{color:#b00020}}
@media (prefers-color-scheme:dark){{body{{color:#eee;background:#161616}}input{{background:#222;color:#eee;border:1px solid #555}}.err{{color:#ff8a80}}}}</style>
<body><h1>{html.escape(title)}</h1>{body}</body></html>'''


def login_page(csrf, message=''):
    err = f'<p class="err">{html.escape(message)}</p>' if message else ''
    return page('Sign in to Job Apply', f'''{err}<form method="post" action="/_gw/login">
<input type="hidden" name="csrf" value="{html.escape(csrf)}">
<label>Name<input name="name" autocomplete="username" autocapitalize="none" required></label>
<label>Password<input name="password" type="password" autocomplete="current-password" required></label>
<label>Code from your authenticator app<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]*" required></label>
<button>Sign in</button></form>''')


def cookie_of(header, name):
    for part in (header or '').split(';'):
        k, _, v = part.strip().partition('=')
        if k == name:
            return v
    return None


class Gateway:
    def __init__(self, users, public_origin, clock=time.time, backend_host='127.0.0.1', log=print):
        self.users = users
        self.public_origin = public_origin.rstrip('/')
        self.clock = clock
        self.sessions = Sessions(clock)
        self.backend_host = backend_host
        self.log = log
        self.ip_fails = {}
        self.ip_lock = threading.Lock()

    # Failed sign-ins per address, so one address can't try many names.
    def ip_blocked(self, ip):
        now = self.clock()
        with self.ip_lock:
            recent = [t for t in self.ip_fails.get(ip, []) if now - t < IP_WINDOW]
            self.ip_fails[ip] = recent
            return len(recent) >= IP_FAILS

    def ip_failed(self, ip):
        with self.ip_lock:
            self.ip_fails.setdefault(ip, []).append(self.clock())

    def sign_in(self, name, password, code, ip):
        """The new session token, or (None, message). The message never says which part was wrong."""
        wrong = 'That name, password or code is not right.'
        if self.ip_blocked(ip):
            return None, 'Too many tries from this address. Wait 15 minutes.'
        name = (name or '').strip().lower()
        user = self.users.get(name) if NAME.fullmatch(name) else None
        now = self.clock()
        if user and user.get('locked_until', 0) > now:
            check_password(password or '', DUMMY_HASH)
            self.ip_failed(ip)
            return None, 'This name is locked for 15 minutes after too many wrong tries.'
        ok_password = check_password(password or '', user['password'] if user else DUMMY_HASH)
        step = totp_step(user['totp_secret'], code, now, user.get('totp_last_step')) if user and ok_password else None
        if not user:
            self.ip_failed(ip)
            self.log(f'sign-in refused: unknown name from {ip}')
            return None, wrong
        if step is None:
            self.ip_failed(ip)

            def failed(u):
                if u is None:
                    return None
                u = {**u, 'failed': u.get('failed', 0) + 1}
                if u['failed'] >= MAX_FAILS:
                    u.update(failed=0, locked_until=now + LOCK_SECONDS)
                return u
            after = self.users.change(name, failed)
            self.log(f'sign-in refused for {name} from {ip}' + (' (now locked)' if after and after['locked_until'] > now else ''))
            return None, wrong
        self.users.change(name, lambda u: u and {**u, 'failed': 0, 'locked_until': 0, 'totp_last_step': step})
        self.log(f'signed in: {name} from {ip}')
        return self.sessions.create(name, user.get('version', 0)), None

    def user_for(self, token):
        s = self.sessions.find(token)
        if not s:
            return None, None
        user = self.users.get(s['name'])
        if not user or user.get('version', 0) != s['version']:  # removed, or password or code reset since
            self.sessions.end(token)
            return None, None
        return s['name'], user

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
                pass  # one line per request is written in finish_request instead, without query strings

            def client_ip(self):
                # Behind the reverse proxy (the gateway only listens on 127.0.0.1): it appends the real address last.
                forwarded = self.headers.get('X-Forwarded-For')
                return forwarded.split(',')[-1].strip() if forwarded else self.client_address[0]

            def reply(self, status, body, content_type='text/html; charset=utf-8', headers=None):
                data = body.encode() if isinstance(body, str) else body
                self.send_response(status)
                for k, v in {**SECURITY_HEADERS, 'Content-Type': content_type, 'Cache-Control': 'no-store',
                             'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
                             'Content-Length': str(len(data)), **(headers or {})}.items():
                    if isinstance(v, list):
                        for item in v:
                            self.send_header(k, item)
                    else:
                        self.send_header(k, v)
                self.end_headers()
                if self.command != 'HEAD':
                    self.wfile.write(data)
                self.status_sent = status

            def body(self):
                length = int(self.headers.get('Content-Length') or 0)
                if length > MAX_BODY:
                    raise ValueError('too large')
                return self.rfile.read(length) if length else b''

            def handle_one_request(self):
                self.status_sent = None
                self.user_name = '-'
                super().handle_one_request()
                if getattr(self, 'command', None) and self.status_sent:
                    gw.log(f'{time.strftime("%Y-%m-%d %H:%M:%S")} {self.client_ip()} {self.user_name} {self.command} '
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

            def login_form(self, message='', status=200):
                csrf = secrets.token_urlsafe(24)
                self.reply(status, login_page(csrf, message),
                           headers={'Set-Cookie': f'{LOGIN_COOKIE}={csrf}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=900'})

            def route(self):
                if not self.path.startswith('/') or self.path.startswith('//'):
                    return self.reply(400, page('Bad request', ''))
                path = urlsplit(self.path).path
                cookies = self.headers.get('Cookie')
                unsafe = self.command not in ('GET', 'HEAD')
                if unsafe and not gw.same_origin(self.headers):
                    return self.reply(403, page('Not allowed', '<p>This request did not come from the Job Apply page.</p>'))
                if path == '/_gw/login':
                    if self.command in ('GET', 'HEAD'):
                        return self.login_form()
                    if self.command != 'POST':
                        return self.reply(405, page('Not allowed', ''))
                    try:
                        form = parse_qs(self.body().decode('utf-8', 'replace'))
                    except ValueError:
                        return self.reply(413, page('Too large', ''))
                    field = lambda k: (form.get(k) or [''])[0]
                    expected = cookie_of(cookies, LOGIN_COOKIE)
                    if not expected or not hmac.compare_digest(expected, field('csrf')):
                        return self.login_form('The sign-in page expired. Try again.', 403)
                    token, message = gw.sign_in(field('name'), field('password'), field('code'), self.client_ip())
                    if not token:
                        return self.login_form(message, 401)
                    self.user_name = field('name').strip().lower()
                    return self.reply(303, '', headers={'Location': '/', 'Set-Cookie': [
                        f'{SESSION_COOKIE}={token}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age={SESSION_SECONDS}',
                        f'{LOGIN_COOKIE}=; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=0']})
                if path == '/_gw/logout':
                    if self.command != 'POST':
                        return self.reply(405, page('Not allowed', ''))
                    gw.sessions.end(cookie_of(cookies, SESSION_COOKIE))
                    return self.reply(303, '', headers={'Location': '/_gw/login',
                                                        'Set-Cookie': f'{SESSION_COOKIE}=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'})
                name, user = gw.user_for(cookie_of(cookies, SESSION_COOKIE))
                if not user:
                    if self.command == 'GET' and 'text/html' in (self.headers.get('Accept') or ''):
                        return self.reply(303, '', headers={'Location': '/_gw/login'})
                    return self.reply(401, json.dumps({'error': 'Signed out. Reload the page to sign in.'}), 'application/json')
                self.user_name = name
                if path.startswith('/_gw/') or path == '/open':
                    return self.reply(404, page('Not found', ''))
                self.proxy(user)

            def proxy(self, user):
                try:
                    data = self.body()
                except ValueError:
                    return self.reply(413, page('Too large', ''))
                port = user['dashboard_port']
                headers = {k: v for k in FORWARDED_REQUEST_HEADERS if (v := self.headers.get(k))}
                headers.update({'Host': f'127.0.0.1:{port}', KEY_HEADER: user['access_key']})
                if data:
                    headers['Content-Length'] = str(len(data))
                conn = http.client.HTTPConnection(gw.backend_host, port, timeout=120)
                try:
                    conn.request(self.command, self.path, body=data or None, headers=headers)
                    res = conn.getresponse()
                except OSError:
                    conn.close()
                    return self.reply(502, page('Job Apply is not running',
                                                '<p>Your Job Apply app is not running on the server. Start it there '
                                                '(double-click Job Apply), then reload this page.</p>'))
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


def serve(gateway, listen):
    host, _, port = listen.rpartition(':')
    if host not in ('127.0.0.1', 'localhost', '[::1]'):
        raise SystemExit('The gateway only listens on this machine. Put HTTPS (Caddy) in front of it.')
    server = ThreadingHTTPServer((host.strip('[]'), int(port)), gateway.handler())
    server.daemon_threads = True
    print(f'Job Apply gateway on http://{listen}/ for {gateway.public_origin}', flush=True)
    server.serve_forever()


# ---------- the command line ----------

def read_key_file(path):
    try:
        with open(path, encoding='utf-8') as f:
            return f.read().strip()
    except OSError as e:
        raise SystemExit(f"Can't read the access key at {path}: {e.strerror}. Start that copy's Job Apply once first.")


def ask_password():
    while True:
        first = getpass.getpass(f'New password (at least {MIN_PASSWORD} characters): ')
        if len(first) < MIN_PASSWORD:
            print('Too short.')
        elif getpass.getpass('Again: ') != first:
            print("They don't match.")
        else:
            return first


def enroll(users, name, secret):
    """Shows the code secret once, to the person setting up, and checks one code so a typo is caught now."""
    print('\nAdd this to an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, ...):')
    print(f'  Secret: {secret}\n  Or as a link: {otpauth_uri(name, secret)}')
    while True:
        code = input('Type the 6-digit code the app shows now: ')
        step = totp_step(secret, code, time.time(), 0)
        if step:
            users.change(name, lambda u: u and {**u, 'totp_last_step': step})
            print('Done.')
            return
        print("That code didn't match. Check the phone's clock and try again.")


def main(argv=None):
    parser = argparse.ArgumentParser(description='The sign-in front door for Job Apply.')
    parser.add_argument('--users', default=default_users_file(), help='the user list (default: %(default)s)')
    sub = parser.add_subparsers(dest='command', required=True)
    s = sub.add_parser('serve')
    s.add_argument('--listen', default='127.0.0.1:8470')
    s.add_argument('--public-origin', required=True, help='the address people use, like https://jobs.example.com')
    a = sub.add_parser('add-user')
    a.add_argument('name')
    a.add_argument('--dashboard-port', type=int, required=True)
    a.add_argument('--key-file', required=True, help="that copy's private\\access-key")
    for cmd in ('set-password', 'reset-2fa', 'unlock', 'remove-user'):
        sub.add_parser(cmd).add_argument('name')
    sub.add_parser('list')
    args = parser.parse_args(argv)
    users = Users(args.users)

    if args.command == 'serve':
        if not urlsplit(args.public_origin).scheme == 'https':
            raise SystemExit('--public-origin must be an https:// address.')
        return serve(Gateway(users, args.public_origin), args.listen)
    if args.command == 'list':
        for name, u in sorted(users.all().items()):
            locked = ' (locked)' if u.get('locked_until', 0) > time.time() else ''
            print(f'{name}: dashboard port {u["dashboard_port"]}{locked}')
        return 0
    name = args.name.strip().lower()
    if args.command == 'add-user':
        if users.get(name):
            raise SystemExit(f'{name} already exists. Use set-password or reset-2fa.')
        try:
            secret = users.add(name, ask_password(), args.dashboard_port, read_key_file(args.key_file))
        except ValueError as e:
            raise SystemExit(str(e))
        enroll(users, name, secret)
        return 0
    if not users.get(name):
        raise SystemExit(f'No user called {name}.')
    if args.command == 'set-password':
        hashed = hash_password(ask_password())
        users.change(name, lambda u: {**u, 'password': hashed, 'failed': 0, 'locked_until': 0, 'version': u.get('version', 0) + 1})
    elif args.command == 'reset-2fa':
        secret = new_totp_secret()
        users.change(name, lambda u: {**u, 'totp_secret': secret, 'totp_last_step': 0, 'version': u.get('version', 0) + 1})
        enroll(users, name, secret)
    elif args.command == 'unlock':
        users.change(name, lambda u: {**u, 'failed': 0, 'locked_until': 0})
    elif args.command == 'remove-user':
        users.change(name, lambda u: None)
    print('Done. Anyone signed in as them is signed out.' if args.command in ('set-password', 'remove-user') else 'Done.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
