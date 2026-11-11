"""Run from the project folder: python3 -m unittest test_launcher"""
import os
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

import launcher

SLEEPER = [sys.executable, '-c', 'import time; time.sleep(60)']
# Starts a child in the same group and ignores SIGTERM, like a stuck crawl and its browser.
STUBBORN = [sys.executable, '-c', '''
import signal, subprocess, sys, time
signal.signal(signal.SIGTERM, signal.SIG_IGN)
child = subprocess.Popen([sys.executable, "-c", "import signal,time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(60)"])
print(child.pid, flush=True)
time.sleep(60)
''']


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.services = []

    def tearDown(self):
        launcher.stop_all(self.services, grace=0.2)

    def service(self, command=None, **kw):
        s = launcher.Service('Test', command or SLEEPER, os.path.join(self.dir, f'{len(self.services)}.log'), **kw)
        self.services.append(s)
        return s


class Services(Base):
    def test_a_crash_is_restarted_with_a_new_pid(self):
        s = self.service()
        s.start()
        first = s.process.pid
        s.process.kill()
        s.process.wait()
        self.assertIn('restarted', s.check())
        self.assertNotEqual(s.process.pid, first)
        self.assertTrue(s.running())
        self.assertEqual(s.status()['restarts'], 1)
        self.assertIsNone(s.check())

    def test_a_service_that_keeps_crashing_is_left_off_and_says_so(self):
        s = self.service([sys.executable, '-c', 'raise SystemExit(3)'])
        s.start()
        messages = []
        for _ in range(launcher.MAX_RESTARTS + 1):
            s.process.wait()
            messages.append(s.check())
        self.assertTrue(s.failed)
        self.assertIn('keeps stopping', messages[-1])
        self.assertEqual(s.status()['state'], 'failed')
        self.assertIsNone(s.check())

    def test_old_crashes_stop_counting(self):
        now = [1000.0]
        s = self.service([sys.executable, '-c', 'raise SystemExit(3)'], clock=lambda: now[0])
        s.start()
        for _ in range(launcher.MAX_RESTARTS * 3):
            s.process.wait()
            now[0] += launcher.RESTART_WINDOW
            s.check()
        self.assertFalse(s.failed)

    def test_closing_stops_a_normal_service(self):
        s = self.service()
        s.start()
        self.assertEqual(launcher.stop_all([s], grace=3), [])
        self.assertFalse(s.running())
        self.assertFalse(s.group_alive())

    def test_closing_forces_stubborn_processes_and_their_children(self):
        s = self.service(STUBBORN)
        s.start()
        time.sleep(0.7)
        with open(s.log_path, encoding='utf-8') as f:
            child = int(f.read().strip().splitlines()[-1])
        self.assertTrue(launcher.pid_alive(child))
        self.assertEqual(launcher.stop_all([s], grace=0.5), [] if launcher.WINDOWS else ['Test'])
        self.assertFalse(s.group_alive())
        deadline = time.time() + 3
        while launcher.pid_alive(child) and time.time() < deadline:
            time.sleep(0.05)
        self.assertFalse(launcher.pid_alive(child))


class Locks(Base):
    def test_only_a_live_holder_counts(self):
        lock = launcher.Lock(os.path.join(self.dir, 'app.lock'))
        self.assertIsNone(lock.holder())
        lock.take(url='http://x')
        self.assertEqual(lock.holder()['url'], 'http://x')
        gone = subprocess.Popen([sys.executable, '-c', 'pass'])
        gone.wait()
        launcher.write_json(lock.path, {'pid': gone.pid})
        self.assertIsNone(lock.holder())
        lock.release()
        lock.release()


class Leftovers(Base):
    def test_only_this_projects_own_servers_are_stopped(self):
        # A process whose number is in the status file but isn't one of ours, as when a number gets reused.
        stranger = self.service()
        stranger.start()
        path = os.path.join(self.dir, 'app-status.json')
        launcher.write_json(path, {'services': [{'pid': stranger.process.pid}]})
        self.assertEqual(launcher.stop_leftovers(path), 0)
        self.assertTrue(stranger.running())
        self.assertEqual(launcher.stop_leftovers(os.path.join(self.dir, 'missing.json')), 0)

    @unittest.skipIf(launcher.WINDOWS, 'Windows jobs close when the launcher exits')
    def test_a_leftover_server_is_recognized_by_its_command(self):
        script = os.path.join(launcher.ROOT, 'server', 'server.py')
        # The path appears in the command line, but python -c never runs the real server.
        ours = self.service([sys.executable, '-c', 'import time; time.sleep(60)', script])
        ours.start()
        path = os.path.join(self.dir, 'app-status.json')
        launcher.write_json(path, {'services': [{'pid': ours.process.pid}]})
        time.sleep(0.2)
        self.assertTrue(launcher.is_our_process(ours.process.pid))
        self.assertEqual(launcher.stop_leftovers(path, sleep=lambda _: ours.process.poll() or time.sleep(0.1)), 1)
        ours.process.wait(timeout=3)
        self.assertFalse(ours.running())


class Checks(Base):
    def test_windows_stop_uses_the_dashboard_close_request(self):
        lock = launcher.Lock(os.path.join(self.dir, 'app.lock'))
        with mock.patch.object(launcher, 'WINDOWS', True), \
             mock.patch.object(lock, 'holder', return_value={'pid': 123}), \
             mock.patch.object(launcher, 'pid_alive', return_value=False), \
             mock.patch.object(launcher.os, 'kill') as kill:
            self.assertEqual(launcher.stop_running(lock), 0)
        kill.assert_not_called()
        self.assertTrue(os.path.isfile(os.path.join(self.dir, 'app-close-request')))

    def test_windows_finds_libreoffice_in_program_files(self):
        from server import platform_tools
        executable = os.path.join(self.dir, 'LibreOffice', 'program', 'soffice.exe')
        os.makedirs(os.path.dirname(executable))
        with open(executable, 'w'):
            pass
        with mock.patch.object(platform_tools.sys, 'platform', 'win32'), \
             mock.patch.dict(os.environ, {'ProgramW6432': self.dir}, clear=True):
            self.assertEqual(platform_tools.find_libreoffice(), executable)

    def test_port_checks(self):
        import socket
        with socket.socket() as s:
            s.bind(('127.0.0.1', 0))
            s.listen()
            self.assertTrue(launcher.port_in_use(s.getsockname()[1]))
            if not launcher.WINDOWS:
                self.assertIn(str(os.getpid()), launcher.who_uses_port(s.getsockname()[1]))
        self.assertEqual(launcher.wait_for_ports([], timeout=0), [])


if __name__ == '__main__':
    unittest.main()
