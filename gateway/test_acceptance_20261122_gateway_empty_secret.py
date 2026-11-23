"""Acceptance tests for work item 20261122-gateway-empty-secret (work/20261122-gateway-empty-secret/spec.md).

An empty or blank private/gateway-secret file stopped the gateway from starting: load_gateway_secret went round in
circles until Python stopped it with a RecursionError. These tests use temp folders only; nothing in private/ or data/
is read or written. The real-world check starts the real gateway and the real dashboard on 127.0.0.1.

Run from the project folder: python3 -m unittest gateway.test_acceptance_20261122_gateway_empty_secret
(The file name uses underscores instead of the id's dashes, so unittest can import and discover it.)
"""
import http.client
import json
import os
import re
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from urllib.parse import urlencode

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    from gateway import gateway as gw  # run from the project folder
except ImportError:
    import gateway as gw  # run from gateway/

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Shaped like a secret the gateway writes itself: secrets.token_urlsafe(32) and a newline.
EXISTING_SECRET = 'q3J8vXb0Zk2mN4pR7sT1uW5yA9cE6gH3jL0nP2rS4tV'

# The reproduction from work/20261122-gateway-empty-secret/intent.md, word for word (run from the repo root).
REPRODUCTION = """
import sys; sys.path.insert(0, 'gateway')
import gateway
try:
    print('secret:', bool(gateway.load_gateway_secret(sys.argv[1])))
except RecursionError as e:
    print('RecursionError:', e)
"""

ORIGIN = 'https://jobs.test'
ADMIN_EMAIL = 'admin@example.test'
ADMIN_PASSWORD = 'admin-test-password-1'


def empty_file(path, mode=0o644):
    """What `: > gateway-secret` leaves: an empty file, mode 644 with the usual umask (022)."""
    open(path, 'w').close()
    os.chmod(path, mode)


def mode_of(path):
    return stat.S_IMODE(os.stat(path).st_mode)


def file_bytes(path):
    with open(path, 'rb') as f:
        return f.read()


