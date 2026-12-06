#!/usr/bin/env python3
"""One app instead of two terminals: sets up what's missing, starts the servers, watches them, and closes them together.

Double-click "Job Apply.command" to use it. For developers:
    python3 launcher.py [--stop] [--no-browser] [--server-port N] [--dashboard-port N] [--gateway-port N] [--no-gateway] [--data-dir DIR] [--config FILE]
        [--admin-name NAME --admin-email EMAIL]

Standard library only, so it runs before anything is installed.
"""
import argparse
import contextlib
import getpass
import json
import os
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import time
import webbrowser
from urllib.parse import urlparse

from server import access_key, store
from server.platform_tools import find_libreoffice

WINDOWS = sys.platform == 'win32'
if WINDOWS:
    import msvcrt
    import windows_process
else:
    import fcntl

ROOT = os.path.dirname(os.path.abspath(__file__))
VENV_PYTHON = os.path.join(ROOT, 'server', 'venv', *
                           (('Scripts', 'python.exe') if WINDOWS else ('bin', 'python')))
STOP_SIGNALS = (signal.SIGINT, signal.SIGTERM) + (() if WINDOWS else (signal.SIGHUP,))
MIN_NODE = (22, 13)
POLL_SECONDS = 2
MAX_RESTARTS = 3         # in RESTART_WINDOW: more than this means it's broken, and restarting forever hides that
RESTART_WINDOW = 120
STOP_GRACE_SECONDS = 6
MAX_LOG_BYTES = 5_000_000


def write_json(path, data, tries=20, wait=0.05):
    """Written through a temp file, so the dashboard never reads half of it. On Windows the swap is refused while another
    program (the dashboard) has the file open for a moment, so it is tried again for about a second."""
    tmp = f'{path}.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=1)
    for attempt in range(tries):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            if attempt == tries - 1:
                raise
            time.sleep(wait)


def pid_alive(pid):
    if WINDOWS:
        return windows_process.pid_alive(pid)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def process_started(pid):
    """When the system started the process. A process number gets reused, but the new process has a different start,
    so the number and the start together name one process. None if it's gone or can't be read."""
    if WINDOWS:
        return windows_process.process_started(pid)
    try:
        out = subprocess.run(['ps', '-o', 'lstart=', '-p', str(pid)], capture_output=True, text=True, timeout=5,
                             env={**os.environ, 'LC_ALL': 'C'}).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None
    return out or None


@contextlib.contextmanager
def exclusive(path):
    """One process at a time. The system holds this file lock, so it is let go even if the process holding it dies."""
    with open(path, 'a+b') as f:
        if WINDOWS:
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_LOCK, 1)  # waits up to 10 seconds; it is only ever held for a moment
        else:
            fcntl.flock(f, fcntl.LOCK_EX)
        try:
            yield
        finally:
            if WINDOWS:
                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(f, fcntl.LOCK_UN)


def port_in_use(port):
    with socket.socket() as s:
        s.settimeout(0.5)
        return s.connect_ex(('127.0.0.1', port)) == 0


