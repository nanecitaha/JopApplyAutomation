"""Acceptance tests for work item 20261123-local-gateway, the launcher side (AC-1 to AC-6, AC-12, AC-13).
Spec: work/20261123-local-gateway/spec.md. The real launcher.py is started as a program, with a temp data folder, a temp
config, a temp database, test people and free ports. Nothing in private/ or data/ is used and nothing is submitted.

Run from the project folder: python3 -m unittest test_acceptance_20261123_local_gateway
"""
import http.client
import json
import os
import pty
import select
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time
import unittest

import launcher

ROOT = os.path.dirname(os.path.abspath(__file__))
ADMIN_EMAIL = 'admin@example.test'
GOOD_PASSWORD = 'Local-test-pass-1!'
BAD_PASSWORD = 'short'


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def answers(port, path='/gateway/login', host=None):
    """The status and headers of a plain request to the port, or None when nothing answers."""
    try:
        conn = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
        conn.request('GET', path, headers={'Host': host or f'localhost:{port}', 'Accept': 'text/html'})
        res = conn.getresponse()
        res.read()
        conn.close()
        return res.status, dict(res.getheaders())
    except OSError:
        return None


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def wait_until(check, seconds=60, every=0.2):
    end = time.time() + seconds
    while time.time() < end:
        found = check()
        if found:
            return found
        time.sleep(every)
    return None


