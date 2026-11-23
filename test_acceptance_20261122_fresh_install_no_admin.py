"""Acceptance tests for 20261122-fresh-install-no-admin: a new install can't open its own dashboard.

Run from the project folder: python3 -m unittest test_acceptance_20261122_fresh_install_no_admin

Each test starts the real launcher (python3 launcher.py) on its own temp folder and spare ports, the way the intent's
reproduction does, then closes it. Nothing is faked: the real launcher, server, dashboard, database, gateway code and a
real headless browser. Only the temp folders are written to, and nothing is ever sent to a job site.
Slow: each start takes several seconds, and the first start on a machine may also finish Python setup.
"""
import json
import os
import re
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from unittest import mock

import launcher
from server import multi_user_migrate
from server import store

ROOT = os.path.dirname(os.path.abspath(__file__))
OWNER = ('Test Person', 'test@example.com')
SOMEONE_ELSE = ('Someone Else', 'other@example.com')
STRANGER = ('Stranger Person', 'stranger@example.com', 'Stranger-pass-123!')
START_SECONDS = 180  # the first start on a machine may still install Python packages
IDENTITY = 'id, name, email, role, status, password_hash, folder, created_at, decided_at'

# Opens the launcher's sign-in link in a real headless browser and says what the page showed.
BROWSER = r'''
import { chromium } from 'playwright-core';
const [link, base] = process.argv.slice(-2);
const browser = await chromium.launch({ headless: true }).catch(() => chromium.launch({ headless: true, channel: 'chrome' }));
try {
  const page = await browser.newPage();
  await page.goto(link);
  await page.waitForURL(base, { timeout: 15000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  await page.locator('#run-where-box').waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  const text = await page.locator('body').innerText();
  const heading = await page.locator('h1').first().innerText().catch(() => '');
  const adminControls = await page.locator('#run-where-box').isVisible().catch(() => false);
  const me = await page.evaluate(() => fetch('/api/me').then((r) => r.json()).catch(() => null));
  console.log(JSON.stringify({ url: page.url(), heading, signedOut: text.includes('Open Job Apply to use the dashboard'), adminControls, me }));
} finally {
  await browser.close();
}
'''


def free_ports(n):
    socks = [socket.socket() for _ in range(n)]
    try:
        for s in socks:
            s.bind(('127.0.0.1', 0))
        return [s.getsockname()[1] for s in socks]
    finally:
        for s in socks:
            s.close()


class Run:
    """One start of the launcher. terminal=True gives it a terminal window (a pseudo-terminal), as a double-click does."""

    def __init__(self, command, env, terminal):
        self.output = ''
        self.lock = threading.Lock()
        self.master = None
        if terminal:
            import pty
            self.master, slave = pty.openpty()
            self.process = subprocess.Popen(command, cwd=ROOT, env=env, stdin=slave, stdout=slave, stderr=slave, start_new_session=True)
            os.close(slave)
            read = lambda: os.read(self.master, 4096)
        else:
            self.process = subprocess.Popen(command, cwd=ROOT, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                            stderr=subprocess.STDOUT, start_new_session=True)
            read = lambda: self.process.stdout.read1(4096)
        self.reader = threading.Thread(target=self.read_all, args=(read,), daemon=True)
        self.reader.start()

    def read_all(self, read):
        while True:
            try:
                chunk = read()
            except OSError:  # the terminal closed with the launcher
                return
            if not chunk:
                return
            with self.lock:
                self.output += chunk.decode('utf-8', 'replace')

    def text(self):
        with self.lock:
            return self.output

    def type(self, line):
        os.write(self.master, (line + '\n').encode())

    def end(self):
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=20)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=10)
        self.reader.join(5)
        if self.process.stdout:
            self.process.stdout.close()
        if self.master is not None:
            try:
                os.close(self.master)
            except OSError:
                pass
            self.master = None


