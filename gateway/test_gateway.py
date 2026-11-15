"""Run from the project folder: python -m unittest gateway.test_gateway (test users, temp files and stand-in dashboards only)."""
import base64
import http.client
import json
import os
import re
import shutil
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlencode

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    from gateway import gateway as gw  # run from the project folder
except ImportError:
    import gateway as gw  # run from gateway/

ORIGIN = 'https://jobs.test'
PASSWORD_A = 'alice-test-password-1'
PASSWORD_B = 'bob-test-password-22'


class FakeDashboard:
    """Stands in for one person's dashboard: records what reached it and tries to set a cookie of its own."""

    def __init__(self, name):
        self.seen = []
        dash = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def answer(self):
                length = int(self.headers.get('Content-Length') or 0)
                body = self.rfile.read(length).decode() if length else ''
                dash.seen.append({'method': self.command, 'path': self.path, 'headers': dict(self.headers), 'body': body})
                data = json.dumps({'dashboard': name}).encode()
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
        self.now = 1_800_000_000.0

    def __call__(self):
        return self.now


class GatewayTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.users = gw.Users(os.path.join(self.dir, 'users.json'))
        self.a, self.b = FakeDashboard('alice'), FakeDashboard('bob')
        self.secret_a = self.users.add('alice', PASSWORD_A, self.a.port, 'key-a')
        self.secret_b = self.users.add('bob', PASSWORD_B, self.b.port, 'key-b')
        self.clock = Clock()
        self.logs = []
        self.gateway = gw.Gateway(self.users, ORIGIN, clock=self.clock, log=self.logs.append)
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), self.gateway.handler())
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.port = self.server.server_address[1]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.a.close()
        self.b.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def request(self, method, path, headers=None, body=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        conn.request(method, path, body=body, headers=headers or {})
        res = conn.getresponse()
        data = res.read()
        conn.close()
        return res, data

    def code(self, secret, offset=0):
        return gw.totp(secret, int(self.clock.now // 30) + offset)

    def login(self, name, password, code, ip='203.0.113.5', csrf=True, origin=ORIGIN):
        res, page = self.request('GET', '/_gw/login')
        login_cookie = res.getheader('Set-Cookie').split(';')[0]
        token = re.search(r'name="csrf" value="([^"]+)"', page.decode()).group(1)
        form = {'name': name, 'password': password, 'code': code, **({'csrf': token} if csrf else {})}
        headers = {'Content-Type': 'application/x-www-form-urlencoded', 'Cookie': login_cookie, 'X-Forwarded-For': ip}
        if origin:
            headers['Origin'] = origin
        res, body = self.request('POST', '/_gw/login', headers, urlencode(form))
        cookie = next((c.split(';')[0] for k, c in res.getheaders() if k == 'Set-Cookie' and c.startswith(gw.SESSION_COOKIE + '=')), None)
        return res, body.decode(), cookie

    def signed_in(self, name='alice'):
        password, secret = (PASSWORD_A, self.secret_a) if name == 'alice' else (PASSWORD_B, self.secret_b)
        self.clock.now += 30  # a fresh code: each one works once
        res, _, cookie = self.login(name, password, self.code(secret))
        self.assertEqual(res.status, 303)
        return cookie

    # ---------- signing in ----------

    def test_the_right_password_and_code_reach_only_your_own_dashboard(self):
        res, _, cookie = self.login('alice', PASSWORD_A, self.code(self.secret_a))
        self.assertEqual((res.status, res.getheader('Location')), (303, '/'))
        set_cookie = [c for k, c in res.getheaders() if k == 'Set-Cookie' and c.startswith(gw.SESSION_COOKIE)][0]
        for flag in ('Secure', 'HttpOnly', 'SameSite=Lax', 'Path=/'):
            self.assertIn(flag, set_cookie)
        res, body = self.request('GET', '/api/summary?x=1', {'Cookie': f'{cookie}; other=1', 'X-Job-Apply-Key': 'forged',
                                                            'Origin': 'https://evil.example'})
        self.assertEqual((res.status, json.loads(body)), (200, {'dashboard': 'alice'}))
        self.assertIsNone(res.getheader('Set-Cookie'))  # the dashboard's own cookies never reach the browser
        self.assertEqual(res.getheader('X-Frame-Options'), 'DENY')
        self.assertIn('max-age', res.getheader('Strict-Transport-Security'))
        seen = self.a.seen[-1]
        self.assertEqual(seen['path'], '/api/summary?x=1')
        self.assertEqual(seen['headers']['X-Job-Apply-Key'], 'key-a')  # the gateway's, not the one the browser sent
        self.assertEqual(seen['headers']['Host'], f'127.0.0.1:{self.a.port}')
        for header in ('Cookie', 'Origin', 'X-Forwarded-For'):
            self.assertNotIn(header, seen['headers'])
        self.assertEqual(self.b.seen, [])

    def test_a_wrong_password_code_or_name_gets_the_same_answer(self):
        answers = [self.login('alice', 'wrong-password-123', self.code(self.secret_a)),
                   self.login('alice', PASSWORD_A, '000000' if self.code(self.secret_a) != '000000' else '111111'),
                   self.login('alice', PASSWORD_A, ''),
                   self.login('alice', PASSWORD_B, self.code(self.secret_b)),  # bob's password and code
                   self.login('nobody', PASSWORD_A, self.code(self.secret_a))]
        for res, body, cookie in answers:
            self.assertEqual(res.status, 401)
            self.assertIsNone(cookie)
            self.assertIn('That name, password or code is not right.', body)

    def test_five_wrong_tries_lock_the_name_for_fifteen_minutes(self):
        for _ in range(gw.MAX_FAILS):
            self.assertEqual(self.login('alice', 'wrong-password-123', '123456')[0].status, 401)
        res, body, _ = self.login('alice', PASSWORD_A, self.code(self.secret_a))
        self.assertEqual(res.status, 401)
        self.assertIn('locked', body)
        self.assertEqual(self.login('bob', PASSWORD_B, self.code(self.secret_b))[0].status, 303)  # others are not affected
        self.clock.now += gw.LOCK_SECONDS + 1
        self.assertEqual(self.login('alice', PASSWORD_A, self.code(self.secret_a))[0].status, 303)

    def test_one_address_trying_many_names_is_stopped(self):
        for i in range(gw.IP_FAILS):
            self.login(f'guess{i}', 'wrong-password-123', '123456', ip='198.51.100.9')
        res, body, _ = self.login('alice', PASSWORD_A, self.code(self.secret_a), ip='198.51.100.9')
        self.assertIn('Too many tries', body)
        self.assertEqual(self.login('alice', PASSWORD_A, self.code(self.secret_a), ip='198.51.100.10')[0].status, 303)

    def test_a_code_works_once(self):
        code = self.code(self.secret_a)
        self.assertEqual(self.login('alice', PASSWORD_A, code)[0].status, 303)
        self.assertEqual(self.login('alice', PASSWORD_A, code)[0].status, 401)
        self.clock.now += 30
        self.assertEqual(self.login('alice', PASSWORD_A, self.code(self.secret_a))[0].status, 303)

    def test_the_sign_in_page_lets_the_browser_send_its_origin(self):
        res, _ = self.request('GET', '/_gw/login')
        self.assertEqual(res.getheader('Referrer-Policy'), 'same-origin')  # no-referrer makes form posts say Origin: null

    def test_the_sign_in_form_needs_its_own_token_and_this_site_as_origin(self):
        self.assertEqual(self.login('alice', PASSWORD_A, self.code(self.secret_a), csrf=False)[0].status, 403)
        self.assertEqual(self.login('alice', PASSWORD_A, self.code(self.secret_a), origin='https://evil.example')[0].status, 403)
        self.assertEqual(self.login('alice', PASSWORD_A, self.code(self.secret_a), origin=None)[0].status, 403)

    # ---------- staying signed in ----------

    def test_signed_out_requests_go_to_the_sign_in_page(self):
        res, _ = self.request('GET', '/', {'Accept': 'text/html'})
        self.assertEqual((res.status, res.getheader('Location')), (303, '/_gw/login'))
        res, body = self.request('GET', '/api/summary')
        self.assertEqual(res.status, 401)
        res, _ = self.request('GET', '/api/summary', {'Cookie': f'{gw.SESSION_COOKIE}=made-up'})
        self.assertEqual(res.status, 401)
        self.assertEqual(self.a.seen + self.b.seen, [])

    def test_sessions_end_when_idle_and_after_a_week(self):
        cookie = self.signed_in()
        self.clock.now += gw.IDLE_SECONDS - 60
        self.assertEqual(self.request('GET', '/api/summary', {'Cookie': cookie})[0].status, 200)
        self.clock.now += gw.IDLE_SECONDS + 1
        self.assertEqual(self.request('GET', '/api/summary', {'Cookie': cookie})[0].status, 401)
        cookie = self.signed_in()
        for _ in range(int(gw.SESSION_SECONDS / (gw.IDLE_SECONDS - 60)) + 1):
            self.clock.now += gw.IDLE_SECONDS - 60
            last = self.request('GET', '/api/summary', {'Cookie': cookie})[0].status
        self.assertEqual(last, 401)

    def test_signing_out_and_a_new_password_end_the_session(self):
        cookie = self.signed_in()
        self.assertEqual(self.request('POST', '/_gw/logout', {'Cookie': cookie, 'Origin': ORIGIN})[0].status, 303)
        self.assertEqual(self.request('GET', '/api/summary', {'Cookie': cookie})[0].status, 401)
        cookie = self.signed_in()
        self.users.change('alice', lambda u: {**u, 'password': gw.hash_password('a-brand-new-password'), 'version': u['version'] + 1})
        self.assertEqual(self.request('GET', '/api/summary', {'Cookie': cookie})[0].status, 401)
        cookie = self.signed_in('bob')
        self.users.change('bob', lambda u: None)
        self.assertEqual(self.request('GET', '/api/summary', {'Cookie': cookie})[0].status, 401)

    # ---------- what gets through ----------

    def test_changes_need_this_site_as_origin(self):
        cookie = self.signed_in()
        post = lambda headers: self.request('POST', '/api/status', {'Cookie': cookie, 'Content-Type': 'application/json', **headers}, '{"url":"u"}')[0].status
        self.assertEqual(post({}), 403)
        self.assertEqual(post({'Origin': 'https://evil.example'}), 403)
        self.assertEqual(post({'Origin': 'https://jobs.test.evil.example'}), 403)
        self.assertEqual(post({'Referer': 'https://evil.example/jobs.test'}), 403)
        self.assertEqual(len(self.a.seen), 0)
        self.assertEqual(post({'Origin': ORIGIN}), 200)
        self.assertEqual(post({'Referer': ORIGIN + '/'}), 200)
        self.assertEqual(self.a.seen[0]['body'], '{"url":"u"}')
        self.assertNotIn('Origin', self.a.seen[0]['headers'])

    def test_each_person_reaches_only_their_own_dashboard(self):
        alice, bob = self.signed_in('alice'), self.signed_in('bob')
        self.assertEqual(json.loads(self.request('GET', '/api/jobs', {'Cookie': bob})[1]), {'dashboard': 'bob'})
        self.assertEqual(json.loads(self.request('GET', '/api/jobs', {'Cookie': alice})[1]), {'dashboard': 'alice'})
        self.assertEqual([s['headers']['X-Job-Apply-Key'] for s in self.b.seen], ['key-b'])
        self.assertEqual([s['headers']['X-Job-Apply-Key'] for s in self.a.seen], ['key-a'])
        # Neither the dashboard's one-time link nor another address can be reached through the gateway.
        self.assertEqual(self.request('GET', '/open?t=1&sig=x', {'Cookie': alice})[0].status, 404)
        self.assertEqual(self.request('GET', f'http://127.0.0.1:{self.b.port}/api/jobs', {'Cookie': alice})[0].status, 400)
        self.request('GET', '//evil.example/x', {'Cookie': alice})  # read as a path on alice's own dashboard
        self.assertTrue(self.a.seen[-1]['path'].startswith('/evil.example'))
        self.assertEqual(len(self.b.seen), 1)

    def test_a_stopped_dashboard_says_so(self):
        cookie = self.signed_in()
        self.a.close()
        res, body = self.request('GET', '/', {'Cookie': cookie})
        self.assertEqual(res.status, 502)
        self.assertIn(b'not running', body)

    # ---------- what is stored and logged ----------

    def test_passwords_are_stored_hashed_and_never_logged(self):
        self.signed_in()
        self.login('alice', 'wrong-password-123', '123456')
        with open(self.users.path, encoding='utf-8') as f:
            stored = f.read()
        self.assertNotIn(PASSWORD_A, stored)
        self.assertTrue(json.loads(stored)['users']['alice']['password'].startswith('scrypt$'))
        log = '\n'.join(self.logs)
        for secret in (PASSWORD_A, 'wrong-password-123', 'key-a', self.secret_a, '123456'):
            self.assertNotIn(secret, log)
        self.assertIn('signed in: alice', log)
        self.assertIn('sign-in refused for alice', log)

    def test_password_and_code_helpers(self):
        stored = gw.hash_password('correct horse battery')
        self.assertTrue(gw.check_password('correct horse battery', stored))
        self.assertFalse(gw.check_password('correct horse batterz', stored))
        self.assertFalse(gw.check_password('x', 'not-a-hash'))
        rfc_secret = base64.b32encode(b'12345678901234567890').decode()  # RFC 6238's test key: 94287082 at 59 s
        self.assertEqual(gw.totp(rfc_secret, 59 // 30), '287082')
        self.assertEqual(gw.totp_step(rfc_secret, '287 082', 59, 0), 1)
        self.assertIsNone(gw.totp_step(rfc_secret, '287082', 59, 1))  # already used
        self.assertIsNone(gw.totp_step(rfc_secret, '287082', 59 + 90, 0))  # too old

    def test_the_user_list_folder_is_given_to_administrators(self):
        folder = os.path.join(self.dir, 'locked')
        os.makedirs(folder)
        planted = os.path.join(folder, 'users.json.tmp')
        open(planted, 'w').close()
        users = gw.Users(os.path.join(folder, 'users.json'))
        users.add('carol', 'carol-test-password', 5090, 'k')
        self.assertTrue(os.path.exists(os.path.join(folder, 'users.json')))
        self.assertEqual([f for f in os.listdir(folder) if f.endswith('.tmp') and f != 'users.json.tmp'], [])
        if sys.platform == 'win32':
            import subprocess
            for path in (folder, os.path.join(folder, 'users.json'), planted):
                acl = subprocess.run(['icacls', path], capture_output=True, text=True).stdout
                self.assertNotIn('BUILTIN\\Users', acl)
                self.assertNotIn('CREATOR OWNER', acl)
                owner = subprocess.run(['powershell', '-NoProfile', '-Command', f"(Get-Acl -LiteralPath '{path}').Owner"],
                                       capture_output=True, text=True).stdout.strip()
                # A planted file is handed to Administrators; files the gateway makes later belong to the account running it.
                me = subprocess.run(['whoami'], capture_output=True, text=True).stdout.strip().lower()
                self.assertTrue(owner.endswith('Administrators') or (path != planted and owner.lower() == me), owner)
        else:
            self.assertEqual(os.stat(folder).st_mode & 0o077, 0)

    def test_new_users_are_checked(self):
        with self.assertRaisesRegex(ValueError, 'at least'):
            self.users.add('carol', 'short', 5090, 'k')
        with self.assertRaisesRegex(ValueError, 'already belongs'):
            self.users.add('carol', 'carol-test-password', self.a.port, 'k')
        with self.assertRaisesRegex(ValueError, 'access key'):
            self.users.add('carol', 'carol-test-password', 5090, '')
        with self.assertRaisesRegex(ValueError, 'lower-case'):
            self.users.add('Carol Smith', 'carol-test-password', 5090, 'k')

    def test_it_refuses_to_listen_beyond_this_machine(self):
        with self.assertRaises(SystemExit):
            gw.serve(self.gateway, '0.0.0.0:8470')
        with self.assertRaises(SystemExit):
            gw.main(['--users', self.users.path, 'serve', '--public-origin', 'http://jobs.test'])


if __name__ == '__main__':
    unittest.main()