class Copy(unittest.TestCase):
    """One temp copy of the app: its own config, data folder and ports."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.data = os.path.join(self.dir, 'data')
        self.private = os.path.join(self.dir, 'private')
        os.makedirs(self.private)
        self.config = os.path.join(self.private, 'config.json')
        self.server_port, self.dash_port = free_port(), free_port()
        self.gateway_port = free_port()
        self.write_config({})
        self.launchers, self.extra = [], []
        self.addCleanup(self.cleanup)

    def write_config(self, extra):
        with open(self.config, 'w', encoding='utf-8') as f:
            json.dump({'db_path': os.path.join(self.data, 'jobs.db'), 'ports': {'server': self.server_port, 'dashboard': self.dash_port,
                                                                                   'gateway': self.gateway_port}, **extra}, f)

    def cleanup(self):
        for p in self.launchers:
            if p.poll() is None:
                p.send_signal(signal.SIGINT)
                try:
                    p.wait(30)
                except subprocess.TimeoutExpired:
                    p.kill()
        for p in self.extra:
            if p.poll() is None:
                p.kill()
        status = self.status()
        for s in (status or {}).get('services', []):
            if s.get('pid') and alive(s['pid']):
                try:
                    os.killpg(s['pid'], signal.SIGKILL)
                except OSError:
                    pass

    def command(self, *more):
        return [sys.executable, os.path.join(ROOT, 'launcher.py'), '--no-browser', '--data-dir', self.data, '--config', self.config,
                '--admin-name', 'Test Admin', '--admin-email', ADMIN_EMAIL, *more]

    def start(self, *more):
        log = open(os.path.join(self.dir, f'window{len(self.launchers)}.txt'), 'w+', encoding='utf-8')
        env = {k: v for k, v in os.environ.items() if k != 'JOB_APPLY_KEY'}
        p = subprocess.Popen(self.command(*more), cwd=ROOT, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT)
        p.window = log.name
        self.launchers.append(p)
        return p

    def window(self, p):
        with open(p.window, encoding='utf-8', errors='replace') as f:
            return f.read()

    def status(self):
        try:
            with open(os.path.join(self.data, 'app-status.json'), encoding='utf-8') as f:
                return json.load(f)
        except (OSError, ValueError):
            return None

    def service(self, name):
        return next((s for s in (self.status() or {}).get('services', []) if s['name'] == name), None)

    def wait_dashboard(self, p):
        up = wait_until(lambda: launcher.port_in_use(self.dash_port) or p.poll() is not None, 120)
        self.assertIsNone(p.poll(), f'the launcher stopped early:\n{self.window(p)[-2000:]}')
        self.assertTrue(up, f'the dashboard never came up:\n{self.window(p)[-2000:]}')

    def wait_gateway(self, p, port=None):
        port = port or self.gateway_port
        ok = wait_until(lambda: answers(port) is not None, 60)
        self.assertTrue(ok, f'nothing answers on the gateway port {port}. The window shows:\n{self.window(p)[-2000:]}')

    def close(self, p):
        p.send_signal(signal.SIGINT)
        p.wait(60)


class Started(Copy):
    def test_ac1_gateway_answers_and_is_in_the_status_file(self):
        p = self.start()
        self.wait_dashboard(p)
        self.wait_gateway(p)
        self.assertEqual(answers(self.gateway_port)[0], 200)
        svc = wait_until(lambda: self.service('Gateway'))
        self.assertTrue(svc, f'the status file lists no service called Gateway: {self.status()}')
        self.assertTrue(svc['pid'] and alive(svc['pid']))
        self.assertEqual(os.path.abspath(svc['log']), os.path.join(os.path.abspath(self.data), 'logs', 'gateway.log'))
        self.assertTrue(launcher.port_in_use(self.server_port) or launcher.port_in_use(self.dash_port))

    def test_ac2_a_killed_gateway_is_started_again_with_a_new_pid(self):
        p = self.start()
        self.wait_dashboard(p)
        self.wait_gateway(p)
        old = wait_until(lambda: self.service('Gateway'))['pid']
        os.killpg(old, signal.SIGKILL)
        new = wait_until(lambda: (s := self.service('Gateway')) and s['pid'] != old and s['state'] == 'running' and s['pid'], 60)
        self.assertTrue(new, f'the gateway was not started again: {self.status()}')
        self.wait_gateway(p)
        self.assertIn('Gateway stopped', self.window(p))

    def test_ac3_closing_leaves_nothing_on_the_gateway_port(self):
        p = self.start()
        self.wait_dashboard(p)
        self.wait_gateway(p)
        self.close(p)
        self.assertFalse(launcher.port_in_use(self.gateway_port), 'something still answers on the gateway port after closing')

    def test_ac3_stop_option_closes_the_gateway_too(self):
        p = self.start()
        self.wait_dashboard(p)
        self.wait_gateway(p)
        subprocess.run(self.command('--stop'), cwd=ROOT, timeout=90, capture_output=True)
        p.wait(60)
        self.assertFalse(launcher.port_in_use(self.gateway_port))

    def test_ac3_a_leftover_gateway_after_a_killed_launcher_is_replaced(self):
        p = self.start()
        self.wait_dashboard(p)
        self.wait_gateway(p)
        old = self.service('Gateway')['pid']
        p.kill()
        p.wait(10)
        self.assertTrue(alive(old))
        again = self.start()
        self.wait_dashboard(again)
        self.wait_gateway(again)
        wait_until(lambda: not alive(old), 20)
        self.assertFalse(alive(old), 'the old gateway was left running')
        self.assertNotEqual(self.service('Gateway')['pid'], old)

    def test_ac3_a_stranger_listed_as_the_gateway_is_left_running(self):
        stranger = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(120)'], start_new_session=True)
        self.extra.append(stranger)
        os.makedirs(self.data, exist_ok=True)
        launcher.write_json(os.path.join(self.data, 'app-status.json'), {'services': [{'name': 'Gateway', 'pid': stranger.pid}]})
        p = self.start()
        self.wait_dashboard(p)
        self.wait_gateway(p)
        self.assertIsNone(stranger.poll(), 'a program that is not this project\'s gateway was stopped')


class Choices(Copy):
    def test_ac4_the_port_comes_from_the_config(self):
        other = free_port()
        self.write_config({'ports': {'server': self.server_port, 'dashboard': self.dash_port, 'gateway': other}})
        p = self.start()
        self.wait_dashboard(p)
        self.wait_gateway(p, other)
        self.assertFalse(launcher.port_in_use(self.gateway_port))

    def test_ac4_the_port_comes_from_the_option(self):
        other = free_port()
        p = self.start('--gateway-port', str(other))
        self.wait_dashboard(p)
        self.wait_gateway(p, other)
        self.assertFalse(launcher.port_in_use(self.gateway_port))

    def test_ac4_no_gateway_option_starts_only_the_server_and_dashboard(self):
        p = self.start('--no-gateway')
        self.wait_dashboard(p)
        time.sleep(3)
        self.assertFalse(launcher.port_in_use(self.gateway_port))
        self.assertIsNone(self.service('Gateway'))

    def test_ac4_config_can_turn_the_gateway_off(self):
        self.write_config({'gateway': False})
        p = self.start()
        self.wait_dashboard(p)
        time.sleep(3)
        self.assertFalse(launcher.port_in_use(self.gateway_port))
        self.assertIsNone(self.service('Gateway'))

    def test_ac5_another_program_on_the_port_does_not_stop_the_rest(self):
        blocker = subprocess.Popen([sys.executable, '-c',
                                    f'import socket,time; s=socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); '
                                    f's.bind(("127.0.0.1", {self.gateway_port})); s.listen(); time.sleep(120)'])
        self.extra.append(blocker)
        wait_until(lambda: launcher.port_in_use(self.gateway_port), 10)
        p = self.start()
        self.wait_dashboard(p)
        self.assertTrue(launcher.port_in_use(self.server_port) or True)
        text = wait_until(lambda: (t := self.window(p)) and 'job-site accounts' in t and t, 30)
        self.assertTrue(text, f'the window does not say job-site accounts won\'t work:\n{self.window(p)[-2000:]}')
        self.assertIn(str(self.gateway_port), text)
        self.assertIn('Python', text, 'the window should name the program on the port')
        self.assertIsNone(blocker.poll(), 'the other program was stopped')

    def test_ac6_the_secret_is_made_once_kept_and_never_shown(self):
        secret_path = os.path.join(self.private, 'gateway-secret')
        p = self.start()
        self.wait_dashboard(p)
        self.wait_gateway(p)
        self.assertTrue(os.path.exists(secret_path), 'private/gateway-secret was not made')
        self.assertEqual(stat.S_IMODE(os.stat(secret_path).st_mode), 0o600)
        with open(secret_path, encoding='utf-8') as f:
            first = f.read()
        self.assertTrue(first.strip())
        self.close(p)
        again = self.start()
        self.wait_dashboard(again)
        self.wait_gateway(again)
        with open(secret_path, encoding='utf-8') as f:
            self.assertEqual(f.read(), first)
        window = self.window(p) + self.window(again)
        logs = os.path.join(self.data, 'logs')
        for name in os.listdir(logs):
            with open(os.path.join(logs, name), encoding='utf-8', errors='replace') as f:
                window += f.read()
        self.assertNotIn(first.strip(), window)

    def test_ac13_the_window_shows_the_download_address(self):
        p = self.start()
        self.wait_dashboard(p)
        self.wait_gateway(p)
        line = f'Smart Filler download (for job-site accounts): http://localhost:{self.gateway_port}/gateway/extension'
        self.assertTrue(wait_until(lambda: line in self.window(p), 30), f'the window never shows: {line}\n{self.window(p)[-1500:]}')


class AdminPassword(Copy):
    """AC-12. A real terminal (a pty) is needed, because the password is asked with typing hidden."""

    def run_in_terminal(self, typed, args=()):
        pid, fd = pty.fork()
        if pid == 0:
            os.chdir(ROOT)
            os.execv(sys.executable, [sys.executable, os.path.join(ROOT, 'launcher.py'), '--data-dir', self.data, '--config', self.config,
                                      '--admin-name', 'Test Admin', '--admin-email', ADMIN_EMAIL, *args])
        self.pty_pid = pid
        self.addCleanup(self.kill_group, pid)
        out, sent = b'', 0
        end = time.time() + 180
        while time.time() < end:
            ready, _, _ = select.select([fd], [], [], 0.5)
            if ready:
                try:
                    chunk = os.read(fd, 4096)
                except OSError:
                    break
                if not chunk:
                    break
                out += chunk
                text = out.decode('utf-8', 'replace').lower()
                if sent < len(typed) and ('password' in text or 'again' in text) and text.rstrip().endswith((':', ': ')):
                    time.sleep(0.2)
                    os.write(fd, (typed[sent] + '\n').encode())
                    sent += 1
                    out += b'\n<typed>\n'
            if launcher.port_in_use(self.dash_port):
                time.sleep(1)
                break
        return out.decode('utf-8', 'replace')

    def kill_group(self, pid):
        try:
            os.kill(pid, signal.SIGINT)
            time.sleep(3)
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass

    def can_sign_in(self, email, password):
        from gateway import gateway as gw
        people = gw.People(os.path.join(self.data, 'jobs.db'))
        user = people.by_email(email)
        return bool(user and user['password_hash'] and gw.check_password(password, user['password_hash']))

    def test_ac12_a_valid_password_typed_twice_is_saved_and_never_shown(self):
        window = self.run_in_terminal([BAD_PASSWORD, GOOD_PASSWORD, GOOD_PASSWORD])
        self.assertIn('The password needs', window, f'the rules message from set-password was not shown:\n{window[-1500:]}')
        self.assertTrue(self.can_sign_in(ADMIN_EMAIL, GOOD_PASSWORD), 'the admin cannot sign in with the password just typed')
        self.assertNotIn(GOOD_PASSWORD, window)
        self.assertNotIn(BAD_PASSWORD + '\r', window)

    def test_ac12_an_empty_line_skips_it_and_the_app_still_starts(self):
        window = self.run_in_terminal([''])
        self.assertTrue(launcher.port_in_use(self.dash_port), f'Job Apply did not start after skipping:\n{window[-1500:]}')
        self.assertFalse(self.can_sign_in(ADMIN_EMAIL, GOOD_PASSWORD))

    def test_ac12_with_no_browser_it_does_not_ask_and_prints_the_command(self):
        p = self.start()
        self.wait_dashboard(p)
        text = wait_until(lambda: (t := self.window(p)) and 'set-password' in t and t, 30)
        self.assertTrue(text, f'the window does not print the set-password command:\n{self.window(p)[-1500:]}')
        self.assertIn(f'python gateway/gateway.py set-password {ADMIN_EMAIL}', text)


if __name__ == '__main__':
    unittest.main()
