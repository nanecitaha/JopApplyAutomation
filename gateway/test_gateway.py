"""Run from the project folder: python -m unittest gateway.test_gateway (a test database, test people and a stand-in
dashboard only; nothing real is reached)."""
import http.client
import json
import os
import re
import shutil
import sqlite3
import sys
import tempfile
import threading
import unittest
import unittest.mock
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlencode

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    from gateway import gateway as gw  # run from the project folder
except ImportError:
    import gateway as gw  # run from gateway/

def docx_bytes(*runs):
    """A tiny real .docx whose text is these runs, in one paragraph (Word often splits a marker across runs)."""
    import io
    import zipfile
    body = ''.join(f'<w:r><w:t>{r}</w:t></w:r>' for r in runs)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w') as z:
        z.writestr('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
        z.writestr('word/document.xml', '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                                        f'<w:body><w:p>{body}</w:p></w:body></w:document>')
    return buf.getvalue()


MARKED_DOCX = docx_bytes('Skills for this role: {{JOB_', 'DETAILS}}')
PLAIN_DOCX = docx_bytes('Sam Example. Python, AWS.')

ORIGIN = 'https://jobs.test'
ADMIN_EMAIL = 'admin@example.test'
ADMIN_PASSWORD = 'admin-test-password-1'
NEW_PASSWORD = 'Newcomer-test-password-1'
SECRET = 'test-gateway-secret'


class FakeDashboard:
    """Stands in for the dashboard: records what reached it and tries to set a cookie of its own."""

    def __init__(self):
        self.seen = []
        self.onboarding = {'ok': True, 'text': 'Dear Hiring Manager,'}
        dash = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def answer(self):
                length = int(self.headers.get('Content-Length') or 0)
                body = self.rfile.read(length).decode() if length else ''
                dash.seen.append({'method': self.command, 'path': self.path, 'headers': dict(self.headers), 'body': body})
                data = json.dumps(dash.onboarding if self.path.startswith('/onboarding/') else {'user': self.headers.get(gw.USER_HEADER)}).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(data)))
                self.send_header('Set-Cookie', 'ja_dash_1=leak; Path=/')
                self.end_headers()
                self.wfile.write(data)
            do_GET = do_POST = answer

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), H)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class Clock:
    def __init__(self):
        self.t = 1_900_000_000.0

    def __call__(self):
        return self.t


class Browser:
    """Keeps the gateway's cookies like a browser does, and sends the page's own Origin on form posts."""

    def __init__(self, port, ip='203.0.113.7'):
        self.port, self.ip, self.cookies = port, ip, {}

    def request(self, method, path, form=None, origin=ORIGIN, raw=None, content_type=None, accept='text/html', host=None, extra=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        headers = {'Accept': accept, 'X-Forwarded-For': self.ip, 'User-Agent': 'TestBrowser/1', **(extra or {})}
        if host:
            headers['Host'] = host
        if self.cookies:
            headers['Cookie'] = '; '.join(f'{k}={v}' for k, v in self.cookies.items())
        if origin and method != 'GET':
            headers['Origin'] = origin
        body = raw if raw is not None else (urlencode(form).encode() if form is not None else None)
        if body is not None:
            headers['Content-Type'] = content_type or 'application/x-www-form-urlencoded'
        conn.request(method, path, body=body, headers=headers)
        res = conn.getresponse()
        text = res.read().decode('utf-8', 'replace')
        for k, v in res.getheaders():
            if k.lower() == 'set-cookie':
                name, _, rest = v.partition('=')
                value = rest.split(';')[0]
                if 'Max-Age=0' in v:
                    self.cookies.pop(name, None)
                else:
                    self.cookies[name] = value
        conn.close()
        return res.status, text, dict(res.getheaders())

    def get(self, path, **kw):
        return self.request('GET', path, **kw)

    def csrf(self, path):
        _, text, _ = self.get(path)
        return re.search(r'name="csrf" value="([^"]+)"', text).group(1)

    def post(self, path, form, **kw):
        return self.request('POST', path, form, **kw)


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.db_path = os.path.join(self.dir, 'jobs.db')
        self.clock = Clock()
        self.logged = []
        self.people = gw.People(self.db_path, clock=self.clock)
        self.admin_id = '00000000-0000-4000-8000-0000000000a1'
        self.people.write("""INSERT INTO users (id, name, email, role, status, password_hash, created_at, folder)
                             VALUES (?, 'Test Admin', ?, 'admin', 'approved', ?, 'x', '.')""",
                          (self.admin_id, ADMIN_EMAIL, gw.hash_password(ADMIN_PASSWORD)))
        self.dashboard = FakeDashboard()
        self.gateway = gw.Gateway(self.people, ORIGIN, SECRET, self.dashboard.port, clock=self.clock, log=self.logged.append, server_port=self.dashboard.port)
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), self.gateway.handler())
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.dashboard.close()
        self.people.conn.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def sign_in(self, browser, email, password):
        csrf = browser.csrf('/gateway/login')
        return browser.post('/gateway/login', {'csrf': csrf, 'email': email, 'password': password})

    def admin(self):
        b = Browser(self.port)
        status, _, headers = self.sign_in(b, ADMIN_EMAIL, ADMIN_PASSWORD)
        self.assertEqual((status, headers.get('Location')), (303, '/'))
        return b

    def ask_for_access(self, name='New Person', email='new@example.test'):
        b = Browser(self.port, ip='198.51.100.9')
        csrf = b.csrf('/gateway/request')
        status, text, _ = b.post('/gateway/request', {'csrf': csrf, 'name': name, 'email': email, 'password': NEW_PASSWORD, 'again': NEW_PASSWORD})
        self.assertEqual(status, 200, text)
        return b, self.people.by_email(email)

    def approve(self, user_id):
        a = self.admin()
        csrf = a.csrf('/gateway/admin')
        status, text, _ = a.post('/gateway/admin/decide', {'csrf': csrf, 'id': user_id, 'decision': 'approve'})
        self.assertEqual(status, 200, text)
        return a

    def with_files(self, user_id):
        """Their resume and cover letter are on file (the first step of Getting started)."""
        for kind, name in (('template', 'Resume.docx'), ('cover_letter', 'Letter.docx')):
            self.people.write("INSERT INTO user_files (user_id, kind, file_name, size, sha256, path, uploaded_at) VALUES (?, ?, ?, 1, 'x', 'x', 'x')",
                              (user_id, kind, name))

    def finish_start(self, user_id):
        self.with_files(user_id)
        self.people.write("INSERT INTO onboarding (user_id, started_at, completed_at, setup_at) VALUES (?, 'x', 'x', 'x')", (user_id,))

    def first_sign_in(self, browser, email):
        """Email and password are all it takes: straight to the dashboard (or the Account page while waiting)."""
        status, _, headers = self.sign_in(browser, email, NEW_PASSWORD)
        self.assertEqual((status, headers.get('Location')), (303, '/'))


class RequestAndApproval(Base):
    def test_a_request_waits_for_the_admin_and_opens_nothing_until_approved(self):
        b, user = self.ask_for_access()
        self.assertEqual((user['status'], user['role'], user['name']), ('pending', 'user', 'New Person'))
        self.assertTrue(user['password_hash'].startswith('scrypt$'))
        self.assertNotIn(NEW_PASSWORD, open(self.db_path, 'rb').read().decode('latin-1'))
        # They can sign in, but only see that they are waiting.
        self.first_sign_in(b, 'new@example.test')
        status, _, headers = b.get('/')
        self.assertEqual((status, headers.get('Location')), (303, '/gateway/account'))
        self.assertIn('Waiting for the admin', b.get('/gateway/account')[1])
        self.assertEqual(self.dashboard.seen, [])
        # The admin sees and approves the request: their folder exists, and their name is in their answer bank.
        a = self.admin()
        self.assertIn('new@example.test', a.get('/gateway/admin')[1])
        self.approve(user['id'])
        user = self.people.by_id(user['id'])
        self.assertEqual(user['status'], 'approved')
        self.assertTrue(os.path.isdir(os.path.join(self.dir, 'users', user['id'], 'private')))
        names = dict(tuple(r) for r in self.people.all("SELECT id, answer FROM answer_bank WHERE user_id = ?", (user['id'],)))
        self.assertEqual(names, {'first_name': 'New', 'last_name': 'Person', 'full_name': 'New Person'})
        # Their status changed, so they sign in again; after Getting started they reach the dashboard as themselves.
        self.finish_start(user['id'])
        b = Browser(self.port)
        self.sign_in(b, 'new@example.test', NEW_PASSWORD)
        status, text, _ = b.get('/api/jobs', accept='application/json')
        self.assertEqual((status, json.loads(text)), (200, {'user': user['id']}))

    def test_a_rejected_person_can_not_sign_in(self):
        b, user = self.ask_for_access()
        a = self.admin()
        a.post('/gateway/admin/decide', {'csrf': a.csrf('/gateway/admin'), 'id': user['id'], 'decision': 'reject'})
        status, text, _ = self.sign_in(Browser(self.port), 'new@example.test', NEW_PASSWORD)
        self.assertEqual(status, 401)
        self.assertIn('not approved', text)

    def test_the_same_email_can_not_ask_twice_and_an_address_can_not_flood_requests(self):
        self.ask_for_access()
        b = Browser(self.port, ip='198.51.100.10')
        status, text, _ = b.post('/gateway/request', {'csrf': b.csrf('/gateway/request'), 'name': 'X Y', 'email': 'new@example.test', 'password': NEW_PASSWORD, 'again': NEW_PASSWORD})
        self.assertEqual(status, 400)
        self.assertIn('already', text)
        for i in range(gw.IP_FAILS):
            b.post('/gateway/request', {'csrf': b.csrf('/gateway/request'), 'name': 'Flood Er', 'email': f'f{i}@example.test', 'password': 'short', 'again': 'short'})
        status, _, _ = b.post('/gateway/request', {'csrf': b.csrf('/gateway/request'), 'name': 'Flood Er', 'email': 'last@example.test', 'password': NEW_PASSWORD, 'again': NEW_PASSWORD})
        self.assertEqual(status, 429)
        self.assertIsNone(self.people.by_email('last@example.test'))

    def test_a_new_password_needs_twelve_characters_upper_lower_number_and_special(self):
        self.assertIsNone(gw.password_problem('Good-pass-123'))
        self.assertIsNone(gw.password_problem(NEW_PASSWORD))
        for weak, missing in [('Sh0rt-pass', '12 characters'), ('no-upper-case-1', 'an upper case letter'),
                              ('NO-LOWER-CASE-1', 'a lower case letter'), ('No-Number-Here', 'a number'),
                              ('NoSpecialChar12', 'a special character'), ('No Special 12ab', 'a special character')]:
            self.assertIn(missing, gw.password_problem(weak), weak)
        self.assertEqual(gw.password_problem(''), 'The password needs 12 characters, an upper case letter, a lower case letter, a number, a special character.')
        b = Browser(self.port)
        status, text, _ = b.post('/gateway/request', {'csrf': b.csrf('/gateway/request'), 'name': 'Weak Pass', 'email': 'weak@example.test', 'password': 'nospecialchar12', 'again': 'nospecialchar12'})
        self.assertEqual(status, 400)
        self.assertIn('an upper case letter', text)
        self.assertIsNone(self.people.by_email('weak@example.test'))

    def test_only_the_admin_reaches_the_admin_page(self):
        b, user = self.ask_for_access()
        self.approve(user['id'])
        self.first_sign_in(b, 'new@example.test')
        self.assertEqual(b.get('/gateway/admin')[0], 404)
        status, _, _ = b.post('/gateway/admin/decide', {'csrf': b.csrf('/gateway/account'), 'id': user['id'], 'decision': 'approve'})
        self.assertEqual(status, 404)


