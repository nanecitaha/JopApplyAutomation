"""Acceptance tests for work item 20261205-close-frees-ports (bug fix): Close Job Apply frees the ports even when the
launcher is gone. Spec: work/20261205-close-frees-ports/spec.md (AC-1 to AC-5; AC-6 is running the suites).

Run from the project folder: python3 -m unittest test_acceptance_20261205_close_frees_ports

Nothing is faked. Each test starts the real launcher.py as a program (real server, dashboard and gateway) with a temp
data folder, a temp config and spare ports, the way the intent's reproduction does: start Job Apply, kill the launcher
alone, then Close. Ports are checked with a real socket. Close is run the way "Close Job Apply.command" runs it:
`launcher.py --stop`, with this copy's --data-dir and --config (the config holds the spare ports).
Nothing in private/ or data/ is used, and a copy already running on the usual ports (5070, 4173, 8470) is never closed
by these tests: each test checks that it is still running afterwards.
Slow: each start takes several seconds.
"""
import http.client
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest

import launcher

ROOT = os.path.dirname(os.path.abspath(__file__))
START_SECONDS = 180  # the first start on a machine may still install Python packages
STALE_SECONDS = 15   # the dashboard treats the status file as stale after this (finder/src/ui.js STALE_AFTER_MS)
USUAL_PORTS = (5070, 4173, 8470)

# Listens on a port and ignores the polite stop (SIGTERM), like a stuck server.
STUBBORN_LISTENER = r'''
import signal, socket, sys, time
signal.signal(signal.SIGTERM, signal.SIG_IGN)
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", int(sys.argv[1])))
s.listen()
print("listening", flush=True)
time.sleep(600)
'''


def spare_ports(n):
    socks = [socket.socket() for _ in range(n)]
    try:
        for s in socks:
            s.bind(('127.0.0.1', 0))
        return [s.getsockname()[1] for s in socks]
    finally:
        for s in socks:
            s.close()


def taken(port):
    """True when something answers on the port: a real connection, as the next start of Job Apply would find it."""
    with socket.socket() as s:
        s.settimeout(0.5)
        return s.connect_ex(('127.0.0.1', port)) == 0