def who_uses_port(port):
    if WINDOWS:
        return 'another program'
    try:
        out = subprocess.run(['lsof', '-nP', f'-iTCP:{port}', '-sTCP:LISTEN', '-Fpc'], capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return 'another program'
    fields = dict((line[0], line[1:]) for line in out.splitlines() if line)
    return f"{fields.get('c', 'another program')} (process {fields.get('p', '?')})" if fields else 'another program'


class Service:
    """One server: started in its own process group, so closing it also closes anything it started, such as a crawl's Chrome."""

    def __init__(self, name, command, log_path, port=None, cwd=ROOT, env=None, clock=time.time):
        self.name, self.command, self.log_path, self.port, self.cwd, self.env, self.clock = name, command, log_path, port, cwd, env or {}, clock
        self.process = None
        self.job = None
        self.restarts = []
        self.total_restarts = 0
        self.failed = False
        self.started_at = None

    def start(self):
        if os.path.exists(self.log_path) and os.path.getsize(self.log_path) > MAX_LOG_BYTES:
            os.replace(self.log_path, f'{self.log_path}.old')
        if self.job:
            self.job.close()
            self.job = None
        with open(self.log_path, 'ab') as log:
            log.write(f'\n--- started {time.ctime()} ---\n'.encode())
            log.flush()
            job = windows_process.Job() if WINDOWS else None
            try:
                self.process = subprocess.Popen(
                    self.command, cwd=self.cwd, env={**os.environ, **self.env}, stdout=log,
                    stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, start_new_session=not WINDOWS,
                )
                if job:
                    try:
                        job.add(self.process.pid)
                    except OSError:
                        # A service that exited immediately will be handled by the normal restart logic.
                        if self.process.poll() is None:
                            self.process.kill()
                            self.process.wait()
                            raise
                self.job = job
            except BaseException:
                if job:
                    job.close()
                raise
        self.started_at = self.clock()

    def running(self):
        return self.process is not None and self.process.poll() is None

    def check(self):
        """Restarts it if it died. Returns a message if something happened."""
        if self.failed or self.running():
            return None
        code = self.process.returncode
        now = self.clock()
        self.restarts = [t for t in self.restarts if now - t < RESTART_WINDOW]
        if len(self.restarts) >= MAX_RESTARTS:
            self.failed = True
            return f'{self.name} keeps stopping (code {code}), so it was left off. See {self.log_path}'
        self.restarts.append(now)
        self.total_restarts += 1
        self.start()
        return f'{self.name} stopped (code {code}) and was restarted.'

    def signal_group(self, sig):
        if self.process is None:
            return
        if WINDOWS:
            if self.job:
                self.job.close()
            return
        try:
            os.killpg(self.process.pid, sig)  # the process leads its own group, so its children are included
        except (ProcessLookupError, PermissionError):
            pass

    def group_alive(self):
        if WINDOWS:
            return self.running()
        if self.process is None:
            return False
        try:
            os.killpg(self.process.pid, 0)
            return True
        except ProcessLookupError:
            return False
        except PermissionError:
            return True

    def status(self):
        state = 'failed' if self.failed else 'running' if self.running() else 'stopped'
        return {'name': self.name, 'pid': self.process.pid if self.process else None, 'state': state, 'port': self.port,
                'restarts': self.total_restarts, 'startedAt': self.started_at, 'log': self.log_path}


def stop_all(services, sleep=time.sleep, grace=STOP_GRACE_SECONDS):
    """Asks everything to stop, then forces whatever is left. Returns the names that had to be forced."""
    for service in services:
        service.signal_group(signal.SIGTERM)
    deadline = time.time() + grace
    while time.time() < deadline and any(s.group_alive() for s in services):
        for service in services:
            if service.process is not None:
                service.process.poll()  # reap it, or it counts as alive forever
        sleep(0.1)
    forced = [s.name for s in services if s.group_alive()]
    for service in services:
        if service.group_alive():
            service.signal_group(getattr(signal, 'SIGKILL', signal.SIGTERM))
    for service in services:
        if service.process is not None:
            try:
                service.process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                pass
    return forced


class UnknownIdentity(Exception):
    """This process's own start time couldn't be read, so a lock it wrote could never be told from a stale one."""


class Lock:
    """Only one copy at a time. The lock names its launcher by process number and start time, so a lock left by a
    crash doesn't count, even after another program has been given the same number."""

    def __init__(self, path):
        self.path = path

    def read(self):
        try:
            with open(self.path, encoding='utf-8') as f:
                data = json.load(f)
        except (OSError, ValueError):
            return None
        return data if isinstance(data, dict) else None

    def holder(self):
        data = self.read()
        if not data:
            return None
        pid, started = data.get('pid'), data.get('started')
        if not isinstance(pid, int) or started is None or not pid_alive(pid) or process_started(pid) != started:
            return None
        return data

    def acquire(self, **extra):
        """Returns None when the lock is now ours, or the record of the launcher that is running.
        The check and the write happen under a file lock, so of several launchers started together only one gets it.
        A stale lock is only overwritten; whatever process has its old number now is left alone.
        Raises UnknownIdentity, writing nothing, if this process can't be identified."""
        started = process_started(os.getpid())
        if started is None:
            raise UnknownIdentity('Job Apply could not read its own process start time, so it cannot tell whether another copy is running. '
                                  'Nothing was started. Open Job Apply again; if this keeps happening, restart the computer.')
        with exclusive(f'{self.path}.guard'):
            holder = self.holder()
            if holder:
                return holder
            write_json(self.path, {'pid': os.getpid(), 'started': started, **extra})
        return None

    def release(self):
        """Removes the lock only if it is this process's."""
        with exclusive(f'{self.path}.guard'):
            if (self.read() or {}).get('pid') != os.getpid():
                return
            try:
                os.remove(self.path)
            except FileNotFoundError:
                pass


def tell(message, dialog):
    """In the terminal, and in a dialog when someone double-clicked and may not be looking at a terminal."""
    print(message, flush=True)
    if dialog and sys.platform == 'darwin':
        text = message.replace('\\', '\\\\').replace('"', '\\"')
        subprocess.run(['osascript', '-e', f'display dialog "{text}" with title "Job Apply" buttons {{"OK"}} default button "OK"'], capture_output=True, check=False)


def node_problem():
    node = shutil.which('node')
    if not node:
        return 'Node.js is not installed. Install the LTS version from https://nodejs.org and open this again.'
    try:
        version = subprocess.run([node, '-v'], capture_output=True, text=True, timeout=10).stdout.strip().lstrip('v').split('.')
        if tuple(int(v) for v in version[:2]) < MIN_NODE:
            return f'Node.js is too old ({".".join(version)}). Install the LTS version from https://nodejs.org and open this again.'
    except (OSError, ValueError, subprocess.SubprocessError):
        return 'Node.js could not be checked. Install the LTS version from https://nodejs.org and open this again.'
    return None


def first_run_setup():
    """Installs what's missing. Later runs skip all of it."""
    if not os.path.exists(VENV_PYTHON):
        print('First run: setting up Python. This takes a minute or two...', flush=True)
        subprocess.run([sys.executable, '-m', 'venv', os.path.join(ROOT, 'server', 'venv')], check=True)
    requirements = os.path.join(ROOT, 'server', 'requirements.txt')
    stamp = os.path.join(ROOT, 'server', 'venv', '.requirements-installed')
    if not os.path.exists(stamp) or os.path.getmtime(stamp) < os.path.getmtime(requirements):
        print('Installing Python packages...', flush=True)
        subprocess.run([VENV_PYTHON, '-m', 'pip', 'install', '-q', '-r', requirements], check=True)
        with open(stamp, 'w', encoding='utf-8'):
            pass
    npm = shutil.which('npm.cmd' if WINDOWS else 'npm')
    if not npm:
        raise FileNotFoundError('npm was not found. Install Node.js with npm and reopen Job Apply.')
    if not os.path.isdir(os.path.join(ROOT, 'finder', 'node_modules')):
        print('Installing the job finder...', flush=True)
        subprocess.run([npm, 'ci', '--silent'], cwd=os.path.join(ROOT, 'finder'), check=True)
    if not os.path.isdir(os.path.join(ROOT, 'accounts', 'node_modules')):
        print('Installing the account creator...', flush=True)
        subprocess.run([npm, 'ci', '--silent'], cwd=os.path.join(ROOT, 'accounts'), check=True)
    if not os.path.isdir(os.path.join(ROOT, 'smart-filler', 'node_modules')):
        print('Installing the page-by-page filler...', flush=True)
        subprocess.run([npm, 'ci', '--silent'], cwd=os.path.join(ROOT, 'smart-filler'), check=True)
    os.makedirs(os.path.join(ROOT, 'private'), exist_ok=True)
    config = os.path.join(ROOT, 'private', 'config.json')
    if not os.path.exists(config):
        shutil.copy(os.path.join(ROOT, 'config.example.json'), config)


def setup_checks(config_path):
    """What's still missing for applying to work. Shown on the dashboard, so nobody has to read a log."""
    with open(config_path, encoding='utf-8') as f:
        config = json.load(f)
    def resolve(key):
        value = config.get(key) or ''
        return value if os.path.isabs(value) else os.path.join(ROOT, value)
    env_file = os.path.join(ROOT, 'private', '.env')
    has_key = bool(os.environ.get('ANTHROPIC_API_KEY'))
    if os.path.exists(env_file):
        with open(env_file, encoding='utf-8') as f:
            has_key = has_key or any(line.strip().startswith('ANTHROPIC_API_KEY=') and line.split('=', 1)[1].strip() for line in f)
    return [
        {'name': 'Resume template', 'ok': os.path.exists(resolve('template_path')), 'help': f"Add it at {config.get('template_path')}"},
        {'name': 'Backup resume', 'ok': os.path.exists(resolve('backup_resume_path')), 'help': f"Add it at {config.get('backup_resume_path')}"},
        {'name': 'Anthropic API key', 'ok': has_key, 'help': 'Add ANTHROPIC_API_KEY=your-key to private/.env, then close and reopen the app'},
        {'name': 'Home location', 'ok': bool(str(config.get('home_location') or '').strip()),
         'help': 'Set home_location in private/config.json to where you live, like "Irvine, CA". Remote-only jobs show it on your resume'},
        {'name': 'LibreOffice (makes PDFs)', 'ok': bool(find_libreoffice()), 'help': 'Install it from https://www.libreoffice.org'},
    ]


def wait_for_ports(services, timeout=45, sleep=time.sleep, watch=None):
    """Returns the services not answering yet when time ran out. watch() runs on each turn, so a service that dies meanwhile is restarted."""
    deadline = time.time() + timeout
    waiting = [s for s in services if s.port]
    while waiting and time.time() < deadline:
        waiting = [s for s in waiting if not port_in_use(s.port)]
        if watch:
            watch()
        if waiting:
            sleep(0.25)
    return waiting


def is_our_process(pid):
    """Process numbers get reused, so a number alone isn't proof. Its command must be one of this project's servers."""
    try:
        command = subprocess.run(['ps', '-o', 'command=', '-p', str(pid)], capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return False
    return any(os.path.join(ROOT, *part) in command for part in (('server', 'server.py'), ('finder', 'src', 'cli.js'), ('gateway', 'gateway.py')))


def stop_leftovers(status_path, sleep=time.sleep):
    """If the launcher was killed outright, its servers are still running and would block the ports. Returns how many it stopped."""
    if WINDOWS:
        return 0  # Windows closes the jobs when their launcher exits.
    try:
        with open(status_path, encoding='utf-8') as f:
            pids = [s['pid'] for s in json.load(f).get('services', []) if s.get('pid')]
    except (OSError, ValueError, KeyError, TypeError):
        return 0
    ours = [pid for pid in pids if pid_alive(pid) and is_our_process(pid)]
    for pid in ours:
        try:
            os.killpg(pid, signal.SIGTERM)
        except (ProcessLookupError, PermissionError):
            pass
    for _ in range(40):
        if not any(pid_alive(pid) and is_our_process(pid) for pid in ours):
            break
        sleep(0.1)
    return len(ours)


def show_extension_help(data_dir):
    """Chrome no longer lets a program install an unpacked extension, so this is the one step a person does, once."""
    if os.path.exists(os.path.join(data_dir, 'extension-seen')) or sys.platform != 'darwin':
        return False
    subprocess.run(['open', '-a', 'Google Chrome', 'chrome://extensions'], capture_output=True, check=False)
    subprocess.run(['open', '-R', os.path.join(ROOT, 'filler', 'manifest.json')], capture_output=True, check=False)
    print('\nOne setup step: in Chrome, on the Extensions page that just opened:\n'
          '  1. Turn on Developer mode, at the top right.\n'
          '  2. Click "Load unpacked" and choose the "filler" folder shown in Finder.\n'
          '  3. Click the extension icon to open its side panel.\n'
          'Chrome remembers it, so this is only needed once.\n'
          'For job-site accounts, get your own linked copy instead from the download page the window shows (/gateway/extension).\n', flush=True)
    return True


def listening_pids(port):
    """The processes listening on this port, never this one."""
    try:
        if WINDOWS:
            out = subprocess.run(['netstat', '-ano', '-p', 'TCP'], capture_output=True, text=True, timeout=10).stdout
            pids = {int(cols[-1]) for cols in (line.split() for line in out.splitlines())
                    if len(cols) >= 5 and cols[3] == 'LISTENING' and cols[1].rsplit(':', 1)[-1] == str(port) and cols[-1].isdigit()}
        else:
            out = subprocess.run(['lsof', '-t', f'-iTCP:{port}', '-sTCP:LISTEN'], capture_output=True, text=True, timeout=5).stdout
            pids = {int(line) for line in out.split() if line.isdigit()}
    except (OSError, subprocess.SubprocessError):
        return set()
    return pids - {os.getpid(), 0}


def free_ports(ports, grace=STOP_GRACE_SECONDS, sleep=time.sleep):
    """Stops whatever listens on these ports: politely, then by force. Returns (the pids it stopped, the ports still busy)."""
    def stop(pid, force):
        if WINDOWS:
            subprocess.run(['taskkill', '/PID', str(pid), '/T'] + (['/F'] if force else []), capture_output=True, check=False)
            return
        try:
            os.kill(pid, signal.SIGKILL if force else signal.SIGTERM)
        except (ProcessLookupError, PermissionError):
            pass

    def busy():
        return [port for port in ports if port_in_use(port)]

    stopped = sorted({pid for port in ports for pid in listening_pids(port)})
    for pid in stopped:
        stop(pid, False)
    for force, wait in ((False, grace), (True, 3)):
        if force:
            for pid in {pid for port in busy() for pid in listening_pids(port)}:
                stop(pid, True)
                if pid not in stopped:
                    stopped.append(pid)
        deadline = time.time() + wait
        while busy() and time.time() < deadline:
            sleep(0.1)
        if not busy():
            break
    return stopped, busy()


def close_ports(args, status_path):
    """The ports Close clears: this copy's server, dashboard and gateway, and any the last status file lists."""
    ports = {args.server_port, args.dashboard_port, args.gateway_port}
    try:
        with open(status_path, encoding='utf-8') as f:
            ports.update(s.get('port') for s in json.load(f).get('services', []))
    except (OSError, ValueError, AttributeError, TypeError):
        pass
    return sorted(p for p in ports if isinstance(p, int))


def stop_running(lock, ports=()):
    """Asks a running launcher to close, then stops whatever is still on the app's ports, launcher or not."""
    holder = lock.holder()
    closed = None
    if holder:
        if WINDOWS:
            with open(os.path.join(os.path.dirname(lock.path), 'app-close-request'), 'w', encoding='utf-8'):
                pass
        else:
            os.kill(holder['pid'], signal.SIGTERM)
        closed = False
        for _ in range(int((STOP_GRACE_SECONDS + 5) / 0.2)):
            if not pid_alive(holder['pid']):
                closed = True
                break
            time.sleep(0.2)
    stopped, busy = free_ports(ports)
    if stopped:
        print(f"Stopped {len(stopped)} leftover service{'s' if len(stopped) != 1 else ''} on ports {', '.join(map(str, ports))}.")
    for port in busy:
        print(f'Port {port} is still in use.')
    if closed is False:
        print('Job Apply did not close in time.')
        return 1
    if busy:
        return 1
    print('Job Apply is closed.' if closed or stopped else 'Job Apply is not running.')
    return 0


def prepare(args, status_path, dialog):
    """Everything before the servers start. Returns False, having said why, if they can't be started."""
    problem = node_problem()
    if problem:
        tell(problem, dialog)
        return False
    try:
        first_run_setup()
    except (OSError, subprocess.SubprocessError) as e:
        tell(f'Setup could not finish: {e}. Check your internet connection and try again.', dialog)
        return False

    stop_leftovers(status_path)
    for name, port in (('The server', args.server_port), ('The dashboard', args.dashboard_port)):
        if port_in_use(port):
            tell(f'{name} needs port {port}, but {who_uses_port(port)} is using it. Close that program, then open Job Apply again.', dialog)
            return False
    db_path = os.path.join(os.path.abspath(args.data_dir), 'jobs.db')
    if not set_up_admin(db_path, args.admin_name, args.admin_email, dialog):
        return False
    if args.gateway:
        if port_in_use(args.gateway_port):
            tell(f'The sign-in gateway needs port {args.gateway_port}, but {who_uses_port(args.gateway_port)} is using it. Job Apply starts without it; '
                 "Smart Filler's job-site accounts won't work until that program is closed and Job Apply is opened again.", dialog)
            args.gateway = False
        else:
            ask_admin_password(db_path, dialog)
    return True


def ask_admin_password(db_path, dialog):
    """The gateway's sign-in page and Smart Filler's download need the admin's password. Asked here until it is set or skipped."""
    from gateway import gateway as gw
    try:
        conn = sqlite3.connect(db_path, timeout=10)
        try:
            admin = conn.execute("SELECT id, email FROM users WHERE role = 'admin' AND (password_hash IS NULL OR password_hash IN ('', '!')) ORDER BY id LIMIT 1").fetchone()
        finally:
            conn.close()
    except sqlite3.Error:
        return
    if not admin:
        return
    asking = dialog and bool(sys.stdin) and sys.stdin.isatty()
    if not asking:
        print(f'Smart Filler\'s download page needs a password. Set yours with: python gateway/gateway.py set-password {admin[1]}', flush=True)
        return
    print('Set a password for the Smart Filler download page (press Enter to skip for now).', flush=True)
    try:
        while True:
            first = getpass.getpass(f'New password ({gw.PASSWORD_RULE}): ')
            if not first:
                return
            problem = gw.password_problem(first)
            if problem:
                print(problem, flush=True)
            elif getpass.getpass('Again: ') != first:
                print("They don't match.", flush=True)
            else:
                break
    except (EOFError, KeyboardInterrupt):
        return
    conn = sqlite3.connect(db_path, timeout=10)
    try:
        with conn:
            conn.execute('UPDATE users SET password_hash = ?, failed_sign_ins = 0, locked_until = NULL WHERE id = ?', (gw.hash_password(first), admin[0]))
    finally:
        conn.close()
    print('Password set.', flush=True)


def needs_admin(db_path):
    """True on a new install, whose database has no admin yet. A one-person database is the migration tool's to change."""
    try:
        conn = store.connect(db_path)
    except store.LegacyDatabase:
        return False
    try:
        return conn.execute("SELECT 1 FROM users WHERE role = 'admin'").fetchone() is None
    finally:
        conn.close()


def make_admin(db_path, name, email):
    """The new admin's id, or None when the database has one already."""
    conn = store.connect(db_path)
    try:
        return store.first_admin(conn, name, email)
    finally:
        conn.close()


def set_up_admin(db_path, name, email, dialog):
    """Nobody may open a new install until it has an admin, so the person starting it becomes that admin: asked in this
    window, or given with --admin-name and --admin-email. Returns False, having said why, if that can't be done."""
    if not needs_admin(db_path):
        return True
    asking = bool(sys.stdin) and sys.stdin.isatty()
    name, email = (name or '').strip(), (email or '').strip()
    if asking and not (name and '@' in email):
        print('This is a new install, and you will be its admin. Your name is shown across the app.', flush=True)
    try:
        while not (name and '@' in email):
            if not asking:
                tell('This is a new install, so it needs its admin. Open Job Apply from its window to give your name and '
                     'email, or start it with --admin-name "Your Name" --admin-email you@example.com.', dialog)
                return False
            name = name or input('Your name: ').strip()
            email = email if '@' in email else input('Your email: ').strip()
    except EOFError:
        tell('Job Apply needs its admin\'s name and email before it can start.', dialog)
        return False
    try:
        if make_admin(db_path, name, email):
            print(f'{name} is the admin of this Job Apply.', flush=True)
    except sqlite3.IntegrityError:
        tell(f'{email} has already asked for access here. Start Job Apply again and give another email.', dialog)
        return False
    return True


def gateway_enabled(config_path, no_gateway=False):
    """On unless --no-gateway or "gateway": false in the config (a machine where IIS or something else runs it)."""
    if no_gateway:
        return False
    try:
        with open(config_path, encoding='utf-8') as f:
            return json.load(f).get('gateway') is not False
    except (OSError, ValueError, AttributeError):
        return True


def gateway_port(config_path, given=None):
    """--gateway-port, else "ports": {"gateway": N} in the config, else 8470."""
    try:
        with open(config_path, encoding='utf-8') as f:
            saved = (json.load(f).get('ports') or {}).get('gateway')
    except (OSError, ValueError, AttributeError):
        saved = None
    return int(given or (saved if isinstance(saved, int) and 1024 <= saved <= 65535 else 8470))


def copy_ports(config_path, server_port=None, dashboard_port=None):
    """Each copy on a shared machine needs its own ports: "ports": {"server": 5071, "dashboard": 4174} in its config."""
    try:
        with open(config_path, encoding='utf-8') as f:
            ports = json.load(f).get('ports') or {}
    except (OSError, ValueError, AttributeError):
        ports = {}
    pick = lambda given, saved, default: int(given or (saved if isinstance(saved, int) and 1024 <= saved <= 65535 else default))
    return pick(server_port, ports.get('server'), 5070), pick(dashboard_port, ports.get('dashboard'), 4173)


def dashboard_link(url, config_path):
    """A one-time sign-in link to the dashboard, or the plain address if this copy has no key yet."""
    key = access_key.load(config_path)
    return access_key.open_link(url, key) if key else url


def main(argv=None):
    parser = argparse.ArgumentParser(description='Start, watch and close Job Apply.')
    parser.add_argument('--stop', action='store_true', help='close the running app')
    parser.add_argument('--no-browser', action='store_true', help="don't open anything or show dialogs")
    parser.add_argument('--server-port', type=int, help='default: "ports" in the config, else 5070')
    parser.add_argument('--dashboard-port', type=int, help='default: "ports" in the config, else 4173')
    parser.add_argument('--gateway-port', type=int, help='default: "ports" in the config, else 8470')
    parser.add_argument('--no-gateway', action='store_true', help="don't start the sign-in gateway (Smart Filler's job-site accounts need it)")
    parser.add_argument('--data-dir', default=os.path.join(ROOT, 'data'))
    parser.add_argument('--config', default=os.path.join(ROOT, 'private', 'config.json'))
    parser.add_argument('--admin-name', help="a new install's admin (asked in the window if not given); ignored once it has one")
    parser.add_argument('--admin-email', help="that admin's email")
    args = parser.parse_args(argv)
    args.server_port, args.dashboard_port = copy_ports(args.config, args.server_port, args.dashboard_port)
    args.gateway_port = gateway_port(args.config, args.gateway_port)
    args.gateway = gateway_enabled(args.config, args.no_gateway)
    dialog = not args.no_browser

    data_dir = os.path.abspath(args.data_dir)
    os.makedirs(os.path.join(data_dir, 'logs'), exist_ok=True)
    lock = Lock(os.path.join(data_dir, 'app.lock'))
    status_path = os.path.join(data_dir, 'app-status.json')
    close_request = os.path.join(data_dir, 'app-close-request')
    dashboard_url = f'http://127.0.0.1:{args.dashboard_port}/'

    if args.stop:
        return stop_running(lock, close_ports(args, status_path))

    # Taken before setup: a first run installs for minutes, and a second launch then must not install alongside it.
    try:
        holder = lock.acquire(url=dashboard_url)
    except UnknownIdentity as e:
        tell(str(e), dialog)
        return 1
    if holder:
        url = holder.get('url', dashboard_url)
        if port_in_use(urlparse(url).port or args.dashboard_port):
            print('Job Apply is already running. Opening it.')
            if not args.no_browser:
                webbrowser.open(dashboard_link(url, args.config))
        else:
            print('Job Apply is already starting in its other window. The dashboard opens from there when it is ready.')
        return 0

    ready = False
    try:
        try:
            os.remove(close_request)
        except FileNotFoundError:
            pass
        ready = prepare(args, status_path, dialog)
    finally:
        if not ready:
            lock.release()
    if not ready:
        return 1

    # Every part gets this copy's key; the server and dashboard refuse requests without it.
    key_env = {'JOB_APPLY_KEY': access_key.load(args.config, create=True)}
    logs = os.path.join(data_dir, 'logs')
    services = [
        Service('Server', [VENV_PYTHON, os.path.join(ROOT, 'server', 'server.py')], os.path.join(logs, 'server.log'), port=args.server_port,
                env={'PORT': str(args.server_port), 'JOB_APPLY_CONFIG': os.path.abspath(args.config), 'PYTHONUNBUFFERED': '1', **key_env}),
        Service('Dashboard', ['node', os.path.join(ROOT, 'finder', 'src', 'cli.js'), 'ui', '--no-open', '--port', str(args.dashboard_port), '--db', os.path.join(data_dir, 'jobs.db')],
                os.path.join(logs, 'dashboard.log'), port=args.dashboard_port, cwd=os.path.join(ROOT, 'finder'),
                env={'NODE_NO_WARNINGS': '1', 'JOB_APPLY_CONFIG': os.path.abspath(args.config), **key_env}),
    ]
    if args.gateway:
        services.append(Service('Gateway', [VENV_PYTHON, os.path.join(ROOT, 'gateway', 'gateway.py'), '--db', os.path.join(data_dir, 'jobs.db'), 'serve',
                                            '--public-origin', f'http://localhost:{args.gateway_port}', '--redirect-host', '127.0.0.1',
                                            '--listen', f'127.0.0.1:{args.gateway_port}', '--dashboard-port', str(args.dashboard_port)],
                                os.path.join(logs, 'gateway.log'), port=args.gateway_port,
                                env={'JOB_APPLY_CONFIG': os.path.abspath(args.config), 'PYTHONUNBUFFERED': '1'}))

    stopping = {'reason': None}
    def request_stop(signum, _frame):
        stopping['reason'] = signal.Signals(signum).name
    for sig in STOP_SIGNALS:
        signal.signal(sig, request_stop)  # Ctrl+C, the Stop script, or the terminal window being closed

    started = time.time()
    def publish():
        # Only what the dashboard shows about the app: failing to write it must never close the app.
        try:
            write_json(status_path, {'pid': os.getpid(), 'startedAt': started, 'updatedAt': time.time(), 'url': dashboard_url,
                                     'services': [s.status() for s in services], 'checks': setup_checks(args.config)})
        except OSError as e:
            print(f'{time.strftime("%H:%M:%S")} Could not update the app status file ({e}); trying again shortly.', flush=True)

    try:
        for service in services:
            service.start()
        publish()
        def watch():
            for service in services:
                message = service.check()
                if message:
                    print(f'{time.strftime("%H:%M:%S")} {message}', flush=True)
            publish()
        if args.gateway and not wait_for_ports([services[-1]], watch=watch):  # the gateway answers in a second or two; the others can take long
            print(f'Smart Filler download (for job-site accounts): http://localhost:{args.gateway_port}/gateway/extension', flush=True)
        slow = wait_for_ports(services, watch=watch)
        if slow:
            print(f"Still waiting for: {', '.join(s.name for s in slow)}. Its log is in {logs}", flush=True)
        else:
            print(f'Job Apply is running at {dashboard_url}\nLeave this window open. Use "Close app" on the dashboard, or press Ctrl+C here, to close it.', flush=True)
        if not args.no_browser:
            webbrowser.open(dashboard_link(dashboard_url, args.config))
            show_extension_help(data_dir)

        while not stopping['reason'] and not os.path.exists(close_request):
            for service in services:
                message = service.check()
                if message:
                    print(f'{time.strftime("%H:%M:%S")} {message}', flush=True)
            publish()
            time.sleep(POLL_SECONDS)
    finally:
        print('Closing Job Apply...', flush=True)
        for sig in STOP_SIGNALS:
            signal.signal(sig, signal.SIG_IGN)  # a second Ctrl+C mustn't leave things half closed
        forced = stop_all(services)
        if forced:
            print(f"Had to force these closed: {', '.join(forced)}", flush=True)
        for path in (status_path, close_request):
            try:
                os.remove(path)
            except FileNotFoundError:
                pass
        lock.release()
        print('Job Apply is closed. You can close this window.', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