class SignIn(Base):
    def test_wrong_tries_say_nothing_about_which_part_lock_the_account_and_are_all_recorded(self):
        b = Browser(self.port)
        status, text, _ = self.sign_in(b, ADMIN_EMAIL, 'wrong-password-123')
        self.assertEqual(status, 401)
        self.assertIn('That email or password is not right.', text)
        status, text, _ = self.sign_in(b, 'nobody@example.test', 'whatever-password')
        self.assertIn('That email or password is not right.', text)
        for _ in range(4):
            self.sign_in(b, ADMIN_EMAIL, 'wrong-password-123')
        status, text, _ = self.sign_in(b, ADMIN_EMAIL, ADMIN_PASSWORD)
        self.assertIn('locked', text)
        results = [r['result'] for r in self.people.all('SELECT result FROM user_sign_ins ORDER BY id')]
        self.assertEqual(results[:2], ['wrong_password', 'wrong_password'])
        self.assertEqual(results[-1], 'locked')
        row = self.people.one("SELECT ip, user_agent, name_tried FROM user_sign_ins WHERE result = 'wrong_password' ORDER BY id")
        self.assertEqual(tuple(row), ('203.0.113.7', 'TestBrowser/1', ADMIN_EMAIL))
        self.clock.t += gw.LOCK_SECONDS + 1
        self.assertEqual(self.sign_in(b, ADMIN_EMAIL, ADMIN_PASSWORD)[0], 303)

    def test_there_is_no_code_step(self):
        self.assertEqual(self.sign_in(Browser(self.port), ADMIN_EMAIL, ADMIN_PASSWORD)[0], 303)
        self.assertNotIn('name="code"', Browser(self.port).get('/gateway/login')[1])
        self.assertEqual(Browser(self.port).get('/gateway/setup')[2].get('Location'), '/gateway/login')

    def test_the_update_link_comes_back_to_smart_filler_after_sign_in(self):
        # Smart Filler's "Download it" link opens /gateway/extension, often signed out (a restart signs everyone out).
        b = Browser(self.port)
        where = b.get('/gateway/extension')[2].get('Location')
        self.assertEqual(where, '/gateway/login?next=%2Fgateway%2Fextension')
        csrf = re.search(r'name="csrf" value="([^"]+)"', b.get(where)[1]).group(1)
        status, _, headers = b.post('/gateway/login', {'csrf': csrf, 'email': ADMIN_EMAIL, 'password': ADMIN_PASSWORD,
                                                       'next': '/gateway/extension'})
        self.assertEqual((status, headers.get('Location')), (303, '/gateway/extension'))
        # Anywhere else, or another site, still lands on the dashboard.
        for bad in ('https://evil.example/', '//evil.example', '/gateway/admin'):
            b = Browser(self.port)
            status, _, headers = self.sign_in_to(b, bad)
            self.assertEqual(headers.get('Location'), '/', bad)

    def sign_in_to(self, browser, next_path):
        csrf = browser.csrf('/gateway/login')
        return browser.post('/gateway/login', {'csrf': csrf, 'email': ADMIN_EMAIL, 'password': ADMIN_PASSWORD, 'next': next_path})

    def test_sessions_end_when_idle_or_on_sign_out_and_the_end_is_recorded(self):
        a = self.admin()
        self.assertEqual(a.get('/gateway/account')[0], 200)
        a.post('/gateway/logout', {'csrf': a.csrf('/gateway/account')})
        self.assertEqual(a.get('/gateway/account')[2].get('Location'), '/gateway/login')
        self.assertEqual(self.people.one("SELECT end_reason FROM user_sign_ins WHERE result = 'ok' ORDER BY id DESC")['end_reason'], 'signed_out')
        a = self.admin()
        self.clock.t += gw.IDLE_SECONDS + 1
        self.assertEqual(a.get('/gateway/account')[2].get('Location'), '/gateway/login')
        self.assertEqual(self.people.one("SELECT end_reason FROM user_sign_ins WHERE result = 'ok' ORDER BY id DESC")['end_reason'], 'idle')

    def test_a_removed_person_is_signed_out_at_once_and_their_key_stops(self):
        b, user = self.ask_for_access()
        a = self.approve(user['id'])
        self.finish_start(user['id'])
        self.first_sign_in(b, 'new@example.test')
        self.assertIsNotNone(self.people.by_id(user['id'])['key_hash'])  # made at approval
        a.post('/gateway/admin/remove', {'csrf': a.csrf('/gateway/admin'), 'id': user['id']})
        self.assertEqual(b.get('/api/jobs', accept='application/json')[0], 401)
        removed = self.people.by_id(user['id'])
        self.assertEqual((removed['status'], removed['key_hash'], removed['key_salt']), ('removed', None, None))
        self.assertEqual(self.people.one('SELECT end_reason FROM user_sign_ins WHERE user_id = ? AND result = ? ORDER BY id DESC', (user['id'], 'ok'))['end_reason'], 'removed')
        status, text, _ = self.sign_in(Browser(self.port), 'new@example.test', NEW_PASSWORD)
        self.assertIn('removed', text)

    def test_changes_need_the_page_own_origin_and_its_form_value(self):
        a = self.admin()
        self.assertEqual(a.post('/gateway/account/device/remove', {'csrf': a.csrf('/gateway/account'), 'id': '1'}, origin='https://evil.test')[0], 403)
        self.assertEqual(a.post('/gateway/account/device/remove', {'csrf': 'forged', 'id': '1'})[0], 403)
        self.assertEqual(a.post('/api/run', {'task': 'x'}, origin=None)[0], 403)
        self.assertIsNone(self.people.by_id(self.admin_id)['key_hash'])

    def test_old_addresses_go_to_the_public_origin_with_the_same_path(self):
        self.gateway.redirect_hosts = {'192.0.2.10', 'www.jobs.test'}
        b = Browser(self.port)
        for host in ('192.0.2.10', '192.0.2.10:443', 'WWW.jobs.test'):
            status, _, headers = b.get('/gateway/login?next=%2Fjobs&x=1', host=host)
            self.assertEqual((status, headers.get('Location')), (301, ORIGIN + '/gateway/login?next=%2Fjobs&x=1'))
        status, _, headers = b.post('/gateway/login', {'csrf': 'x'}, host='192.0.2.10', origin='https://192.0.2.10')
        self.assertEqual((status, headers.get('Location')), (301, ORIGIN + '/gateway/login'))
        # The address to go to never comes from the request: another Host is not sent anywhere.
        status, _, headers = b.get('/gateway/login', host='evil.test')
        self.assertEqual(status, 200)
        self.assertNotIn('Location', headers)
        # The public address itself is served, and signing in there works.
        self.assertEqual(b.get('/gateway/login', host='jobs.test')[0], 200)
        status, _, headers = self.sign_in(b, ADMIN_EMAIL, ADMIN_PASSWORD)
        self.assertEqual((status, headers.get('Location')), (303, '/'))
        self.assertEqual(gw.Gateway(self.people, ORIGIN, SECRET, redirect_hosts=['jobs.test:443', '192.0.2.10']).redirect_hosts, {'192.0.2.10'})

    def test_the_log_never_has_passwords_or_keys(self):
        b, user = self.ask_for_access()
        a = self.approve(user['id'])
        _, text, _ = a.post('/gateway/admin/key/show', {'csrf': a.csrf('/gateway/admin'), 'id': user['id']})
        key = re.search(r'<p class="key">([^<]+)</p>', text).group(1)
        self.assertEqual(ext_sign_in(Browser(self.port), key, 'new@example.test', NEW_PASSWORD)[0], 200)
        a.get('/api/jobs?secret=query-text', accept='application/json')
        log = '\n'.join(self.logged)
        for secret in (ADMIN_PASSWORD, NEW_PASSWORD, key, 'query-text', SECRET):
            self.assertNotIn(secret, log)


DEVICE = 'chrome-device-0001'
# Smart Filler's own id, from the key in filler/manifest.json: the gateway accepts /ext/ calls from it only.
EXT_ORIGIN = 'chrome-extension://' + gw.extension_id_of(gw.filler_manifest()['key'])


def ext_sign_in(browser, key, email, password, device=DEVICE, origin=EXT_ORIGIN):
    """Smart Filler's one-time sign-in, as the extension sends it: JSON, its key in a header, no cookie."""
    body = json.dumps({'email': email, 'password': password, 'device': device, 'version': '3.0.0'}).encode()
    status, text, headers = browser.request('POST', '/ext/sign-in', raw=body, content_type='application/json', origin=origin,
                                            accept='application/json', extra={'X-Job-Apply-Key': key} if key else None)
    return status, json.loads(text), headers


