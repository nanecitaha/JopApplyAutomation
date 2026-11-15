"""Run from the project folder: python3 -m unittest test_launcher"""
import json
import os
import subprocess
import sys
import tempfile
import threading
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
# Another launcher: tries for the lock, says whether it got it, and stays running until its input is closed.
OTHER_LAUNCHER = [sys.executable, '-c', '''
import sys, launcher
print("won" if launcher.Lock(sys.argv[1]).acquire(url="http://first") is None else "held", flush=True)
sys.stdin.read()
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
    def setUp(self):
        super().setUp()
        self.lock = launcher.Lock(os.path.join(self.dir, 'app.lock'))
        self.others = []

    def tearDown(self):
        for other in self.others:
            other.kill()
            other.communicate()
        super().tearDown()

    def other_launcher(self):
        other = subprocess.Popen(OTHER_LAUNCHER + [self.lock.path], cwd=launcher.ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        self.others.append(other)
        return other

    def stranger_with_a_stale_lock(self):
        """A lock left by a launcher that is gone, whose number now belongs to some unrelated, running program."""
        stranger = self.service()
        stranger.start()
        launcher.write_json(self.lock.path, {'pid': stranger.process.pid, 'started': 'when the old launcher began', 'url': 'http://old'})
        return stranger

    def test_only_a_live_holder_counts(self):
        self.assertIsNone(self.lock.holder())
        self.assertIsNone(self.lock.acquire(url='http://x'))
        self.assertEqual(self.lock.holder()['url'], 'http://x')
        gone = subprocess.Popen([sys.executable, '-c', 'pass'])
        gone.wait()
        launcher.write_json(self.lock.path, {'pid': gone.pid, 'started': 'x'})
        self.assertIsNone(self.lock.holder())
        self.lock.release()
        self.lock.release()

    def test_a_stale_lock_whose_number_was_reused_is_reclaimed_and_the_stranger_is_left_running(self):
        stranger = self.stranger_with_a_stale_lock()
        self.assertTrue(launcher.pid_alive(stranger.process.pid))
        self.assertIsNone(self.lock.holder())
        with mock.patch.object(launcher.os, 'kill', wraps=os.kill) as kill:
            self.assertEqual(launcher.stop_running(self.lock), 0)  # "not running", rather than waiting on the stranger
            self.assertIsNone(self.lock.acquire(url='http://new'))
        self.assertEqual([c for c in kill.call_args_list if c.args[1] != 0], [])  # signal 0 only asks whether it's alive
        self.assertTrue(stranger.running())
        self.assertEqual((self.lock.holder()['pid'], self.lock.holder()['url']), (os.getpid(), 'http://new'))

    def test_a_live_number_alone_is_not_a_holder(self):
        # As written before locks recorded a start time: nothing ties the number to a launcher.
        launcher.write_json(self.lock.path, {'pid': os.getpid(), 'url': 'http://old'})
        self.assertIsNone(self.lock.holder())

    def test_a_launcher_that_cannot_identify_itself_stops_before_setup(self):
        with mock.patch.object(launcher, 'process_started', return_value=None), \
             mock.patch.object(launcher, 'node_problem') as node, \
             mock.patch.object(launcher, 'first_run_setup') as setup, \
             mock.patch.object(launcher, 'tell') as tell:
            self.assertEqual(launcher.main(['--no-browser', '--data-dir', self.dir]), 1)
            with self.assertRaises(launcher.UnknownIdentity):
                self.lock.acquire(url='http://x')
        node.assert_not_called()
        setup.assert_not_called()
        self.assertIn('could not read its own process start time', tell.call_args.args[0])
        self.assertFalse(os.path.exists(self.lock.path))  # no lock is left that nothing could ever verify

    def test_a_running_launcher_keeps_its_lock(self):
        first = self.other_launcher()
        self.assertEqual(first.stdout.readline().strip(), 'won')
        self.assertEqual(self.lock.holder()['pid'], first.pid)
        held = self.lock.acquire(url='http://second')
        self.assertEqual((held['pid'], held['url']), (first.pid, 'http://first'))
        self.lock.release()  # not ours, so it stays
        self.assertEqual(self.lock.holder()['pid'], first.pid)
        with mock.patch.object(launcher, 'first_run_setup') as setup:
            self.assertEqual(launcher.main(['--no-browser', '--data-dir', self.dir]), 0)
        setup.assert_not_called()
        first.communicate()  # it exits; its lock is now stale
        self.assertIsNone(self.lock.holder())
        self.assertIsNone(self.lock.acquire(url='http://second'))

    def test_of_several_launchers_reclaiming_a_stale_lock_at_once_one_gets_it(self):
        stranger = self.stranger_with_a_stale_lock()
        launchers = [self.other_launcher() for _ in range(5)]
        answers = [l.stdout.readline().strip() for l in launchers]
        self.assertEqual(sorted(answers), ['held'] * 4 + ['won'])
        self.assertEqual(self.lock.holder()['pid'], launchers[answers.index('won')].pid)
        self.assertTrue(stranger.running())

    def test_a_second_launch_during_first_run_setup_does_not_set_up_too(self):
        in_setup, finish = threading.Event(), threading.Event()
        calls, results = [], []

        def slow_setup():
            calls.append(1)
            in_setup.set()
            finish.wait(10)
            raise OSError('stopped by the test')  # ends the first launch before it starts any servers

        args = ['--no-browser', '--data-dir', self.dir]
        with mock.patch.object(launcher, 'node_problem', return_value=None), \
             mock.patch.object(launcher, 'first_run_setup', side_effect=slow_setup):
            first = threading.Thread(target=lambda: results.append(launcher.main(args)))
            first.start()
            try:
                self.assertTrue(in_setup.wait(10))
                self.assertEqual(self.lock.holder()['pid'], os.getpid())  # held while setup is still running
                self.assertEqual(launcher.main(args), 0)
                self.assertEqual(len(calls), 1)
            finally:
                finish.set()
                first.join(10)
        self.assertEqual(results, [1])
        self.assertIsNone(self.lock.holder())  # a launch that failed in setup gives the lock back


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



class CopiesOnOneMachine(Base):
    def config(self, data):
        path = os.path.join(self.dir, 'config.json')
        with open(path, 'w', encoding='utf-8') as f:
            f.write(data if isinstance(data, str) else __import__('json').dumps(data))
        return path

    def test_each_copy_takes_its_ports_from_its_config(self):
        self.assertEqual(launcher.copy_ports(self.config({'ports': {'server': 5071, 'dashboard': 4174}})), (5071, 4174))
        self.assertEqual(launcher.copy_ports(self.config({})), (5070, 4173))
        self.assertEqual(launcher.copy_ports(self.config({'ports': {'server': 'x', 'dashboard': 80}})), (5070, 4173))
        self.assertEqual(launcher.copy_ports(self.config('not json')), (5070, 4173))
        self.assertEqual(launcher.copy_ports(os.path.join(self.dir, 'missing.json')), (5070, 4173))
        self.assertEqual(launcher.copy_ports(self.config({'ports': {'server': 5071}}), 5975, 5080), (5975, 5080))

    def test_the_dashboard_opens_signed_in_once_the_copy_has_a_key(self):
        config = self.config({})
        with mock.patch.dict(os.environ, {'JOB_APPLY_KEY': ''}):
            self.assertEqual(launcher.dashboard_link('http://127.0.0.1:4174/', config), 'http://127.0.0.1:4174/')
            key = launcher.access_key.load(config, create=True)
            link = launcher.dashboard_link('http://127.0.0.1:4174/', config)
        self.assertTrue(link.startswith('http://127.0.0.1:4174/open?t='))
        self.assertNotIn(key, link)
        self.assertTrue(os.path.exists(os.path.join(self.dir, 'access-key')))



class StatusFile(unittest.TestCase):
    def test_a_swap_refused_for_a_moment_is_tried_again(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, 'app-status.json')
            real = os.replace
            refusals = iter([PermissionError(5, 'Access is denied'), PermissionError(5, 'Access is denied')])
            def flaky(src, dst):
                e = next(refusals, None)
                if e:
                    raise e
                real(src, dst)
            with mock.patch('launcher.os.replace', side_effect=flaky):
                launcher.write_json(path, {'ok': 1}, wait=0)
            with open(path, encoding='utf-8') as f:
                self.assertEqual(json.load(f), {'ok': 1})

    def test_a_swap_that_stays_refused_raises_after_its_tries(self):
        with tempfile.TemporaryDirectory() as d:
            with mock.patch('launcher.os.replace', side_effect=PermissionError(5, 'Access is denied')):
                with self.assertRaises(PermissionError):
                    launcher.write_json(os.path.join(d, 'x.json'), {}, tries=3, wait=0)

if __name__ == '__main__':
    unittest.main()