def listeners(port):
    """The process numbers listening on the port (macOS/Linux)."""
    try:
        out = subprocess.run(['lsof', '-t', f'-iTCP:{port}', '-sTCP:LISTEN'], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return []
    return [int(x) for x in out.split()]


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def wait_until(check, seconds, every=0.2):
    end = time.time() + seconds
    while time.time() < end:
        found = check()
        if found:
            return found
        time.sleep(every)
    return check()


@unittest.skipIf(launcher.WINDOWS, 'these start the macOS/Linux launcher and use lsof')
class Copy(unittest.TestCase):
    """One temp copy of the app: its own config, data folder and spare ports."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.data = os.path.join(self.dir, 'data')
        private = os.path.join(self.dir, 'private')
        os.makedirs(private)
        self.config = os.path.join(private, 'config.json')
        self.server_port, self.dash_port, self.gateway_port = spare_ports(3)
        self.ports = (self.server_port, self.dash_port, self.gateway_port)
        # The config a new install gets (config.example.json), with this copy's database and spare ports.
        with open(os.path.join(ROOT, 'config.example.json'), encoding='utf-8') as f:
            config = json.load(f)
        config.update({'db_path': os.path.join(self.data, 'jobs.db'), 'output_dir': os.path.join(self.data, 'resumes'),
                       'ports': {'server': self.server_port, 'dashboard': self.dash_port, 'gateway': self.gateway_port}})
        with open(self.config, 'w', encoding='utf-8') as f:
            json.dump(config, f)
        self.launchers, self.strays = [], []
        # Another copy of Job Apply (the owner's) may be running on the usual ports. Closing this copy must leave it alone.
        self.other_copy = {port: listeners(port) for port in USUAL_PORTS}
        self.addCleanup(self.cleanup)

    def cleanup(self):
        for p in self.launchers:
            if p.poll() is None:
                p.kill()
                p.wait(10)
        for p in self.strays:
            if p.poll() is None:
                p.kill()
                p.wait(10)
        status = self.status()
        for s in (status or {}).get('services', []):
            if s.get('pid') and alive(s['pid']):
                try:
                    os.killpg(s['pid'], signal.SIGKILL)
                except OSError:
                    pass
        for port in self.ports:  # whatever a failing test left on this copy's spare ports
            for pid in listeners(port):
                try:
                    os.kill(pid, signal.SIGKILL)
                except OSError:
                    pass

    def command(self, *more):
        return [sys.executable, os.path.join(ROOT, 'launcher.py'), '--no-browser', '--data-dir', self.data, '--config', self.config,
                '--admin-name', 'Test Admin', '--admin-email', 'admin@example.test', *more]

    def start(self):
        log = open(os.path.join(self.dir, f'window{len(self.launchers)}.txt'), 'w+', encoding='utf-8')
        self.addCleanup(log.close)
        env = {k: v for k, v in os.environ.items() if k != 'JOB_APPLY_KEY'}
        p = subprocess.Popen(self.command(), cwd=ROOT, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT)
        p.window = log.name
        self.launchers.append(p)
        # Reap it as soon as it exits, as the Finder or a terminal would. Unreaped, an exited launcher stays a zombie
        # that still answers "alive", so Close would wait on a launcher that is already gone.
        threading.Thread(target=p.wait, daemon=True).start()
        up = wait_until(lambda: all(taken(port) for port in self.ports) or p.poll() is not None, START_SECONDS, 0.5)
        self.assertIsNone(p.poll(), f'the launcher stopped early:\n{self.window(p)[-3000:]}')
        self.assertTrue(up, f'not all of server {self.server_port}, dashboard {self.dash_port} and gateway {self.gateway_port} '
                            f'came up:\n{self.window(p)[-3000:]}')
        self.assertTrue(wait_until(lambda: len((self.status() or {}).get('services', [])) == 3, 30), f'status file: {self.status()}')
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

    def service_pids(self):
        return {s['name']: s['pid'] for s in (self.status() or {}).get('services', []) if s.get('pid')}

    def kill_launcher_alone(self, p):
        """The intent's reproduction: `kill -9 <launcher pid>`. Its Server, Dashboard and Gateway keep running."""
        services = self.service_pids()
        os.kill(p.pid, signal.SIGKILL)
        p.wait(10)
        self.assertEqual(sorted(services), ['Dashboard', 'Gateway', 'Server'])
        for name, pid in services.items():
            self.assertTrue(alive(pid), f'{name} should still be running after only the launcher was killed')
        for port in self.ports:
            self.assertTrue(taken(port), f'port {port} should still be taken after only the launcher was killed')
        return services

    def close_job_apply(self, timeout=90):
        """What double-clicking Close Job Apply runs (`python3 launcher.py --stop`), for this copy."""
        env = {k: v for k, v in os.environ.items() if k != 'JOB_APPLY_KEY'}
        return subprocess.run([sys.executable, os.path.join(ROOT, 'launcher.py'), '--stop', '--data-dir', self.data, '--config', self.config],
                              cwd=ROOT, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=timeout)

    def assert_ports_free(self, why):
        busy = {port: listeners(port) for port in self.ports if taken(port)}
        self.assertEqual(busy, {}, f'{why}: these ports are still taken (port: process numbers)')

    def assert_other_copy_untouched(self):
        for port, pids in self.other_copy.items():
            for pid in pids:
                self.assertTrue(alive(pid), f'process {pid} on port {port} belongs to another copy and must not be closed by this copy')


class CloseWithTheLauncherGone(Copy):
    def test_ac1_close_stops_the_leftover_server_dashboard_and_gateway_and_frees_the_ports(self):
        """The bug as the intent reproduces it: start, kill the launcher alone, Close Job Apply."""
        services = self.kill_launcher_alone(self.start())
        done = self.close_job_apply()
        out = done.stdout + done.stderr
        self.assertEqual(done.returncode, 0, out)
        self.assert_ports_free(f'Close Job Apply printed:\n{out}')
        for name, pid in services.items():
            self.assertTrue(wait_until(lambda: not alive(pid), 5), f'{name} (process {pid}) is still running after Close')
        self.assertNotIn('Job Apply is not running.', out, 'Close must not say "not running" while it found and stopped leftovers')
        self.assertIn('stop', out.lower(), f'Close should say what it stopped. It printed:\n{out}')
        self.assert_other_copy_untouched()


class CloseWithTheLauncherRunning(Copy):
    def test_ac2_close_with_the_launcher_running_closes_it_and_frees_the_ports(self):
        p = self.start()
        done = self.close_job_apply()
        out = done.stdout + done.stderr
        self.assertEqual(done.returncode, 0, out)
        self.assertIn('Job Apply is closed.', out)
        self.assertTrue(wait_until(lambda: p.poll() is not None, 20), 'the launcher is still running after Close')
        self.assert_ports_free(f'Close Job Apply printed:\n{out}')
        self.assert_other_copy_untouched()


class CloseWithNothingRunning(Copy):
    def test_ac3_close_with_nothing_running_says_not_running_and_exits_0(self):
        for port in self.ports:
            self.assertFalse(taken(port))
        done = self.close_job_apply()
        out = done.stdout + done.stderr
        self.assertEqual(done.returncode, 0, out)
        self.assertIn('Job Apply is not running.', out)
        self.assert_ports_free(f'Close Job Apply printed:\n{out}')


class CloseForcesAStubbornProcess(Copy):
    def stubborn_on(self, port):
        # Its own session, as a leftover service's is, so nothing the test does to its own group reaches it.
        p = subprocess.Popen([sys.executable, '-c', STUBBORN_LISTENER, str(port)], stdout=subprocess.PIPE, text=True, start_new_session=True)
        self.strays.append(p)
        self.assertEqual(p.stdout.readline().strip(), 'listening')
        self.assertTrue(taken(port))
        return p

    def test_ac4_close_forces_off_a_process_that_ignores_the_polite_stop(self):
        stubborn = self.stubborn_on(self.server_port)
        os.kill(stubborn.pid, signal.SIGTERM)  # the polite stop really is ignored
        time.sleep(0.5)
        self.assertIsNone(stubborn.poll(), 'the stand-in for a stuck server should ignore SIGTERM')
        done = self.close_job_apply()
        out = done.stdout + done.stderr
        self.assertEqual(done.returncode, 0, out)
        self.assert_ports_free(f'Close Job Apply printed:\n{out}')
        self.assertTrue(wait_until(lambda: stubborn.poll() is not None, 5), 'the stubborn process is still running after Close')
        self.assert_other_copy_untouched()

    def test_ac4_free_ports_forces_a_stubborn_listener_and_reports_it(self):
        stubborn = self.stubborn_on(self.gateway_port)
        stopped, busy = launcher.free_ports([self.gateway_port], grace=0.5)
        self.assertIn(stubborn.pid, stopped)
        self.assertEqual(busy, [])
        self.assertFalse(taken(self.gateway_port))
        self.assertTrue(wait_until(lambda: stubborn.poll() is not None, 5))


class DashboardCloseWithTheLauncherGone(Copy):
    def access_key(self):
        with open(launcher.access_key.key_path(self.config), encoding='utf-8') as f:
            return f.read().strip()

    def press_close_app(self):
        """What the dashboard's Close app button sends: POST /api/app/close, as the signed-in admin."""
        conn = http.client.HTTPConnection('127.0.0.1', self.dash_port, timeout=15)
        try:
            conn.request('POST', '/api/app/close', body='{}', headers={
                'Host': f'127.0.0.1:{self.dash_port}', 'Content-Type': 'application/json', launcher.access_key.HEADER: self.access_key()})
            res = conn.getresponse()
            body = res.read().decode('utf-8', 'replace')
        finally:
            conn.close()
        try:
            return res.status, json.loads(body)
        except ValueError:
            return res.status, body

    def test_ac5_close_app_on_the_dashboard_frees_all_three_ports_within_10_seconds(self):
        self.kill_launcher_alone(self.start())
        # The launcher no longer refreshes its status file, so the dashboard sees it as stale, as on 2026-12-05.
        updated = self.status()['updatedAt']
        time.sleep(max(0, updated + STALE_SECONDS + 2 - time.time()))
        status, answer = self.press_close_app()
        pressed = time.time()
        self.assertEqual((status, answer), (200, {'closing': True}),
                         'the page shows "Job Apply is closed" only when Close app is answered with { closing: true }')
        free = wait_until(lambda: not any(taken(port) for port in self.ports), 10 - (time.time() - pressed), 0.2)
        self.assertTrue(free, 'not all three ports were free within 10 seconds of pressing Close app')
        self.assert_ports_free('after Close app on the dashboard')
        self.assert_other_copy_untouched()


if __name__ == '__main__':
    unittest.main()