class SmartFillerKeys(Base):
    def person_with_key(self):
        b, user = self.ask_for_access()
        a = self.approve(user['id'])
        user = self.people.by_id(user['id'])
        return b, a, user, gw.extension_key(SECRET, user['id'], user['key_salt'])

    def test_approval_makes_a_key_the_person_never_sees_and_admins_can_show(self):
        b, a, user, key = self.person_with_key()
        self.assertEqual(user['key_hash'], gw.fingerprint(key))
        self.assertNotIn(key, open(self.db_path, 'rb').read().decode('latin-1'))  # only the salt and the fingerprint
        self.finish_start(user['id'])
        self.first_sign_in(b, 'new@example.test')
        account = b.get('/gateway/account')[1]
        self.assertNotIn(key, account)
        self.assertIn('nothing to copy or paste', account)
        # Only admins reach Show key, and it shows the same key the download will carry.
        self.assertEqual(b.post('/gateway/admin/key/show', {'csrf': b.csrf('/gateway/account'), 'id': user['id']})[0], 404)
        status, text, headers = a.post('/gateway/admin/key/show', {'csrf': a.csrf('/gateway/admin'), 'id': user['id']})
        self.assertEqual((status, re.search(r'<p class="key">([^<]+)</p>', text).group(1)), (200, key))
        self.assertEqual(headers.get('Cache-Control'), 'no-store')
        self.assertNotIn(key, a.get('/gateway/admin')[1])  # only on the page that asked for it
        # An admin's own Smart Filler key is a second one: their key_hash stays the server's own key.
        self.people.write('UPDATE users SET key_hash = ? WHERE id = ?', (gw.fingerprint('server-copy-key'), self.admin_id))
        self.assertEqual(a.post('/gateway/admin/key/show', {'csrf': a.csrf('/gateway/admin'), 'id': self.admin_id})[0], 400)  # none yet
        self.assertEqual(a.post('/gateway/admin/key/new', {'csrf': a.csrf('/gateway/admin'), 'id': self.admin_id})[0], 200)
        admin = self.people.by_id(self.admin_id)
        admin_key = gw.extension_key(SECRET, self.admin_id, admin['key_salt'])
        self.assertEqual((admin['key_hash'], admin['ext_key_hash']), (gw.fingerprint('server-copy-key'), gw.fingerprint(admin_key)))
        self.assertEqual(self.people.by_key(admin_key)['id'], self.admin_id)
        self.assertEqual(self.people.by_key('server-copy-key')['id'], self.admin_id)

    def test_a_chrome_signs_in_once_with_the_key_and_the_same_person_password(self):
        b, a, user, key = self.person_with_key()
        self.assertFalse(self.people.device_allowed(user['id'], DEVICE))
        browser = Browser(self.port, ip='198.51.100.20')
        # Wrong key, no Chrome id, a web page's Origin: all refused, nothing allowed.
        self.assertEqual(ext_sign_in(browser, 'not-a-key', 'new@example.test', NEW_PASSWORD)[0], 401)
        self.assertEqual(ext_sign_in(browser, key, 'new@example.test', NEW_PASSWORD, device='')[0], 400)
        self.assertEqual(ext_sign_in(browser, key, 'new@example.test', NEW_PASSWORD, origin='https://evil.test')[0], 403)
        # The admin's right password with this person's key is a wrong password, and locks nobody.
        status, body, _ = ext_sign_in(browser, key, ADMIN_EMAIL, ADMIN_PASSWORD)
        self.assertEqual((status, body['message']), (401, 'That email or password is not right.'))
        self.assertEqual(self.people.by_id(self.admin_id)['failed_sign_ins'], 0)
        status, _, _ = ext_sign_in(browser, key, 'new@example.test', 'Wrong-password-123')
        self.assertEqual((status, self.people.by_id(user['id'])['failed_sign_ins']), (401, 1))
        self.assertFalse(self.people.device_allowed(user['id'], DEVICE))
        # Right: this Chrome is allowed from now on, with no session or cookie.
        status, body, headers = ext_sign_in(browser, key, 'new@example.test', NEW_PASSWORD)
        self.assertEqual((status, body), (200, {'ok': True, 'name': 'New Person'}))
        self.assertNotIn('Set-Cookie', headers)
        self.assertTrue(self.people.device_allowed(user['id'], DEVICE))
        self.assertFalse(self.people.device_allowed(user['id'], 'another-chrome-01'))
        row = self.people.one("SELECT via, result FROM user_sign_ins WHERE user_id = ? ORDER BY id DESC", (user['id'],))
        self.assertEqual(tuple(row), ('extension', 'ok'))
        self.assertEqual(self.people.by_id(user['id'])['failed_sign_ins'], 0)
        # Wrong tries lock the account the same way as the website's sign-in.
        for _ in range(gw.MAX_FAILS):
            ext_sign_in(browser, key, 'new@example.test', 'Wrong-password-123', device='another-chrome-01')
        status, body, _ = ext_sign_in(browser, key, 'new@example.test', NEW_PASSWORD, device='another-chrome-01')
        self.assertEqual(status, 401)
        self.assertIn('locked', body['message'])

    def test_only_smart_filler_own_id_when_it_is_set(self):
        b, a, user, key = self.person_with_key()
        self.gateway.extension_id = 'ourfixedextensionid'
        self.assertEqual(ext_sign_in(Browser(self.port), key, 'new@example.test', NEW_PASSWORD, origin='chrome-extension://otherextension')[0], 403)
        self.assertEqual(ext_sign_in(Browser(self.port), key, 'new@example.test', NEW_PASSWORD, origin='chrome-extension://ourfixedextensionid')[0], 200)
        self.assertEqual(ext_sign_in(Browser(self.port), key, 'new@example.test', NEW_PASSWORD, origin=None)[0], 200)
        status, body, _ = Browser(self.port).request('GET', '/ext/nothing-here', origin=None, accept='application/json')
        self.assertEqual(status, 401)  # who is asking comes first, before what

    def test_a_new_key_stops_the_old_one_and_every_chrome_signs_in_again(self):
        b, a, user, key = self.person_with_key()
        ext_sign_in(Browser(self.port), key, 'new@example.test', NEW_PASSWORD)
        self.assertTrue(self.people.device_allowed(user['id'], DEVICE))
        status, text, _ = a.post('/gateway/admin/key/new', {'csrf': a.csrf('/gateway/admin'), 'id': user['id']})
        self.assertEqual(status, 200, text)
        self.assertIsNone(self.people.by_key(key))
        self.assertFalse(self.people.device_allowed(user['id'], DEVICE))
        fresh = self.people.by_id(user['id'])
        new_key = gw.extension_key(SECRET, user['id'], fresh['key_salt'])
        self.assertNotEqual(new_key, key)
        self.assertEqual(ext_sign_in(Browser(self.port), key, 'new@example.test', NEW_PASSWORD)[0], 401)
        self.assertEqual(ext_sign_in(Browser(self.port), new_key, 'new@example.test', NEW_PASSWORD)[0], 200)

    def test_a_person_removes_a_chrome_and_it_has_to_sign_in_again(self):
        b, a, user, key = self.person_with_key()
        ext_sign_in(Browser(self.port), key, 'new@example.test', NEW_PASSWORD)
        self.finish_start(user['id'])
        self.first_sign_in(b, 'new@example.test')
        self.assertIn('TestBrowser/1', b.get('/gateway/account')[1])
        row = self.people.devices(user['id'])[0]
        # Someone else's Chrome can't be removed by its id.
        other, other_user = self.ask_for_access('Other Person', 'other@example.test')
        self.approve(other_user['id'])
        self.finish_start(other_user['id'])
        self.first_sign_in(other, 'other@example.test')
        self.assertEqual(other.post('/gateway/account/device/remove', {'csrf': other.csrf('/gateway/account'), 'id': str(row['id'])})[0], 400)
        self.assertTrue(self.people.device_allowed(user['id'], DEVICE))
        status, text, _ = b.post('/gateway/account/device/remove', {'csrf': b.csrf('/gateway/account'), 'id': str(row['id'])})
        self.assertEqual(status, 200, text)
        self.assertFalse(self.people.device_allowed(user['id'], DEVICE))
        self.assertEqual(ext_sign_in(Browser(self.port), key, 'new@example.test', NEW_PASSWORD)[0], 200)  # signs in again

    def test_at_start_every_approved_person_has_a_key_that_matches_the_secret(self):
        b, user = self.ask_for_access()
        self.people.write("UPDATE users SET status = 'approved' WHERE id = ?", (user['id'],))  # approved before keys existed
        self.assertEqual(self.people.ensure_keys(SECRET), 2)  # the person and the admin
        salt = self.people.by_id(user['id'])['key_salt']
        self.assertEqual(self.people.by_id(user['id'])['key_hash'], gw.fingerprint(gw.extension_key(SECRET, user['id'], salt)))
        self.assertEqual(self.people.ensure_keys(SECRET), 0)
        self.assertEqual(self.people.ensure_keys('a-new-gateway-secret'), 2)  # a new secret: the fingerprints follow
        self.assertEqual(self.people.by_id(user['id'])['key_salt'], salt)
        admin = self.people.by_id(self.admin_id)
        self.assertIsNone(admin['key_hash'])  # the admin's server key is never touched; theirs is ext_key_hash
        self.assertEqual(admin['ext_key_hash'], gw.fingerprint(gw.extension_key('a-new-gateway-secret', self.admin_id, admin['key_salt'])))


def ext_call(browser, method, path, key, device=DEVICE, body=None, origin=EXT_ORIGIN):
    """A Smart Filler call through the gateway: its key and Chrome id in headers, JSON, no cookie."""
    extra = {'X-Job-Apply-Device': device, 'X-Job-Apply-Version': '3.0.0'} if device else {}
    if key:
        extra['X-Job-Apply-Key'] = key
    raw = json.dumps(body).encode() if body is not None else None
    status, text, headers = browser.request(method, path, raw=raw, content_type='application/json' if raw else None, origin=origin,
                                            accept='application/json', extra=extra)
    try:
        return status, json.loads(text), headers
    except ValueError:
        return status, text, headers