class TempFolder(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.path = os.path.join(self.dir, 'gateway-secret')

    def load(self, path=None):
        """load_gateway_secret, with its endless loop on a blank file reported as a plain failure."""
        try:
            return gw.load_gateway_secret(path or self.path)
        except RecursionError:
            looped = True
        if looped:
            self.fail('load_gateway_secret went round in circles on a blank gateway-secret file (RecursionError), '
                      'so the gateway could not start')


class AC1EmptyFileGetsASecret(TempFolder):
    def test_ac1_the_reproduction_prints_secret_true_and_the_file_then_holds_a_secret(self):
        """The bug exactly as intent.md describes it: an empty gateway-secret, then the reproduction script."""
        empty_file(self.path)
        run = subprocess.run([sys.executable, '-c', REPRODUCTION, self.path], cwd=ROOT, capture_output=True, text=True, timeout=120)
        self.assertEqual(run.stdout.strip(), 'secret: True', f'stdout: {run.stdout!r}\nstderr: {run.stderr[-2000:]}')
        with open(self.path, encoding='utf-8') as f:
            self.assertTrue(f.read().strip(), 'the gateway-secret file is still empty after the gateway loaded it')

    def test_ac1_an_empty_or_blank_file_gets_a_new_secret_and_the_file_holds_that_secret(self):
        for blank in ('', '\n', '  \n\t\n'):
            with self.subTest(file_text=blank):
                with open(self.path, 'w', encoding='utf-8') as f:
                    f.write(blank)
                os.chmod(self.path, 0o644)
                secret = self.load()
                self.assertIsInstance(secret, str)
                self.assertTrue(secret.strip(), 'no secret came back')
                self.assertGreaterEqual(len(secret), 40, 'the new secret is shorter than the ones the gateway makes')
                with open(self.path, encoding='utf-8') as f:
                    self.assertEqual(f.read().strip(), secret, 'the file does not hold the secret that was returned')
                os.remove(self.path)

    def test_ac1_real_gateway_starts_on_an_empty_secret_file_and_the_dashboard_accepts_it(self):
        """The spec's real-world check: the real gateway (gateway.py serve) and the real dashboard (finder ui), both
        pointed at a temp config folder whose gateway-secret is empty. The gateway must start, and a request signed in
        through it must be accepted by the dashboard, which reads the same file."""
        result = RealGatewayAndDashboard(self, self.dir).run()
        self.assertEqual(result['status'], 200,
                         f'the dashboard did not accept the request the gateway sent it: {result["status"]} {result["body"][:300]}')
        self.assertIn('runs', json.loads(result['body']), 'that answer is not the dashboard summary')
        with open(self.path, encoding='utf-8') as f:
            self.assertTrue(f.read().strip(), 'the gateway-secret file is still empty after the gateway started')


class AC2ExistingSecretIsKept(TempFolder):
    def test_ac2_a_file_that_holds_a_secret_is_returned_and_left_unchanged(self):
        with open(self.path, 'w', encoding='utf-8') as f:
            f.write(EXISTING_SECRET + '\n')
        os.chmod(self.path, 0o600)
        before = file_bytes(self.path)
        before_stat = os.stat(self.path)
        self.assertEqual(self.load(), EXISTING_SECRET)
        self.assertEqual(file_bytes(self.path), before, 'the existing secret file was rewritten')
        after_stat = os.stat(self.path)
        self.assertEqual(stat.S_IMODE(after_stat.st_mode), stat.S_IMODE(before_stat.st_mode), 'the file mode changed')
        self.assertEqual(after_stat.st_mtime_ns, before_stat.st_mtime_ns, 'the existing secret file was written to')

    def test_ac2_the_secret_written_into_a_once_empty_file_is_kept_on_every_later_start(self):
        empty_file(self.path)
        first = self.load()
        kept = file_bytes(self.path)
        kept_mtime = os.stat(self.path).st_mtime_ns
        for _ in range(3):
            self.assertEqual(self.load(), first, 'a later start replaced the secret')
        self.assertEqual(file_bytes(self.path), kept, 'a later start rewrote the secret file')
        self.assertEqual(os.stat(self.path).st_mtime_ns, kept_mtime, 'a later start wrote to the secret file')


class AC3ModeIs600(TempFolder):
    def test_ac3_after_an_empty_file_gets_its_secret_the_file_mode_is_600(self):
        empty_file(self.path, 0o644)  # as `: > gateway-secret` leaves it with the usual umask
        self.load()
        self.assertEqual(oct(mode_of(self.path)), oct(0o600), 'the gateway-secret file is readable by other accounts')

    def test_ac3_the_reproduction_leaves_the_file_at_mode_600(self):
        empty_file(self.path, 0o644)
        run = subprocess.run([sys.executable, '-c', REPRODUCTION, self.path], cwd=ROOT, capture_output=True, text=True, timeout=120)
        self.assertEqual(run.stdout.strip(), 'secret: True', f'stdout: {run.stdout!r}\nstderr: {run.stderr[-2000:]}')
        self.assertEqual(oct(mode_of(self.path)), oct(0o600), 'the gateway-secret file is readable by other accounts')


class TwoGatewaysAtOnce(TempFolder):
    """The intent's constraint: two gateways starting at once must still end up with the same secret."""

    def test_two_gateways_starting_at_once_end_up_with_the_same_secret(self):
        # Another gateway has just made the file with the exclusive create (empty, mode 600) and writes its secret into
        # it a moment later. This gateway, starting at the same time, must take that secret, not replace it.
        other_secret = 'Zx7Kq2Lm9Np4Rs1Tv6Wy3Ab8Cd5Ef0Gh2Jk4Mn6Pq8St'
        fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        os.close(fd)
        os.chmod(self.path, 0o600)

        def other_gateway_writes():
            time.sleep(0.2)
            with open(self.path, 'w', encoding='utf-8') as f:
                f.write(other_secret + '\n')

        other = threading.Thread(target=other_gateway_writes)
        other.start()
        try:
            secret = self.load()
        finally:
            other.join()
        self.assertEqual(secret, other_secret, 'this gateway did not take the secret the other gateway wrote')
        self.assertEqual(file_bytes(self.path), (other_secret + '\n').encode(),
                         "the other gateway's secret in the file was replaced, so the two gateways disagree")


# ---------- the real gateway and the real dashboard, for the real-world check ----------

def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


class RealGatewayAndDashboard:
    """Starts `node finder/src/cli.js ui` and `python3 gateway/gateway.py serve` on 127.0.0.1, both using a config
    folder in a temp folder (its own database, access key and gateway-secret), signs the admin in through the gateway
    and asks the dashboard for its summary through it. Both are stopped at the end."""

    def __init__(self, test, folder, secret_text=''):
        self.test, self.dir = test, folder
        self.secret_path = os.path.join(folder, 'gateway-secret')
        with open(self.secret_path, 'w', encoding='utf-8') as f:
            f.write(secret_text)
        os.chmod(self.secret_path, 0o644)
        self.db = os.path.join(folder, 'jobs.db')
        self.config = os.path.join(folder, 'config.json')
        self.processes = []

    def setup_files(self):
        people = gw.People(self.db)  # the app's own schema, the multi-person shape
        people.write("""INSERT INTO users (id, name, email, role, status, password_hash, created_at, folder)
                        VALUES ('00000000-0000-4000-8000-0000000000a1', 'Test Admin', ?, 'admin', 'approved', ?, 'x', '.')""",
                     (ADMIN_EMAIL, gw.hash_password(ADMIN_PASSWORD)))
        people.conn.close()
        self.server_port = free_port()  # nothing listens there: the app's server isn't needed for this check
        with open(self.config, 'w', encoding='utf-8') as f:
            json.dump({'db_path': self.db, 'ports': {'server': self.server_port}}, f)
        self.finder_config = os.path.join(self.dir, 'finder-config.json')
        with open(self.finder_config, 'w', encoding='utf-8') as f:
            json.dump({'masterResume': os.path.join(self.dir, 'Template.docx'),
                       'keywordPrompt': os.path.join(ROOT, 'prompts', 'jd-keyword-extraction-prompt.md'),
                       'bigTechFile': os.path.join(ROOT, 'finder', 'bigTech.json'),
                       'outputDir': os.path.join(self.dir, 'applications'), 'dbPath': self.db,
                       'crawl': {'profileDir': os.path.join(self.dir, 'chrome-profile'), 'maxJobs': 1, 'maxScrolls': 1,
                                 'minDelayMs': 1, 'maxDelayMs': 1}}, f)
        self.env = {k: v for k, v in os.environ.items() if k not in ('JOB_APPLY_KEY', 'JOB_APPLY_GATEWAY_SECRET', 'JOB_APPLY_USER')}
        self.env['JOB_APPLY_CONFIG'] = self.config

    def start(self, name, args):
        log = open(os.path.join(self.dir, f'{name}.log'), 'w+', encoding='utf-8')
        p = subprocess.Popen(args, cwd=ROOT, env=self.env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT)
        self.processes.append((p, log))
        return p, log

    @staticmethod
    def output(log):
        log.flush()
        with open(log.name, encoding='utf-8', errors='replace') as f:
            return f.read()

    def stop(self):
        for p, log in self.processes:
            if p.poll() is None:
                p.terminate()
                try:
                    p.wait(10)
                except subprocess.TimeoutExpired:
                    p.kill()
                    p.wait(10)
            log.close()

    def wait_for(self, what, p, log, ready, seconds=30):
        end = time.time() + seconds
        while time.time() < end:
            found = ready()
            if found:
                return found
            if p.poll() is not None:
                self.test.fail(f'{what} stopped (exit code {p.returncode}) instead of starting. Its output ends with:\n'
                               f'{self.output(log)[-2500:]}')
            time.sleep(0.1)
        self.test.fail(f'{what} did not start within {seconds} seconds. Its output:\n{self.output(log)[-2500:]}')

    def run(self):
        node = shutil.which('node')
        self.test.assertTrue(node, 'Node is needed for the dashboard (the project needs Node 22.13 or later)')
        self.setup_files()
        try:
            dash, dash_log = self.start('dashboard', [node, 'finder/src/cli.js', 'ui', '--port', '0', '--no-open',
                                                      '--config', self.finder_config, '--db', self.db])
            dash_port = int(self.wait_for('The dashboard', dash, dash_log,
                                          lambda: (m := re.search(r'Dashboard running at http://127\.0\.0\.1:(\d+)/', self.output(dash_log))) and m.group(1)))
            gw_port = free_port()
            gate, gate_log = self.start('gateway', [sys.executable, 'gateway/gateway.py', '--db', self.db, 'serve',
                                                    '--listen', f'127.0.0.1:{gw_port}', '--public-origin', ORIGIN,
                                                    '--dashboard-port', str(dash_port)])
            self.wait_for('The gateway', gate, gate_log, lambda: 'Job Apply gateway on' in self.output(gate_log) and listening(gw_port))
            browser = Browser(gw_port)
            _, page, _ = browser.request('GET', '/gateway/login')
            csrf = re.search(r'name="csrf" value="([^"]+)"', page)
            self.test.assertTrue(csrf, f'the gateway sign-in page has no form: {page[:300]}')
            status, text, headers = browser.request('POST', '/gateway/login', {'csrf': csrf.group(1), 'email': ADMIN_EMAIL, 'password': ADMIN_PASSWORD})
            self.test.assertEqual((status, headers.get('Location')), (303, '/'), f'signing in through the gateway failed: {text[:300]}')
            status, body, _ = browser.request('GET', '/api/summary', accept='application/json')
            return {'status': status, 'body': body}
        finally:
            self.stop()


def listening(port):
    try:
        with socket.create_connection(('127.0.0.1', port), timeout=1):
            return True
    except OSError:
        return False


class Browser:
    """Keeps the gateway's cookies like a browser does, and sends the page's own Origin on form posts."""

    def __init__(self, port):
        self.port, self.cookies = port, {}

    def request(self, method, path, form=None, accept='text/html'):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=30)
        headers = {'Accept': accept, 'X-Forwarded-For': '203.0.113.7', 'User-Agent': 'TestBrowser/1'}
        if self.cookies:
            headers['Cookie'] = '; '.join(f'{k}={v}' for k, v in self.cookies.items())
        body = None
        if form is not None:
            headers['Origin'] = ORIGIN
            headers['Content-Type'] = 'application/x-www-form-urlencoded'
            body = urlencode(form).encode()
        conn.request(method, path, body=body, headers=headers)
        res = conn.getresponse()
        text = res.read().decode('utf-8', 'replace')
        for k, v in res.getheaders():
            if k.lower() == 'set-cookie':
                name, _, rest = v.partition('=')
                if 'Max-Age=0' in v:
                    self.cookies.pop(name, None)
                else:
                    self.cookies[name] = rest.split(';')[0]
        conn.close()
        return res.status, text, dict(res.getheaders())


if __name__ == '__main__':
    unittest.main()
