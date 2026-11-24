"""Acceptance tests for work item 20261123-local-gateway, the gateway side (AC-7, AC-8).
Spec: work/20261123-local-gateway/spec.md. The real gateway.py is started as a program with a temp config, a temp database
and a test person. Nothing in private/ or data/ is used.

Run from the project folder: python3 -m unittest gateway.test_acceptance_20261123_local_gateway
"""
import http.client
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    from gateway import gateway as gw
except ImportError:
    import gateway as gw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REFUSAL = '--public-origin must be an https:// address.'


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.db = os.path.join(self.dir, 'jobs.db')
        gw.People(self.db).conn.close()
        self.config = os.path.join(self.dir, 'config.json')
        with open(self.config, 'w', encoding='utf-8') as f:
            json.dump({'db_path': self.db, 'ports': {'server': free_port(), 'dashboard': free_port()}}, f)
        self.env = {k: v for k, v in os.environ.items() if k not in ('JOB_APPLY_KEY', 'JOB_APPLY_GATEWAY_SECRET', 'JOB_APPLY_USER')}
        self.env['JOB_APPLY_CONFIG'] = self.config
        self.procs = []
        self.addCleanup(self.stop)

    def stop(self):
        for p in self.procs:
            if p.poll() is None:
                p.kill()
                p.wait(10)

    def serve(self, origin, port, *more):
        p = subprocess.Popen([sys.executable, os.path.join(ROOT, 'gateway', 'gateway.py'), '--db', self.db, 'serve',
                              '--listen', f'127.0.0.1:{port}', '--public-origin', origin, *more],
                             cwd=ROOT, env=self.env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        self.procs.append(p)
        return p

    def wait_listening(self, p, port):
        end = time.time() + 30
        while time.time() < end:
            if p.poll() is not None:
                return False, p.stdout.read()
            try:
                socket.create_connection(('127.0.0.1', port), timeout=1).close()
                return True, ''
            except OSError:
                time.sleep(0.1)
        return False, 'did not start in 30 seconds'


class OriginRule(Base):
    def test_ac7_the_local_address_starts(self):
        port = free_port()
        p = self.serve(f'http://localhost:{port}', port)
        ok, output = self.wait_listening(p, port)
        self.assertTrue(ok, f'the gateway refused http://localhost:{port}: {output}')

    def test_ac7_other_http_addresses_are_still_refused_with_the_same_message(self):
        for origin in ('http://127.0.0.1:8470', 'http://[::1]:8470', 'http://jobs.example.com', 'http://localhost.example.com'):
            with self.subTest(origin=origin):
                p = self.serve(origin, free_port())
                out, _ = p.communicate(timeout=30)
                self.assertNotEqual(p.returncode, 0)
                self.assertIn(REFUSAL, out)

    def test_ac7_an_https_address_still_starts(self):
        port = free_port()
        p = self.serve('https://jobs.example.com', port)
        ok, output = self.wait_listening(p, port)
        self.assertTrue(ok, output)


class HostCheck(Base):
    def get(self, port, host, path='/gateway/login'):
        conn = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
        conn.request('GET', path, headers={'Host': host, 'Accept': 'text/html'})
        res = conn.getresponse()
        body = res.read()
        conn.close()
        return res.status, dict(res.getheaders()), body

    def test_ac8_only_the_local_name_is_served(self):
        port = free_port()
        p = self.serve(f'http://localhost:{port}', port, '--redirect-host', '127.0.0.1')
        ok, output = self.wait_listening(p, port)
        self.assertTrue(ok, f'the gateway did not start with the local address: {output}')
        status, _, _ = self.get(port, f'localhost:{port}')
        self.assertEqual(status, 200)
        status, headers, _ = self.get(port, f'127.0.0.1:{port}')
        self.assertEqual((status, headers.get('Location')), (301, f'http://localhost:{port}/gateway/login'))
        for host in ('evil.example:%d' % port, 'localhost:9999'):
            with self.subTest(host=host):
                status, _, body = self.get(port, host)
                self.assertEqual((status, body), (421, b''))


if __name__ == '__main__':
    unittest.main()