class SmartFillerCalls(Base):
    """docs/phase-2-extension.md, section 3. The stand-in dashboard plays the app's server here (server_port)."""

    def ready_person(self):
        b, user = self.ask_for_access()
        self.approve(user['id'])
        user = self.people.by_id(user['id'])
        key = gw.extension_key(SECRET, user['id'], user['key_salt'])
        self.finish_start(user['id'])
        self.assertEqual(ext_sign_in(Browser(self.port), key, 'new@example.test', NEW_PASSWORD)[0], 200)
        return user, key

    def test_a_signed_in_chrome_reaches_the_listed_server_paths_as_its_person(self):
        user, key = self.ready_person()
        browser = Browser(self.port, ip='198.51.100.30')
        self.dashboard.seen.clear()
        status, body, headers = ext_call(browser, 'GET', '/ext/next-job?from=panel', key)
        self.assertEqual((status, body), (200, {'user': user['id']}))
        seen = self.dashboard.seen[-1]
        self.assertEqual(seen['path'], '/next-job?from=panel')
        sent = {k.lower(): v for k, v in seen['headers'].items()}
        self.assertEqual((sent['x-job-apply-key'], sent['x-job-apply-gateway'], sent['x-job-apply-user']), (key, SECRET, user['id']))
        self.assertEqual((sent['x-forwarded-for'], sent['x-job-apply-device'], sent['x-job-apply-version']), ('198.51.100.30', DEVICE, '3.0.0'))
        self.assertNotIn('origin', sent)
        self.assertNotIn('cookie', sent)
        self.assertNotIn('Set-Cookie', headers)  # the app's own cookies never reach the extension
        # A POST from the extension needs no web page Origin or form value, and its body goes on as it is.
        status, _, _ = ext_call(browser, 'POST', '/ext/bank/upsert', key, body={'entries': [], 'deleted': []})
        self.assertEqual(status, 200)
        self.assertEqual((self.dashboard.seen[-1]['path'], json.loads(self.dashboard.seen[-1]['body'])), ('/bank/upsert', {'entries': [], 'deleted': []}))
        self.assertEqual(ext_call(browser, 'POST', '/ext/applications/12/finish', key, body={'outcome': 'applied'})[0], 200)
        self.assertIn(f'{user["email"]} POST /ext/applications/12/finish 200', '\n'.join(self.logged))
        # Workday in Smart Filler (docs/phase-3-workday.md): everyone's copy reads its experience and records its runs.
        self.assertEqual(ext_call(browser, 'GET', '/ext/experience', key)[0], 200)
        self.assertEqual(self.dashboard.seen[-1]['path'], '/experience')
        self.assertEqual(ext_call(browser, 'POST', '/ext/smart-fill/record', key, body={'report': {'pages': []}, 'events': []})[0], 200)
        self.assertEqual(self.dashboard.seen[-1]['path'], '/smart-fill/record')

    def test_nothing_reaches_the_app_without_a_good_key_a_signed_in_chrome_and_a_listed_path(self):
        user, key = self.ready_person()
        browser = Browser(self.port, ip='198.51.100.31')
        self.dashboard.seen.clear()
        status, body, _ = ext_call(browser, 'GET', '/ext/bank', 'wrong-key')
        self.assertEqual(status, 401)
        status, body, _ = ext_call(browser, 'GET', '/ext/bank', key, device='never-signed-in-01')
        self.assertEqual((status, body.get('signIn')), (401, True))
        self.assertEqual(ext_call(browser, 'GET', '/ext/bank', key, device=None)[0], 401)
        self.assertEqual(ext_call(browser, 'POST', '/ext/bank/upsert', key, body={'entries': []}, origin='https://evil.test')[0], 403)
        for path in ('/ext/api/jobs', '/ext/onboarding/cover-letter', '/ext/applications/x/finish', '/ext/smart-fill/start/x', '/ext/', '/ext/bank/'):
            self.assertEqual(ext_call(browser, 'GET', path, key)[0], 404, path)
        self.assertEqual(ext_call(browser, 'POST', '/ext/smart-fill/start', key, body={'url': 'https://x.test'})[0], 403)  # admins only
        self.assertEqual(self.dashboard.seen, [])
        # Too many wrong keys from one address: that address is refused for a while.
        for _ in range(gw.IP_FAILS):
            ext_call(browser, 'GET', '/ext/bank', 'wrong-key')
        self.assertEqual(ext_call(browser, 'GET', '/ext/bank', key)[0], 429)

    def test_getting_started_comes_first_and_each_person_has_a_limit_a_minute(self):
        b, user = self.ask_for_access()
        self.approve(user['id'])
        user = self.people.by_id(user['id'])
        key = gw.extension_key(SECRET, user['id'], user['key_salt'])
        ext_sign_in(Browser(self.port), key, 'new@example.test', NEW_PASSWORD)
        status, body, _ = ext_call(Browser(self.port), 'GET', '/ext/bank', key)
        self.assertEqual((status, body['message']), (403, 'Finish Getting started on the website first.'))
        self.finish_start(user['id'])
        with unittest.mock.patch.object(gw, 'EXT_CALLS', 3):
            self.assertEqual([ext_call(Browser(self.port), 'GET', '/ext/spend', key)[0] for _ in range(4)], [200, 200, 200, 429])
            self.clock.t += 61
            self.assertEqual(ext_call(Browser(self.port), 'GET', '/ext/spend', key)[0], 200)

    def test_an_admin_chrome_can_start_the_server_filler_too(self):
        self.people.write('UPDATE users SET key_hash = ? WHERE id = ?', (gw.fingerprint('admin-copy-key'), self.admin_id))
        self.assertEqual(ext_sign_in(Browser(self.port), 'admin-copy-key', ADMIN_EMAIL, ADMIN_PASSWORD)[0], 200)
        self.dashboard.seen.clear()
        self.assertEqual(ext_call(Browser(self.port), 'POST', '/ext/smart-fill/start', 'admin-copy-key', body={'url': 'https://x.test'})[0], 200)
        self.assertEqual(ext_call(Browser(self.port), 'GET', '/ext/smart-fill/0123456789', 'admin-copy-key')[0], 200)
        self.assertEqual([s['path'] for s in self.dashboard.seen], ['/smart-fill/start', '/smart-fill/0123456789'])

    def test_searches_go_to_the_dashboard_as_the_person_without_the_key(self):
        user, key = self.ready_person()
        self.dashboard.seen.clear()
        status, body, headers = ext_call(Browser(self.port), 'GET', '/ext/crawl/plan', key)
        self.assertEqual((status, body), (200, {'user': user['id']}))
        self.assertEqual(headers.get('X-Smart-Filler-Latest'), gw.filler_manifest()['version'])
        seen = self.dashboard.seen[-1]
        sent = {k.lower(): v for k, v in seen['headers'].items()}
        self.assertEqual((seen['path'], sent['x-job-apply-user'], sent['x-job-apply-gateway']), ('/ext/crawl/plan', user['id'], SECRET))
        self.assertNotIn('x-job-apply-key', sent)  # the dashboard takes the person from the gateway only
        self.assertEqual(ext_call(Browser(self.port), 'POST', '/ext/crawl/jobs', key, body={'runId': 1, 'jobs': []})[0], 200)
        self.assertEqual(ext_call(Browser(self.port), 'GET', '/ext/crawl/other', key)[0], 404)

    def test_a_refused_request_body_never_becomes_the_next_request(self):
        """IIS reuses its connection to the gateway: a body left unread after a refusal must not be read as the start
        of the next request (it was, once: a 501 'Unsupported method')."""
        import socket
        body = b'{"email":"x@example.invalid","password":"x","device":"checkdevice01"}'
        first = (b'POST /ext/sign-in HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: https://evil.test\r\nContent-Type: application/json\r\n'
                 b'Content-Length: ' + str(len(body)).encode() + b'\r\n\r\n' + body)
        second = b'GET /gateway/login HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n'
        with socket.create_connection(('127.0.0.1', self.port), timeout=10) as s:
            s.sendall(first + second + b'GET /gateway/login HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')
            data = b''
            while chunk := s.recv(65536):
                data += chunk
        statuses = re.findall(rb'HTTP/1\.1 (\d{3}) ', data)
        self.assertEqual(statuses, [b'403', b'200', b'200'])  # the body was read and dropped; the next requests are themselves
        self.assertNotIn(b'501', data)

    def test_when_the_app_is_down_the_extension_gets_a_plain_answer(self):
        user, key = self.ready_person()
        self.gateway.server_port = 9  # nothing listens there
        status, body, _ = ext_call(Browser(self.port), 'GET', '/ext/bank', key)
        self.assertEqual((status, body['ok']), (502, False))
        self.assertIn('not running', body['message'])


class DownloadSmartFiller(Base):
    """docs/phase-2-extension.md, section 2: the page, and a zip made for each person."""

    def test_the_download_is_made_for_the_person_and_holds_only_the_extension(self):
        import io
        import zipfile
        b, user = self.ask_for_access()
        self.approve(user['id'])
        self.first_sign_in(b, 'new@example.test')
        # Before Getting started: the page says so, and there is no download yet.
        self.assertIn('Finish <a href="/gateway/start">Getting started</a> first', b.get('/gateway/extension')[1])
        self.assertEqual(b.get('/gateway/extension/download')[2].get('Location'), '/gateway/extension')
        self.finish_start(user['id'])
        b = Browser(self.port)
        self.sign_in(b, 'new@example.test', NEW_PASSWORD)
        status, text, headers = b.get('/gateway/extension')
        self.assertEqual(status, 200)
        self.assertIn('Download Smart Filler', text)
        self.assertIn('Developer mode', text)
        self.assertIn('img-src', headers.get('Content-Security-Policy', ''))
        self.assertIn('href="/gateway/extension">Smart Filler</a>', b.get('/gateway/account')[1])  # in the menu
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        conn.request('GET', '/gateway/extension/download', headers={'Cookie': '; '.join(f'{k}={v}' for k, v in b.cookies.items()),
                                                                   'X-Forwarded-For': b.ip, 'Accept': 'text/html'})
        res = conn.getresponse()
        data = res.read()
        conn.close()
        self.assertEqual((res.status, res.getheader('Content-Type'), res.getheader('Cache-Control')), (200, 'application/zip', 'no-store'))
        self.assertIn('smart-filler.zip', res.getheader('Content-Disposition'))
        names = zipfile.ZipFile(io.BytesIO(data)).namelist()
        self.assertTrue(all(n.startswith('smart-filler/') for n in names))
        for wanted in ('manifest.json', 'background.js', 'content.js', 'lib/connection.js', 'panel/panel.html', 'crawl/runner.js',
                       'crawl/finder/crawlers/linkedin.js', 'connection.json'):
            self.assertIn('smart-filler/' + wanted, names)
        self.assertFalse([n for n in names if 'test-harness' in n or n.endswith(('package.json', 'sync-finder.mjs', '.gitignore'))])
        connection = json.loads(zipfile.ZipFile(io.BytesIO(data)).read('smart-filler/connection.json'))
        key = gw.extension_key(SECRET, user['id'], self.people.by_id(user['id'])['key_salt'])
        self.assertEqual(connection, {'site': ORIGIN, 'server': ORIGIN + '/ext', 'key': key, 'for': 'New Person'})
        manifest = json.loads(zipfile.ZipFile(io.BytesIO(data)).read('smart-filler/manifest.json'))
        self.assertEqual((manifest['name'], 'chrome-extension://' + gw.extension_id_of(manifest['key'])), ('Smart Filler', EXT_ORIGIN))
        self.assertEqual(self.people.one("SELECT COUNT(*) AS n FROM user_activity WHERE user_id = ? AND action = 'extension.download'", (user['id'],))['n'], 1)
        self.assertNotIn(key, '\n'.join(self.logged))
        # Pictures: only names the page uses, and only files that exist.
        self.assertEqual(b.get('/gateway/extension/img/../gateway.png')[0], 404)
        self.assertEqual(b.get('/gateway/extension/img/no-such-step.png')[0], 404)

    def test_someone_signed_out_or_waiting_gets_no_download(self):
        self.assertEqual(Browser(self.port).get('/gateway/extension/download')[2].get('Location'), '/gateway/login?next=%2Fgateway%2Fextension%2Fdownload')
        b, user = self.ask_for_access()
        self.first_sign_in(b, 'new@example.test')
        self.assertEqual(b.get('/gateway/extension/download')[0], 404)  # pending: not approved yet


