"""The copy's access key: a random secret every part of the app sends to the server and the dashboard.

On a shared machine other Windows (or macOS) accounts can reach 127.0.0.1 ports too, so the ports alone don't keep a
person's copy private. The key lives next to the config, in private/access-key, which only that account can read.
JOB_APPLY_KEY overrides it; the launcher sets that for everything it starts. Standard library only: the launcher uses
this before the server's packages are installed.
"""
import hashlib
import hmac
import os
import secrets
import time

HEADER = 'X-Job-Apply-Key'
OPEN_LINK_SECONDS = 120  # how long a link the launcher opens stays valid


def key_path(config_path):
    return os.path.join(os.path.dirname(os.path.abspath(config_path)), 'access-key')


def load(config_path, create=False):
    """The key, or None when there is none and create is False."""
    env = (os.environ.get('JOB_APPLY_KEY') or '').strip()
    if env:
        return env
    path = key_path(config_path)
    try:
        with open(path, encoding='utf-8') as f:
            key = f.read().strip()
        if key:
            return key
    except FileNotFoundError:
        pass
    if not create:
        return None
    key = secrets.token_urlsafe(32)
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:  # another part made it first
        return load(config_path, create=False)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        f.write(key + '\n')
    return key


def new_key():
    """A new random key for a person (shown to them once on their Account page; only its fingerprint is kept)."""
    return secrets.token_urlsafe(32)


def fingerprint(key):
    """What users.key_hash holds: the key's SHA-256. The key itself is never stored for anyone but the admin's copy."""
    return hashlib.sha256(str(key).encode()).hexdigest()


def matches(expected, given):
    return bool(expected) and bool(given) and hmac.compare_digest(expected.encode(), str(given).encode())


def sign(key, message):
    return hmac.new(key.encode(), message.encode(), hashlib.sha256).hexdigest()


def open_link(dashboard_url, key, now=None):
    """A link that signs the browser in to the dashboard once, so the key never sits in a bookmark or history."""
    t = str(int((time.time() if now is None else now) * 1000))
    return f"{dashboard_url.rstrip('/')}/open?t={t}&sig={sign(key, 'open:' + t)}"