class Copy:
    """A copy of Job Apply on a new computer: an empty data folder and a config made from config.example.json, exactly
    as the intent's reproduction makes them."""

    def __init__(self, test):
        self.test = test
        self.dir = tempfile.mkdtemp(prefix='job-apply-new-')
        test.addCleanup(shutil.rmtree, self.dir, True)
        self.data = os.path.join(self.dir, 'data')
        os.makedirs(self.data)
        with open(os.path.join(ROOT, 'config.example.json'), encoding='utf-8') as f:
            config = json.load(f)
        config['db_path'] = os.path.join(self.data, 'jobs.db')
        config['output_dir'] = os.path.join(self.data, 'resumes')
        self.config = os.path.join(self.dir, 'config.json')
        with open(self.config, 'w', encoding='utf-8') as f:
            json.dump(config, f)
        self.db = config['db_path']
        self.server_port, self.dashboard_port = free_ports(2)
        self.dashboard = f'http://127.0.0.1:{self.dashboard_port}/'
        self.run = None

    def env(self):
        return {k: v for k, v in os.environ.items() if k not in ('ANTHROPIC_API_KEY', 'JOB_APPLY_KEY')}

    def command(self, *extra):
        return [sys.executable, os.path.join(ROOT, 'launcher.py'), '--no-browser', '--config', self.config, '--data-dir', self.data,
                '--server-port', str(self.server_port), '--dashboard-port', str(self.dashboard_port), *extra]

    def start(self, *extra, terminal=False, answers=None):
        """Starts Job Apply and waits until it says it is running. answers: what the person types in its window,
        each typed once the window asks for it (a name, then an email)."""
        self.run = Run(self.command(*extra), self.env(), terminal)
        self.test.addCleanup(self.stop)
        pending = list(answers or [])
        asks = [re.compile(r'name', re.I), re.compile(r'e-?mail', re.I)][:len(pending)]
        seen_to = 0
        deadline = time.time() + START_SECONDS
        while time.time() < deadline:
            out = self.run.text()
            if 'is running at' in out:
                return out
            if 'Still waiting for' in out:
                self.test.fail(f'Job Apply did not finish starting. Its window said:\n{out}\n{self.service_logs()}')
            if pending and asks[0].search(out, seen_to):
                self.run.type(pending.pop(0))
                asks.pop(0)
                seen_to = len(out)
            if self.run.process.poll() is not None:
                time.sleep(0.3)  # the last of its output
                self.test.fail(f'Job Apply stopped before it was running (exit code {self.run.process.returncode}). '
                               f'Its window said:\n{self.run.text()}')
            time.sleep(0.2)
        self.test.fail(f'Job Apply was not running after {START_SECONDS} seconds. Its window said:\n{self.run.text()}')

    def stop(self):
        if not self.run:
            return
        if self.run.process.poll() is None:
            subprocess.run(self.command('--stop'), cwd=ROOT, env=self.env(), stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
        self.run.end()
        self.run = None

    def service_logs(self):
        logs = []
        for name in ('server.log', 'dashboard.log'):
            try:
                with open(os.path.join(self.data, 'logs', name), encoding='utf-8', errors='replace') as f:
                    logs.append(f'--- {name} ---\n' + f.read()[-3000:])
            except OSError:
                pass
        return '\n'.join(logs)

    # What the reproduction prints, in the same order.
    def sign_in_link(self):
        with mock.patch.dict(os.environ, {'JOB_APPLY_KEY': ''}):
            return launcher.dashboard_link(self.dashboard, self.config)

    def sign_in_link_answer(self):
        return status(urllib.request.Request(self.sign_in_link()))

    def access_key(self):
        with open(os.path.join(self.dir, 'access-key'), encoding='utf-8') as f:
            return f.read().strip()

    def server_answer_to_the_key(self):
        return status(urllib.request.Request(f'http://127.0.0.1:{self.server_port}/spend', headers={'X-Job-Apply-Key': self.access_key()}))

    def admins(self):
        return query(self.db, "SELECT name, email, role, status, folder FROM users WHERE role = 'admin'")

    def people(self, columns='*'):
        return query(self.db, f'SELECT {columns} FROM users ORDER BY id')

    def open_in_browser(self):
        """Opens a fresh sign-in link in a real (headless) browser, as the launcher's browser window would."""
        done = subprocess.run(['node', '--input-type=module', '-e', BROWSER, self.sign_in_link(), self.dashboard],
                              cwd=os.path.join(ROOT, 'finder'), capture_output=True, text=True, timeout=120)
        self.test.assertEqual(done.returncode, 0, f'The browser could not open the dashboard:\n{done.stdout}\n{done.stderr}')
        return json.loads(done.stdout.strip().splitlines()[-1])


def status(request):
    try:
        with urllib.request.urlopen(request, timeout=15) as r:
            return r.status
    except urllib.error.HTTPError as e:
        e.close()
        return e.code


def query(db, sql, args=()):
    conn = sqlite3.connect(db, timeout=10)
    try:
        return [tuple(r) for r in conn.execute(sql, args)]
    finally:
        conn.close()


def ask_for_access(db, name, email, password):
    """Someone using the gateway's real Request access form: they become a pending person, not an admin."""
    try:
        from gateway import gateway as gw
    except ImportError:
        import gateway as gw
    people = gw.People(db)
    try:
        return people.request(name, email, password)
    finally:
        people.conn.close()


def owner_install(db, name, email):
    """The owner's kind of install: a one-person database turned into the several-people shape by the migration tool,
    so it already has an approved admin."""
    conn = sqlite3.connect(db)
    conn.executescript(multi_user_migrate.sql('schema-v1.sql'))
    t = '2026-11-01T00:00:00.000Z'
    conn.execute('INSERT INTO jobs (url, ats, board, title, first_seen, last_seen, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
                 ('https://jobs.example/1', 'greenhouse', 'acme', 'Test Job', t, t, 'New'))
    conn.execute('INSERT INTO settings (key, value) VALUES (?, ?)', ('daily_limit', '10'))
    conn.commit()
    conn.close()
    multi_user_migrate.migrate(db, name, email, make_backup=False)


class NewInstall(unittest.TestCase):
    """AC-1: the intent's reproduction, on a new empty data folder, after the admin's name and email are given."""

    def assert_opens_signed_in(self, copy, name, email):
        self.assertEqual(copy.sign_in_link_answer(), 200, 'Sign-in link answer (200 expected)')
        self.assertEqual(copy.server_answer_to_the_key(), 200, "Server with the access key (the extension's key) (200 expected)")
        self.assertEqual(copy.admins(), [(name, email, 'admin', 'approved', '.')], 'Admins in the new database (1 expected, the person who gave their name)')

    def test_ac1_new_install_opens_signed_in_with_name_and_email_given_at_start(self):
        # A start with no window to ask in (a VPS service, a script, the reproduction) gives them on the command line.
        copy = Copy(self)
        copy.start('--admin-name', OWNER[0], '--admin-email', OWNER[1])
        self.assert_opens_signed_in(copy, *OWNER)
        # Real-world check: the printed link, opened in a browser, shows the dashboard signed in as the admin.
        page = copy.open_in_browser()
        self.assertFalse(page['signedOut'], f'The browser showed "Open Job Apply to use the dashboard": {page}')
        self.assertEqual(page['url'], copy.dashboard, page)
        self.assertEqual(page['heading'], 'Job Apply Dashboard', page)
        self.assertTrue(page['adminControls'], f"The admin's controls are not shown: {page}")
        self.assertEqual((page['me'] or {}).get('name'), OWNER[0], page)
        self.assertEqual((page['me'] or {}).get('role'), 'admin', page)

    @unittest.skipIf(launcher.WINDOWS, 'needs a pseudo-terminal, which Windows does not have')
    def test_ac1_new_install_asks_for_name_and_email_in_its_window(self):
        # The intent's steps exactly: start Job Apply on an empty data folder from its window, with no extra options.
        # The person types their name and email when the window asks for them.
        copy = Copy(self)
        copy.start(terminal=True, answers=OWNER)
        self.assert_opens_signed_in(copy, *OWNER)

    def test_ac1_someone_who_only_asked_for_access_is_not_made_the_admin(self):
        # Flagged concern: nobody else becomes admin, for example through the gateway. Someone used Request access on
        # the new database before its owner's first start.
        copy = Copy(self)
        ask_for_access(copy.db, *STRANGER)
        stranger = lambda: query(copy.db, f'SELECT {IDENTITY} FROM users WHERE email = ?', (STRANGER[1],))
        before = stranger()
        self.assertEqual([row[3:5] for row in before], [('user', 'pending')])
        copy.start('--admin-name', OWNER[0], '--admin-email', OWNER[1])
        self.assert_opens_signed_in(copy, *OWNER)
        self.assertEqual(stranger(), before, 'The person who only asked for access must stay as they were: pending, not admin')


class ExistingInstall(unittest.TestCase):
    """AC-2: starting Job Apply on a database that already has an approved admin leaves the users table unchanged."""

    def test_ac2_starting_an_install_that_has_an_admin_leaves_its_people_unchanged(self):
        copy = Copy(self)
        owner_install(copy.db, 'Owner Person', 'owner@example.com')
        ask_for_access(copy.db, *STRANGER)
        before = copy.people(IDENTITY)
        # An ordinary start. (Its first start gives the owner this copy's key, as it always has after the migration.)
        copy.start()
        copy.stop()
        self.assertEqual(copy.people(IDENTITY), before, 'An ordinary start changed who is in the users table')
        people = copy.people()
        # A start that also names someone else, as a script copied from another computer might.
        copy.start('--admin-name', SOMEONE_ELSE[0], '--admin-email', SOMEONE_ELSE[1])
        self.assertEqual(copy.people(), people, 'A start naming someone else changed the users table')
        self.assertEqual(copy.admins(), [('Owner Person', 'owner@example.com', 'admin', 'approved', '.')])
        self.assertEqual(copy.server_answer_to_the_key(), 200, "The owner's key must still work")

    def test_ac2_a_second_start_of_a_new_install_adds_no_second_admin(self):
        copy = Copy(self)
        copy.start('--admin-name', OWNER[0], '--admin-email', OWNER[1])
        copy.stop()
        people = copy.people()
        self.assertEqual(copy.admins(), [(*OWNER, 'admin', 'approved', '.')])
        copy.start('--admin-name', SOMEONE_ELSE[0], '--admin-email', SOMEONE_ELSE[1])
        copy.stop()
        self.assertEqual(copy.people(), people, 'A second start naming someone else changed the users table')
        copy.start()
        copy.stop()
        self.assertEqual(copy.people(), people, 'A second ordinary start changed the users table')

    def test_ac2_first_admin_never_adds_a_second_admin(self):
        # The one step that makes the admin, on its own: it adds one only when there is none, and never another.
        with tempfile.TemporaryDirectory() as d:
            new_db = os.path.join(d, 'new', 'jobs.db')
            conn = store.connect(new_db)
            try:
                made = store.first_admin(conn, *OWNER)
                self.assertIsInstance(made, str)
                self.assertEqual(query(new_db, 'SELECT name, email, role, status, folder FROM users WHERE id = ?', (made,)),
                                 [(*OWNER, 'admin', 'approved', '.')])
                people = query(new_db, 'SELECT * FROM users ORDER BY id')
                self.assertIsNone(store.first_admin(conn, *SOMEONE_ELSE))
                self.assertEqual(query(new_db, 'SELECT * FROM users ORDER BY id'), people)
            finally:
                conn.close()

            owner_db = os.path.join(d, 'owner', 'jobs.db')
            os.makedirs(os.path.dirname(owner_db))
            owner_install(owner_db, 'Owner Person', 'owner@example.com')
            people = query(owner_db, 'SELECT * FROM users ORDER BY id')
            conn = store.connect(owner_db)
            try:
                self.assertIsNone(store.first_admin(conn, *SOMEONE_ELSE))
            finally:
                conn.close()
            self.assertEqual(query(owner_db, 'SELECT * FROM users ORDER BY id'), people)


if __name__ == '__main__':
    unittest.main()