class KeysUploadsAndBilling(Base):

    def upload(self, browser, kind, name, data, path='/gateway/account/upload'):
        csrf = browser.csrf('/gateway/start' if path.startswith('/gateway/start') else '/gateway/account')
        boundary = 'testboundary123'
        body = (f'--{boundary}\r\nContent-Disposition: form-data; name="csrf"\r\n\r\n{csrf}\r\n'
                f'--{boundary}\r\nContent-Disposition: form-data; name="kind"\r\n\r\n{kind}\r\n'
                f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{name}"\r\nContent-Type: application/octet-stream\r\n\r\n').encode() \
            + data + f'\r\n--{boundary}--\r\n'.encode()
        return browser.request('POST', path, raw=body, content_type=f'multipart/form-data; boundary={boundary}')

    def approved_newcomer(self):
        b, user = self.ask_for_access()
        self.approve(user['id'])
        self.finish_start(user['id'])
        self.first_sign_in(b, 'new@example.test')
        return b, user, None

    def test_uploads_land_in_the_persons_folder_and_are_recorded(self):
        b, user, _ = self.approved_newcomer()
        status, text, _ = self.upload(b, 'resume_pdf', 'My Resume.pdf', b'%PDF-1.4 test resume')
        self.assertEqual(status, 200, text)
        path = os.path.join(self.dir, 'users', user['id'], 'private', 'resume-backup.pdf')
        self.assertEqual(open(path, 'rb').read(), b'%PDF-1.4 test resume')
        row = self.people.one("SELECT kind, file_name, size FROM user_files WHERE user_id = ? AND kind = 'resume_pdf'", (user['id'],))
        self.assertEqual(tuple(row), ('resume_pdf', 'My Resume.pdf', 20))
        self.assertEqual(self.upload(b, 'resume_pdf', 'fake.pdf', b'not a pdf')[0], 400)
        self.assertEqual(self.upload(b, 'template', '../../evil.docx', b'PK\x03\x04 test')[0], 200)
        self.assertTrue(os.path.isfile(os.path.join(self.dir, 'users', user['id'], 'private', 'Template.docx')))
        self.assertFalse(os.path.exists(os.path.join(self.dir, 'evil.docx')))

    def test_an_answer_bank_upload_fills_their_bank_but_never_their_name(self):
        b, user, _ = self.approved_newcomer()
        bank = {'entries': {'first_name': {'q': 'First name', 'answer': 'Someone Else'}, 'why': {'q': 'Why us?', 'answer': 'Because'}}}
        status, text, _ = self.upload(b, 'answer_bank', 'answer-bank.json', json.dumps(bank).encode())
        self.assertEqual(status, 200, text)
        rows = dict(tuple(r) for r in self.people.all('SELECT id, answer FROM answer_bank WHERE user_id = ?', (user['id'],)))
        self.assertEqual((rows['first_name'], rows['why']), ('New', 'Because'))
        self.assertEqual(self.people.one('SELECT COUNT(*) AS n FROM answer_bank WHERE user_id = ?', (self.admin_id,))['n'], 0)

    def test_the_admin_sets_limits_and_price_renames_and_marks_bills_paid(self):
        _, user = self.ask_for_access()
        a = self.approve(user['id'])
        page_text = a.get('/gateway/admin')[1]
        self.assertNotIn('name="tokens"', page_text)  # tokens are only shown
        self.assertIn('tokens', page_text)
        a.post('/gateway/admin/price', {'csrf': a.csrf('/gateway/admin'), 'id': user['id'], 'price': '1.5'})
        self.assertEqual(self.people.by_id(user['id'])['price_per_usd'], 1.5)
        a.post('/gateway/admin/rename', {'csrf': a.csrf('/gateway/admin'), 'id': user['id'], 'name': 'Renamed Person'})
        self.assertEqual(self.people.one("SELECT answer FROM answer_bank WHERE user_id = ? AND id = 'first_name'", (user['id'],))['answer'], 'Renamed')
        self.people.write("INSERT INTO billing (user_id, month, ai_calls, cost_usd, charge_usd) VALUES (?, '2026-11', 3, 1.0, 1.5)", (user['id'],))
        self.assertIn('$1.5000', a.get('/gateway/admin')[1])
        a.post('/gateway/admin/paid', {'csrf': a.csrf('/gateway/admin'), 'id': user['id'], 'month': '2026-11', 'paid': '1'})
        self.assertEqual(self.people.one('SELECT paid FROM billing WHERE user_id = ?', (user['id'],))['paid'], 1)

    def test_the_admin_adds_and_takes_back_wallet_credit_and_everyone_sees_whats_left(self):
        b, user = self.ask_for_access()
        a = self.approve(user['id'])
        self.assertEqual(self.people.wallet(user['id'])['left'], 0)
        add = lambda usd, action='add': a.post('/gateway/admin/credit', {'csrf': a.csrf('/gateway/admin'), 'id': user['id'], 'usd': usd, 'action': action})
        status, text, _ = add('10')
        self.assertEqual(status, 200, text)
        self.assertIn('Added $10.00. Wallet: $10.00 left.', text)
        add('2.5', 'remove')
        # Their AI use is charged at their price: $2 of cost at 1.5 is $3.
        self.people.write("UPDATE users SET price_per_usd = 1.5 WHERE id = ?", (user['id'],))
        self.people.write("INSERT INTO billing (user_id, month, ai_calls, cost_usd, charge_usd) VALUES (?, '2026-11', 4, 2.0, 3.0)", (user['id'],))
        self.assertEqual(self.people.wallet(user['id']), {'added': 7.5, 'charged': 3.0, 'left': 4.5})
        self.assertIn('$4.50 left', a.get('/gateway/admin')[1])
        self.first_sign_in(b, 'new@example.test')
        self.assertIn('$4.50 left', b.get('/gateway/account')[1])
        for bad in ('', 'abc', '0', '-5'):
            self.assertEqual(add(bad)[0], 400, bad)
        rows = self.people.all('SELECT amount_usd, by_user FROM wallet_credits WHERE user_id = ? ORDER BY id', (user['id'],))
        self.assertEqual([tuple(r) for r in rows], [(10.0, self.admin_id), (-2.5, self.admin_id)])
        # Only the admin can change a wallet.
        self.assertEqual(b.post('/gateway/admin/credit', {'csrf': b.csrf('/gateway/account'), 'id': user['id'], 'usd': '100', 'action': 'add'})[0], 404)
        self.assertEqual(self.people.wallet(user['id'])['left'], 4.5)


class GettingStartedAndMessages(Base):
    upload = KeysUploadsAndBilling.upload  # noqa: F821 (defined above)
    """docs/onboarding-and-messages.md."""

    def publish(self, *questions):
        for n, (text, kind, options, bank_ids) in enumerate(questions, start=1):
            self.people.write("INSERT INTO onboarding_questions (position, question, kind, options, bank_ids, required, help, published_at) VALUES (?, ?, ?, ?, ?, 1, '', 'x')",
                              (n, text, kind, json.dumps(options), json.dumps(bank_ids)))
        return [r['id'] for r in self.people.all('SELECT id FROM onboarding_questions ORDER BY position')]

    def newcomer(self):
        b, user = self.ask_for_access()
        self.approve(user['id'])
        self.first_sign_in(b, 'new@example.test')
        return b, user

    def answer(self, b, qid, values, go):
        form = [('csrf', b.csrf('/gateway/start')), ('question', str(qid)), ('go', str(go))] + [('answer', v) for v in values]
        return b.post('/gateway/start/answer', form)

    def test_the_standard_50_are_required_and_hold_back_even_people_who_finished_before(self):
        # Choices for State come from the admin's answer bank entry; sensitive ones offer the decline answer.
        self.people.write("""INSERT INTO answer_bank (user_id, id, q, answer, data, updated_at) VALUES (?, 'state', 'State', 'TX', ?, 'x')""",
                          (self.admin_id, json.dumps({'options': ['Select', 'Texas', 'Ohio']})))
        b, user = self.newcomer()
        self.finish_start(user['id'])  # done before the questions existed
        self.assertEqual(b.get('/api/jobs', accept='application/json')[0], 200)
        a = self.admin()
        status, text, _ = a.post('/gateway/admin/questions/standard', {'csrf': a.csrf('/gateway/admin/questions')})
        self.assertEqual(status, 200, text)
        questions = self.people.questions()
        self.assertEqual((len(questions), all(q['required'] for q in questions), all(q['published_at'] for q in questions)), (50, True, True))
        by_text = {q['question']: q for q in questions}
        self.assertEqual(by_text['State']['options'], ['Texas', 'Ohio'])
        self.assertEqual(by_text['Gender']['options'][-1], gw.DECLINE)
        self.assertEqual(by_text['Your time zone']['kind'], 'text')  # no choices in this bank: typed
        self.assertTrue(all(not set(q['bank_ids']) & set(gw.LOCKED_BANK) for q in questions))
        # They finished Getting started before: now the dashboard, their API calls and Smart Filler wait for the answers.
        self.assertEqual(b.get('/')[2].get('Location'), '/gateway/start')
        self.assertEqual(b.get('/api/jobs', accept='application/json')[0], 403)
        self.assertIn('Please answer 50 new questions', b.get('/gateway/start')[1])
        for n, q in enumerate(questions):
            value = q['options'][0] if q['kind'] == 'choice' else 'Yes' if q['kind'] == 'yes_no' else 'An answer'
            status, text, _ = self.answer(b, q['id'], [value], n + 1)
            self.assertEqual(status, 200, text)
            if n == 10:  # skipping ahead isn't possible: the dashboard stays closed until the last one
                self.assertEqual(b.get('/')[2].get('Location'), '/gateway/start')
        self.assertIn('All done', b.get('/gateway/start')[1])
        self.assertEqual(b.get('/api/jobs', accept='application/json')[0], 200)
        # Each answer filled every answer bank entry its question stands for.
        bank = {r['id']: r['answer'] for r in self.people.all('SELECT id, answer FROM answer_bank WHERE user_id = ?', (user['id'],))}
        self.assertEqual((bank['sponsorship'], bank['qmw3ow7slvwxn']), ('Yes', 'Yes'))
        self.assertEqual(bank['state'], 'Texas')
        # The admin is never held back.
        self.assertEqual(a.get('/api/jobs', accept='application/json')[0], 200)

    def draft(self, user_id, question_id, question, kind, answer, options=(), evidence='from the resume'):
        """What the server's resume reading leaves (onboarding.prefill_from_resume), made here: the stand-in server can't."""
        self.people.write("""INSERT INTO onboarding_drafts (user_id, question_id, question, kind, options, answer, evidence, made_at)
                             VALUES (?, ?, ?, ?, ?, ?, ?, 'x')""", (user_id, question_id, question, kind, json.dumps(list(options)), answer, evidence))

    def test_resume_first_then_check_what_it_found_then_only_the_rest(self):
        self.people.load_standard_questions()
        questions = self.people.questions()
        q = {x['question']: x for x in questions}
        b, user = self.newcomer()
        self.people.write("INSERT INTO wallet_credits (user_id, amount_usd, at, by_user) VALUES (?, 2, 'x', ?)", (user['id'], self.admin_id))
        self.assertIn('Your resume and cover letter', b.get('/gateway/start')[1])  # files first
        # The server reads the resume when the files are in (here: its drafts, made as it would).
        self.draft(user['id'], q['Your graduation year']['id'], 'Your graduation year', 'text', '2018', evidence='B.S. Computer Science, 2018')
        self.draft(user['id'], q['Did you graduate?']['id'], 'Did you graduate?', 'yes_no', 'Yes')
        self.draft(user['id'], q['City']['id'], 'City', 'text', 'Austin')
        self.draft(user['id'], None, 'How many years of experience do you have with Python?', 'text', '6')
        self.draft(user['id'], None, 'Have you used Kubernetes in production?', 'yes_no', 'Yes')
        self.dashboard.onboarding = {'ok': True, 'answers': 3, 'extra': 2}
        status, _, headers = self.finish_with(b, {'template': ('Resume.docx', MARKED_DOCX), 'cover_letter': ('Letter.docx', b'PK\x03\x04 letter')})
        self.assertEqual((status, headers.get('Location')), (303, '/gateway/start'))
        self.assertIn('/onboarding/prefill', [s['path'] for s in self.dashboard.seen])
        page_text = b.get('/gateway/start')[1]
        self.assertIn('I answered these from your resume. Please check them.', page_text)
        self.assertIn('B.S. Computer Science, 2018', page_text)
        self.assertIn('2 more about your skills', page_text)
        self.assertEqual(b.get('/api/jobs', accept='application/json')[0], 403)  # still not done
        # They fix the year, empty the city (asked later), keep one extra and drop the other.
        drafts = {d['question']: d['id'] for d in self.people.drafts(user['id'])}
        form = {'csrf': b.csrf('/gateway/start'), f'd{drafts["Your graduation year"]}': '2019', f'd{drafts["Did you graduate?"]}': 'Yes',
                f'd{drafts["City"]}': '', f'd{drafts["How many years of experience do you have with Python?"]}': '6',
                f'd{drafts["Have you used Kubernetes in production?"]}': ''}
        bad = dict(form, **{f'd{drafts["Did you graduate?"]}': 'Maybe'})
        self.assertEqual(b.post('/gateway/start/review', bad)[0], 400)  # nothing saved on a wrong choice
        self.assertEqual(self.people.answers(user['id']), {})
        status, text, _ = b.post('/gateway/start/review', form)
        self.assertEqual(status, 200, text)
        self.assertIn('Saved 3 answers from your resume', text)
        given = self.people.answers(user['id'])
        self.assertEqual((given[q['Your graduation year']['id']], given[q['Did you graduate?']['id']]), ('2019', 'Yes'))
        self.assertNotIn(q['City']['id'], given)
        bank = {r['id']: r['answer'] for r in self.people.all('SELECT id, answer FROM answer_bank WHERE user_id = ?', (user['id'],))}
        self.assertEqual(bank['std_grad_year'], '2019')
        self.assertIn('6', [v for k, v in bank.items() if k.startswith('resume_')])
        self.assertEqual(len([k for k in bank if k.startswith('resume_')]), 1)
        # Now only what's left: 48 of the 50, City among them (the first one open comes next).
        self.assertEqual(self.people.start_state(self.people.by_id(user['id'])), 'questions')
        self.assertIn('Your phone number', b.get('/gateway/start')[1])
        self.assertEqual(sum(1 for x in questions if x['id'] not in self.people.answers(user['id'])), 48)

    def test_someone_who_came_back_is_offered_to_have_the_resume_read_and_can_answer_by_hand(self):
        b, user = self.newcomer()
        self.finish_start(user['id'])
        self.people.load_standard_questions()
        self.assertIn('Let me read your resume first', b.get('/gateway/start')[1])
        # The AI can't (no credit): they're told why and answer by hand.
        self.dashboard.onboarding = {'ok': False, 'message': 'Your AI credit is used up.'}
        text = b.post('/gateway/start/read-resume', {'csrf': b.csrf('/gateway/start')})[1]
        self.assertIn('read your resume this time (Your AI credit is used up.)', text)
        self.assertIn('Question 1 of 50', b.get('/gateway/start')[1])
        # Or they choose to answer by hand.
        other, other_user = self.ask_for_access('Other Person', 'other@example.test')
        self.approve(other_user['id'])
        self.finish_start(other_user['id'])
        self.first_sign_in(other, 'other@example.test')
        status, _, headers = other.post('/gateway/start/skip-resume', {'csrf': other.csrf('/gateway/start')})
        self.assertEqual(headers.get('Location'), '/gateway/start')
        self.assertIn('Question 1 of 50', other.get('/gateway/start')[1])

    def setup_draft(self, user_id, **data):
        """What the server's setup leaves (onboarding.setup_from_resume), made here: the stand-in server can't."""
        base = {'skip_citizen_required': True, 'skip_clearance_required': True, 'home_location': 'Austin, TX', 'file_name': 'New_Person_Resume.docx',
                'standard_answers': 'Target salary: 120,000\nSponsorship: I don\'t need it.', 'title_include': ['software engineer', 'backend engineer'],
                'title_exclude': ['intern', 'director'], 'searches': [
                    {'label': 'backend engineer, remote (LinkedIn)', 'url': 'https://www.linkedin.com/jobs/search/?keywords=backend+engineer&f_WT=2'},
                    {'label': 'backend engineer, United States (Greenhouse)', 'url': 'https://my.greenhouse.io/jobs/search?query=backend+engineer'}],
                'experience': {'jobs': [{'title': 'Engineer', 'company': 'Acme', 'location': 'Austin, TX', 'from': '01/2020', 'current': True, 'description': 'Built things'}],
                               'education': [{'school': 'State U', 'degree': 'B.S.', 'field': 'CS', 'from': '2014', 'to': '2018'}], 'skills': ['python']}}
        base.update(data)
        self.people.write("INSERT INTO onboarding_setup (user_id, data, note, made_at) VALUES (?, ?, ?, 'x')", (user_id, json.dumps(base), base.pop('note', None)))

    def test_the_last_step_sets_up_the_job_search_and_never_overwrites_what_they_set(self):
        b, user = self.newcomer()
        self.with_files(user['id'])
        self.people.write("INSERT INTO onboarding (user_id, started_at, prefilled_at) VALUES (?, 'x', 'x')", (user['id'],))
        self.people.set_setting(user['id'], 'title_exclude', ['manager'])  # their own: kept
        self.setup_draft(user['id'])
        self.assertEqual(b.get('/api/jobs', accept='application/json')[0], 403)  # not done yet
        text = b.get('/gateway/start')[1]
        self.assertIn('I set these up for you from your resume and answers', text)
        self.assertIn('Target salary: 120,000', text)
        self.assertIn('value="manager"', text)                   # theirs shown, not the suggestion
        self.assertIn('(yours, kept)', text)
        form = {'csrf': b.csrf('/gateway/start'), 'keep_standard': '1', 'standard_answers': 'Target salary: 130,000',
                'title_include': 'software engineer, Backend Engineer', 'title_exclude': 'manager', 'skip_citizen_required': '1',
                'home_location': 'Austin, TX', 'file_name': 'New Person Resume', 'search_0': '1', 'keep_experience': '1'}
        status, _, headers = b.post('/gateway/start/setup', form)
        self.assertEqual((status, headers.get('Location')), (303, '/gateway/extension?welcome=1'))
        s = self.people.settings_of(user['id'])
        self.assertEqual((s['standard_answers'], s['title_include'], s['title_exclude']), ('Target salary: 130,000', ['software engineer', 'backend engineer'], ['manager']))
        self.assertEqual((s['skip_citizen_required'], s['skip_clearance_required'], s['home_location'], s['file_name']),
                         (True, False, 'Austin, TX', 'New_Person_Resume.docx'))
        searches = self.people.all('SELECT label, max_jobs FROM saved_searches WHERE user_id = ?', (user['id'],))
        self.assertEqual([tuple(r) for r in searches], [('backend engineer, remote (LinkedIn)', 50)])  # only the one kept
        path = os.path.join(self.dir, 'users', user['id'], 'private', 'experience.json')
        self.assertEqual(json.load(open(path, encoding='utf-8'))['jobs'][0]['company'], 'Acme')
        self.assertEqual(b.get('/api/jobs', accept='application/json')[0], 200)  # done
        self.assertEqual(s['eeo_fallbacks'], {})  # the form sent no choices

    def test_setup_saves_the_eeo_fallbacks_and_presets_no_for_veteran_and_disability(self):
        b, user = self.newcomer()
        self.with_files(user['id'])
        self.people.write("INSERT INTO onboarding (user_id, started_at, prefilled_at) VALUES (?, 'x', 'x')", (user['id'],))
        self.setup_draft(user['id'])
        text = b.get('/gateway/start')[1]
        self.assertIn("If a form won't let you decline", text)
        self.assertIn('name="eeo_veteran"><option value="">(none: leave it for me)</option><option selected>No</option>', text)
        self.assertIn('name="eeo_gender"><option value="">(none: leave it for me)</option><option>Woman</option>', text)
        form = {'csrf': b.csrf('/gateway/start'), 'title_include': '', 'title_exclude': '', 'eeo_gender': 'Woman', 'eeo_race': 'Asian',
                'eeo_veteran': 'No', 'eeo_disability': 'Yes', 'eeo_hispanic': 'Something else'}
        b.post('/gateway/start/setup', form)
        self.assertEqual(self.people.settings_of(user['id'])['eeo_fallbacks'],
                         {'gender': 'Woman', 'race': 'Asian', 'veteran': 'No', 'disability': 'Yes'})  # a choice not listed is dropped

    def test_someone_who_finished_before_gets_the_last_step_once_and_can_skip_it(self):
        b, user = self.newcomer()
        self.with_files(user['id'])
        self.people.write("INSERT INTO onboarding (user_id, started_at, completed_at, prefilled_at) VALUES (?, 'x', 'x', 'x')", (user['id'],))
        self.assertIn('One last step: your job search', b.get('/gateway/start')[1])
        self.assertEqual(b.get('/api/jobs', accept='application/json')[0], 403)
        # The setup runs on the server; the stand-in makes no draft and the page stays usable.
        self.dashboard.onboarding = {'ok': True, 'ai': False, 'note': 'Your AI credit is used up.'}
        self.assertEqual(b.post('/gateway/start/run-setup', {'csrf': b.csrf('/gateway/start')})[2].get('Location'), '/gateway/start')
        self.setup_draft(user['id'], note='Your AI credit is used up.', standard_answers='', searches=[], experience=None)
        text = b.get('/gateway/start')[1]
        self.assertIn('the AI this time (Your AI credit is used up.)', text)
        self.assertIn('No searches suggested', text)
        status, _, headers = b.post('/gateway/start/setup-skip', {'csrf': b.csrf('/gateway/start')})
        self.assertEqual(headers.get('Location'), '/gateway/start')  # they had finished before: no welcome page again
        self.assertEqual(b.get('/api/jobs', accept='application/json')[0], 200)
        self.assertEqual(self.people.settings_of(user['id']), {})  # skipping saves nothing

    def test_the_command_line_loads_the_same_50(self):
        self.assertEqual(self.people.load_standard_questions(), 50)
        self.assertEqual(self.people.load_standard_questions(), 50)  # again: replaced, not added
        self.assertEqual(len(self.people.questions()), 50)

    def test_nothing_opens_until_getting_started_is_done_and_the_admin_skips_it(self):
        b, user = self.newcomer()
        self.assertEqual(b.get('/')[2].get('Location'), '/gateway/start')
        self.assertEqual(b.get('/api/jobs', accept='application/json')[0], 403)
        self.assertEqual(self.dashboard.seen, [])
        a = self.admin()
        self.assertEqual(a.get('/api/jobs', accept='application/json')[0], 200)

    def test_questions_one_at_a_time_fill_every_bank_id_of_that_person_only(self):
        self.people.write("""INSERT INTO answer_bank (user_id, id, q, answer, data, updated_at) VALUES (?, 'veteran', 'Are you a veteran?', 'ADMIN-ONLY',
                             ?, 'x')""", (self.admin_id, json.dumps({'q': 'Are you a veteran?', 'answer': 'ADMIN-ONLY', 'aliases': ['veteran status'], 'hints': ['vet']})))
        q1, q2, q3 = self.publish(('Are you a veteran?', 'choice', ['Yes', 'No', "I don't wish to answer"], ['veteran', 'qvet2']),
                                  ('Which shifts?', 'multi', ['Day', 'Night'], ['shifts']),
                                  ('Anything the AI should know about how to answer for you?', 'long', [], []))
        self.people.write("INSERT INTO onboarding_questions (position, question, kind, options, bank_ids, required) VALUES (9, 'Draft only', 'text', '[]', '[]', 1)")
        b, user = self.newcomer()
        self.assertIn('Your resume and cover letter', b.get('/gateway/start')[1])  # files come first
        self.with_files(user['id'])
        text = b.get('/gateway/start')[1]
        self.assertIn('Question 1 of 3', text)
        self.assertNotIn('Draft only', text)
        self.assertEqual(self.answer(b, q1, [], 1)[0], 400)            # required
        self.assertEqual(self.answer(b, q1, ['Maybe'], 1)[0], 400)     # not a choice
        status, text, _ = self.answer(b, q1, ["I don't wish to answer"], 1)
        self.assertIn('Question 2 of 3', text)
        self.assertIn('Question 1 of 3', self.answer(b, q2, [], 0)[1])  # Back works without an answer
        self.answer(b, q2, ['Day', 'Night'], 2)
        status, _, headers = self.answer(b, q3, ['Keep it short.'], 3)
        self.assertEqual(headers.get('Location'), '/gateway/start')  # files were in: on to the last step (setup)
        self.assertIn('/onboarding/setup', [s['path'] for s in self.dashboard.seen])
        bank = {r['id']: (r['answer'], json.loads(r['data'])) for r in self.people.all('SELECT id, answer, data FROM answer_bank WHERE user_id = ?', (user['id'],))}
        self.assertEqual(bank['veteran'][0], "I don't wish to answer")
        self.assertEqual(bank['veteran'][1]['aliases'], ['veteran status'])  # matching hints from the admin's entry
        self.assertEqual(bank['qvet2'][0], "I don't wish to answer")
        self.assertEqual(bank['shifts'][0], 'Day; Night')
        self.assertEqual(self.people.one("SELECT answer FROM answer_bank WHERE user_id = ? AND id = 'veteran'", (self.admin_id,))['answer'], 'ADMIN-ONLY')
        with open(os.path.join(self.dir, 'users', user['id'], 'private', 'answer-style.md'), encoding='utf-8') as f:
            self.assertEqual(f.read().strip(), 'Keep it short.')

    def finish_with(self, b, files):
        """The one Getting started form: the chosen files (field name -> (file name, bytes)) and Save."""
        boundary = 'testboundary123'
        body = f'--{boundary}\r\nContent-Disposition: form-data; name="csrf"\r\n\r\n{b.csrf("/gateway/start")}\r\n'.encode()
        for field in ('source', 'template', 'resume_pdf', 'cover_letter'):
            name, data = files.get(field, ('', b''))  # a file input left empty still sends an empty part
            body += (f'--{boundary}\r\nContent-Disposition: form-data; name="{field}"; filename="{name}"\r\n'
                     'Content-Type: application/octet-stream\r\n\r\n').encode() + data + b'\r\n'
        body += f'--{boundary}--\r\n'.encode()
        return b.request('POST', '/gateway/start/finish', raw=body, content_type=f'multipart/form-data; boundary={boundary}')

    def test_resume_then_a_written_or_uploaded_cover_letter_then_the_dashboard(self):
        b, user = self.newcomer()
        self.assertIn('Your resume', b.get('/gateway/start')[1])  # no questions published: straight to the files
        self.assertIn('Choose your resume', self.finish_with(b, {})[1])
        # Resume chosen, no cover letter, empty wallet: the resume is kept, the page says why it stopped.
        self.dashboard.onboarding = {'ok': False, 'message': 'Your AI credit is used up. Ask the admin to add credit.'}
        status, text, _ = self.finish_with(b, {'template': ('Resume.docx', MARKED_DOCX)})
        self.assertEqual(status, 400)
        self.assertIn('AI credit is used up', text)
        self.assertIn('You can upload your own instead', text)
        self.assertTrue(self.people.has_file(user['id'], 'template'))
        self.assertFalse(self.people.has_file(user['id'], 'cover_letter'))
        # With credit, Save writes the letter from the resume and opens the Smart Filler page: the last step.
        self.dashboard.onboarding = {'ok': True, 'text': 'Dear Hiring Manager, hi'}
        status, _, headers = self.finish_with(b, {})
        self.assertEqual((status, headers.get('Location')), (303, '/gateway/start'))  # no questions here: the last step
        status, _, headers = b.post('/gateway/start/setup-skip', {'csrf': b.csrf('/gateway/start')})
        self.assertEqual((status, headers.get('Location')), (303, '/gateway/extension?welcome=1'))
        page_text = b.get('/gateway/extension?welcome=1')[1]
        self.assertIn('Getting started is done', page_text)
        self.assertIn('Download Smart Filler', page_text)
        self.assertIn("Smart Filler isn't in your Chrome yet", b.get('/gateway/extension')[1])
        asked = [s for s in self.dashboard.seen if s['path'] == '/onboarding/cover-letter'][-1]
        self.assertEqual((asked['headers'].get(gw.GATEWAY_HEADER), asked['headers'].get(gw.USER_HEADER)), (SECRET, user['id']))
        self.assertEqual(self.people.one('SELECT cover_letter_source FROM onboarding WHERE user_id = ?', (user['id'],))[0], 'generated')
        self.assertEqual(b.get('/api/jobs', accept='application/json')[0], 200)
        # Uploading their own later replaces it.
        self.upload(b, 'cover_letter', 'Mine.docx', b'PK\x03\x04 mine')
        self.assertEqual(self.people.one("SELECT file_name FROM user_files WHERE user_id = ? AND kind = 'cover_letter' AND replaced_at IS NULL", (user['id'],))[0], 'Mine.docx')

    def test_all_files_in_one_save_and_no_ai_when_a_letter_is_given(self):
        b, user = self.newcomer()
        status, _, headers = self.finish_with(b, {'template': ('Resume.docx', MARKED_DOCX), 'resume_pdf': ('Resume.pdf', b'%PDF-1.4 x'),
                                                  'cover_letter': ('Letter.docx', b'PK\x03\x04 letter')})
        self.assertEqual((status, headers.get('Location')), (303, '/gateway/start'))
        self.assertTrue(all(self.people.has_file(user['id'], k) for k in ('template', 'resume_pdf', 'cover_letter')))
        self.assertEqual(self.people.one('SELECT cover_letter_source FROM onboarding WHERE user_id = ?', (user['id'],))[0], 'uploaded')
        self.assertEqual([s for s in self.dashboard.seen if s['path'] == '/onboarding/cover-letter'], [])

    def test_only_required_questions_must_be_answered_and_the_rest_can_be_skipped(self):
        q1, q2, q3 = self.publish(('Phone?', 'text', [], ['phone']), ('Hobbies?', 'text', [], ['hobbies']), ('Pets?', 'text', [], ['pets']))
        self.people.write('UPDATE onboarding_questions SET required = 0 WHERE id IN (?, ?)', (q2, q3))
        b, user = self.newcomer()
        self.assertEqual(self.answer(b, q1, [], 1)[0], 400)  # required
        text = self.answer(b, q1, ['555 0100'], 1)[1]
        self.assertIn('Question 2 of 3', text)
        self.assertIn('Skip the optional questions', text)
        text = self.answer(b, q2, [], 3)[1]                   # Skip
        self.assertIn('Your resume', text)
        self.assertEqual(self.people.start_state(user), 'files')

    def test_the_admin_builds_edits_orders_and_publishes_the_questions(self):
        a = self.admin()
        csrf = lambda: a.csrf('/gateway/admin/questions')
        self.dashboard.onboarding = {'ok': True, 'count': 2}
        status, text, _ = a.post('/gateway/admin/questions/build', {'csrf': csrf()})
        self.assertIn('Built 2 questions as a draft', text)
        self.assertEqual([s['headers'].get(gw.USER_HEADER) for s in self.dashboard.seen if s['path'] == '/onboarding/build-questions'], [self.admin_id])
        for text_ in ('First?', 'Second?'):
            a.post('/gateway/admin/questions/save', {'csrf': csrf(), 'id': 'new', 'question': text_, 'kind': 'text', 'required': '1'})
        self.assertEqual(a.post('/gateway/admin/questions/save', {'csrf': csrf(), 'id': 'new', 'question': 'Pick', 'kind': 'choice', 'options': ''})[0], 400)
        first, second = [r['id'] for r in self.people.all('SELECT id FROM onboarding_questions ORDER BY position')]
        a.post('/gateway/admin/questions/move', {'csrf': csrf(), 'id': str(second), 'step': '-1'})
        self.assertEqual([r['question'] for r in self.people.all('SELECT question FROM onboarding_questions ORDER BY position')], ['Second?', 'First?'])
        a.post('/gateway/admin/questions/save', {'csrf': csrf(), 'id': str(first), 'question': 'First, reworded?', 'kind': 'yes_no'})
        self.assertIn('Draft: nobody is asked', a.get('/gateway/admin/questions')[1])
        b, user = self.newcomer()
        self.with_files(user['id'])
        self.assertIn('One last step', b.get('/gateway/start')[1])  # drafts are not asked
        a.post('/gateway/admin/questions/publish', {'csrf': csrf()})
        self.assertIn('Question 1 of 2', b.get('/gateway/start')[1])
        a.post('/gateway/admin/questions/delete', {'csrf': csrf(), 'id': str(second)})
        self.assertIn('Question 1 of 1', b.get('/gateway/start')[1])
        self.assertEqual(b.get('/gateway/admin/questions')[0], 404)
        self.assertEqual(b.post('/gateway/admin/questions/build', {'csrf': b.csrf('/gateway/start')})[0], 404)

    def test_the_upload_page_shows_how_to_mark_a_template_and_a_resume_without_marker_is_caught(self):
        b, user = self.newcomer()
        text = b.get('/gateway/start')[1]
        self.assertIn("What's a resume template?", text)
        self.assertIn('/gateway/extension/img/template-example.png', text)
        self.assertIn('/gateway/extension/sample-template.docx', text)
        self.assertEqual(b.get('/gateway/extension/img/template-example.png')[0], 200)
        status, _, headers = b.get('/gateway/extension/sample-template.docx')
        self.assertEqual((status, headers.get('Content-Disposition')), (200, 'attachment; filename="sample-resume-template.docx"'))
        self.assertTrue(gw.template_has_marker(os.path.join(gw.STATIC_DIR, 'sample-resume-template.docx')))
        # A plain resume: they're told it won't be tailored, and can upload a marked one...
        status, text, _ = self.finish_with(b, {'template': ('Resume.docx', PLAIN_DOCX), 'cover_letter': ('Letter.docx', MARKED_DOCX)})
        self.assertEqual(status, 200)
        self.assertIn('Your resume has no <code>{{JOB_DETAILS}}</code> yet', text)
        self.assertNotIn('/onboarding/prefill', [s['path'] for s in self.dashboard.seen])  # stopped here
        text = self.upload(b, 'template', 'Resume.docx', PLAIN_DOCX, path='/gateway/start/upload')[1]
        self.assertIn('That one has no {{JOB_DETAILS}} either.', text)
        text = self.upload(b, 'template', 'Resume.docx', MARKED_DOCX, path='/gateway/start/upload')[1]
        self.assertIn('Now press Save and continue.', text)
        # ...or go on without tailoring.
        other, other_user = self.ask_for_access('Other Person', 'other@example.test')
        self.approve(other_user['id'])
        self.first_sign_in(other, 'other@example.test')
        self.finish_with(other, {'template': ('Resume.docx', PLAIN_DOCX), 'cover_letter': ('Letter.docx', MARKED_DOCX)})
        status, _, headers = other.post('/gateway/start/finish', {'csrf': other.csrf('/gateway/start'), 'untailored': '1'})
        self.assertEqual(status, 303)
        self.assertNotEqual(self.people.start_state(self.people.by_id(other_user['id'])), 'files')

    def test_a_pdf_resume_is_read_checked_edited_shown_and_becomes_their_template(self):
        b, user = self.newcomer()
        self.assertIn('Your resume (PDF or Word)', b.get('/gateway/start')[1])
        status, _, headers = self.finish_with(b, {'source': ('My Resume.pdf', b'%PDF-1.4 resume'), 'cover_letter': ('Letter.docx', MARKED_DOCX)})
        self.assertEqual((status, headers.get('Location')), (303, '/gateway/start'))
        self.assertTrue(self.people.has_file(user['id'], 'resume_pdf'))  # the PDF is their backup resume too
        asked = [s for s in self.dashboard.seen if s['path'] == '/onboarding/resume-read'][-1]
        self.assertEqual(json.loads(asked['body']), {'source': 'pdf'})
        # The server read it into fields (made here as it would).
        fields = {'name': 'New Person', 'phone': '(555) 010-0100', 'email': 'new@example.test', 'location': 'Austin, TX', 'linkedin': '', 'website': '',
                  'github': '', 'summary': 'Engineer.', 'jobs': [{'company': 'Acme', 'title': 'Engineer', 'location': 'Austin, TX', 'dates': '2020 to present',
                  'tools': 'Python', 'points': ['Built APIs.', 'Ran things.']}], 'skills': [{'category': 'Languages', 'items': 'Python, SQL'}],
                  'education': ['B.S. CS, 2018'], 'sections': [{'heading': 'Certifications', 'lines': ['AWS, 2022']}]}
        self.people.write("INSERT INTO onboarding_resume (user_id, data, source, made_at) VALUES (?, ?, 'pdf', 'x')", (user['id'], json.dumps(fields)))
        text = b.get('/gateway/start')[1]
        self.assertIn('I read your resume. Please check it.', text)
        self.assertIn('value="Acme"', text)
        self.assertIn('Languages: Python, SQL', text)
        self.assertIn('Add a job', text)
        # They edit: fix a point, add a job, drop nothing else.
        form = {'csrf': b.csrf('/gateway/start'), 'name': 'New Person', 'phone': '(555) 010-0100', 'email': 'new@example.test', 'location': 'Austin, TX',
                'summary': 'Engineer who builds APIs.', 'j0_company': 'Acme', 'j0_title': 'Engineer', 'j0_location': 'Austin, TX', 'j0_dates': '2020 to present',
                'j0_tools': 'Python', 'j0_points': '• Built APIs.\n- Ran the on-call rota.\n', 'j1_company': 'Beta', 'j1_title': 'Intern', 'j1_dates': '2019',
                'skills': 'Languages: Python, SQL\nDocker', 'education': 'B.S. CS, 2018', 'sections': 'Certifications\nAWS, 2022'}
        status, _, headers = b.post('/gateway/start/resume-build', form)
        self.assertEqual((status, headers.get('Location')), (303, '/gateway/start'))
        sent = json.loads([s for s in self.dashboard.seen if s['path'] == '/onboarding/resume-build'][-1]['body'])
        self.assertEqual([j['company'] for j in sent['jobs']], ['Acme', 'Beta'])
        self.assertEqual(sent['jobs'][0]['points'], ['Built APIs.', 'Ran the on-call rota.'])
        self.assertEqual(sent['skills'], [{'category': 'Languages', 'items': 'Python, SQL'}, {'category': 'Skills', 'items': 'Docker'}])
        self.assertEqual(sent['sections'], [{'heading': 'Certifications', 'lines': ['AWS, 2022']}])
        # The server built it and its picture (made here as it would): the preview, then Use it.
        private = os.path.join(self.dir, 'users', user['id'], 'private')
        with open(os.path.join(private, 'template-built.docx'), 'wb') as f:
            f.write(MARKED_DOCX)
        with open(os.path.join(private, 'template-built.png'), 'wb') as f:
            f.write(b'\x89PNG preview')
        self.people.write("UPDATE onboarding_resume SET status = 'built', built_at = '2026-11-16T10:00' WHERE user_id = ?", (user['id'],))
        text = b.get('/gateway/start')[1]
        self.assertIn('This is your resume as companies will get it', text)
        self.assertEqual(b.get('/gateway/start/preview.png')[0], 200)
        self.assertIn('I read your resume. Please check it.', (b.post('/gateway/start/resume-again', {'csrf': b.csrf('/gateway/start')}), b.get('/gateway/start')[1])[1])
        self.people.write("UPDATE onboarding_resume SET status = 'built' WHERE user_id = ?", (user['id'],))
        status, _, headers = b.post('/gateway/start/resume-use', {'csrf': b.csrf('/gateway/start')})
        self.assertEqual(status, 303)
        self.assertTrue(self.people.has_file(user['id'], 'template'))
        self.assertTrue(gw.template_has_marker(os.path.join(private, 'Template.docx')))
        self.assertIsNone(self.people.resume_draft(user['id']))  # used
        self.assertNotEqual(self.people.start_state(self.people.by_id(user['id'])), 'files')

    def test_a_word_resume_with_the_markers_is_the_template_and_one_without_is_read(self):
        b, user = self.newcomer()
        self.finish_with(b, {'source': ('Resume.docx', MARKED_DOCX), 'cover_letter': ('Letter.docx', MARKED_DOCX)})
        self.assertTrue(self.people.has_file(user['id'], 'template'))
        self.assertNotIn('/onboarding/resume-read', [s['path'] for s in self.dashboard.seen])
        other, other_user = self.ask_for_access('Other Person', 'other@example.test')
        self.approve(other_user['id'])
        self.first_sign_in(other, 'other@example.test')
        self.finish_with(other, {'source': ('Resume.docx', PLAIN_DOCX), 'cover_letter': ('Letter.docx', MARKED_DOCX)})
        self.assertFalse(self.people.has_file(other_user['id'], 'template'))
        self.assertTrue(os.path.isfile(os.path.join(self.dir, 'users', other_user['id'], 'private', 'resume-source.docx')))
        self.assertEqual(json.loads([s for s in self.dashboard.seen if s['path'] == '/onboarding/resume-read'][-1]['body']), {'source': 'docx'})
        # Something that is neither.
        text = self.finish_with(other, {'source': ('Resume.txt', b'plain text')})[1]
        self.assertIn('Your resume must be a PDF or a Word (.docx) file.', text)
        # When the server can't read it, they're told and can upload a template instead.
        self.dashboard.onboarding = {'ok': False, 'message': 'Your AI credit is used up.'}
        text = self.finish_with(other, {'source': ('Resume.pdf', b'%PDF-1.4 x')})[1]
        self.assertIn('read your resume (Your AI credit is used up.)', text)

    def test_the_admin_messages_page_opens_the_newest_unread_conversation_with_its_reply_box(self):
        b, user = self.newcomer()
        self.finish_start(user['id'])
        b.post('/gateway/messages/send', {'csrf': b.csrf('/gateway/messages'), 'type': 'question', 'body': 'How do I start?'})
        a = self.admin()
        text = a.get('/gateway/admin/messages')[1]  # nothing clicked
        self.assertIn('Conversation with New Person', text)
        self.assertIn('How do I start?', text)
        self.assertIn('action="/gateway/admin/messages/reply"', text)
        self.assertIn('Open and reply', text)
        status, text, _ = a.post('/gateway/admin/messages/reply', {'csrf': a.csrf('/gateway/admin/messages'), 'id': user['id'], 'body': 'Upload your resume first.'})
        self.assertEqual(status, 200, text)
        self.assertIn('Reply sent.', text)
        self.assertIn('Upload your resume first.', b.get('/gateway/messages')[1])

    def test_messages_each_person_sees_their_own_and_the_admin_sees_and_answers_all(self):
        b, user = self.newcomer()
        send = lambda kind, body: b.post('/gateway/messages/send', {'csrf': b.csrf('/gateway/messages'), 'type': kind, 'body': body})
        self.assertEqual(send('issue', '  ')[0], 400)
        status, text, _ = send('issue', 'The <script>filler</script> stopped.')
        self.assertIn('&lt;script&gt;filler&lt;/script&gt;', text)
        send('billing', 'How much do I owe?')
        a = self.admin()
        self.assertIn('Messages (2)', a.get('/gateway/admin')[1])
        listed = a.get('/gateway/admin/messages')[1]
        self.assertIn('2 new', listed)
        self.assertIn('Issue, Billing', listed)
        self.assertNotIn('2 new', a.get('/gateway/admin/messages?type=feature')[1].split('<table>')[1].split('</table>')[0].replace('No messages.', ''))
        opened = a.get(f'/gateway/admin/messages?person={user["id"]}')[1]
        self.assertIn('How much do I owe?', opened)
        self.assertNotIn('Messages (2)', a.get('/gateway/admin')[1])  # read now
        a.post('/gateway/admin/messages/reply', {'csrf': a.csrf('/gateway/admin/messages'), 'id': user['id'], 'body': 'Nothing yet.'})
        self.assertIn('Messages (1)', b.get('/gateway/account')[1])
        mine = b.get('/gateway/messages')[1]
        self.assertIn('Nothing yet.', mine)
        self.assertIn('The &lt;script&gt;', mine)
        a.post('/gateway/admin/messages/status', {'csrf': a.csrf('/gateway/admin/messages'), 'id': user['id'], 'status': 'done'})
        self.assertIn('Open again', a.get(f'/gateway/admin/messages?person={user["id"]}')[1])
        self.assertNotIn('New Person', a.get('/gateway/admin/messages?status=open')[1].split('<table>')[1])
        send('question', 'One more thing')
        self.assertEqual(self.people.one("SELECT MIN(status) AS s FROM messages WHERE user_id = ?", (user['id'],))['s'], 'open')
        # Someone else sees none of it.
        other_id = self.people.request('Other Person', 'other@example.test', NEW_PASSWORD)
        self.people.decide(other_id, self.admin_id, True)
        o = Browser(self.port)
        self.sign_in(o, 'other@example.test', NEW_PASSWORD)
        self.assertNotIn('How much do I owe?', o.get('/gateway/messages')[1])
        self.assertEqual(o.post('/gateway/admin/messages/reply', {'csrf': o.csrf('/gateway/messages'), 'id': user['id'], 'body': 'x'})[0], 404)


class Proxy(Base):
    def test_requests_reach_the_dashboard_as_that_person_with_the_gateway_secret_and_no_browser_cookies(self):
        a = self.admin()
        status, text, headers = a.request('POST', '/api/status', raw=b'{"url":"x"}', content_type='application/json', accept='application/json')
        self.assertEqual(status, 200)
        seen = self.dashboard.seen[-1]
        self.assertEqual(seen['headers'][gw.GATEWAY_HEADER], SECRET)
        self.assertEqual(seen['headers'][gw.USER_HEADER], self.admin_id)
        self.assertNotIn('Cookie', seen['headers'])
        self.assertNotIn('ja_dash_1', headers.get('Set-Cookie', ''))
        self.assertEqual(a.get('/open?t=1&sig=x')[0], 404)  # the launcher's own link is never passed on

    def test_signed_out_requests_never_reach_the_dashboard(self):
        b = Browser(self.port)
        self.assertEqual(b.get('/')[2].get('Location'), '/gateway/login')
        self.assertEqual(b.get('/api/jobs', accept='application/json')[0], 401)
        self.assertEqual(self.dashboard.seen, [])


class ShapeAndCommands(unittest.TestCase):
    def test_the_gateway_pages_are_under_gateway_whatever_the_capitals_and_old_addresses_lead_there(self):
        self.assertEqual(gw.gateway_path('/gateway/admin'), '/gateway/admin')
        self.assertEqual(gw.gateway_path('/Gateway/Admin'), '/gateway/admin')
        self.assertEqual(gw.gateway_path('/_gw/login'), '/gateway/login')
        self.assertEqual(gw.gateway_path('/Gateway'), '/gateway/account')
        self.assertEqual(gw.gateway_path('/api/jobs'), '/api/jobs')
        self.assertEqual(gw.gateway_path('/gatewayish'), '/gatewayish')

    def test_behind_iis_the_port_comes_from_iis_and_addresses_lose_their_port(self):
        self.assertEqual(gw.listen_address(None, {'ASPNETCORE_PORT': '23456'}), '127.0.0.1:23456')
        self.assertEqual(gw.listen_address(None, {}), '127.0.0.1:8470')
        self.assertEqual(gw.listen_address('127.0.0.1:9000', {'ASPNETCORE_PORT': '23456'}), '127.0.0.1:9000')
        self.assertEqual(gw.address_only(' 203.0.113.5:51234'), '203.0.113.5')
        self.assertEqual(gw.address_only('203.0.113.5'), '203.0.113.5')
        self.assertEqual(gw.address_only('[2001:db8::1]:51234'), '2001:db8::1')
        self.assertEqual(gw.address_only('2001:db8::1'), '2001:db8::1')

    def test_a_one_person_database_is_refused(self):
        d = tempfile.mkdtemp()
        try:
            path = os.path.join(d, 'jobs.db')
            c = sqlite3.connect(path)
            c.execute('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
            c.commit()
            c.close()
            with self.assertRaises(Exception) as e:
                gw.People(path)
            self.assertIn('one-person shape', str(e.exception))
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_the_gateway_secret_is_made_once(self):
        d = tempfile.mkdtemp()
        try:
            path = os.path.join(d, 'gateway-secret')
            first = gw.load_gateway_secret(path)
            self.assertEqual(gw.load_gateway_secret(path), first)
            self.assertGreaterEqual(len(first), 40)
        finally:
            shutil.rmtree(d, ignore_errors=True)


if __name__ == '__main__':
    unittest.main()
