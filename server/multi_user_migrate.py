"""Turns a one-person database into the several-people shape, giving every row to the admin (docs/multi-user.md).

    python -m server.multi_user_migrate --db PATH --admin-name NAME --admin-email EMAIL

It never runs by itself. Before changing anything it:
  - refuses while Job Apply is running on that database (data/app.lock is held),
  - refuses a database that is already in the new shape,
  - makes a full backup next to the database (<name>.before-multi-user-<time>.db) and checks it.
Then it runs in one transaction: all of it or none of it. Afterwards it checks that every row is still there, that each
job's state moved to user_jobs, and that the database passes integrity_check. The admin's password is set separately
(gateway set-password), so this asks for none and prints none.
"""
import argparse
import datetime
import os
import sqlite3
import sys
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
DB_DIR = os.path.join(os.path.dirname(HERE), 'db')

# Rows per table that must be the same before and after.
KEPT = ['jobs', 'saved_searches', 'settings', 'application_runs', 'applications', 'application_answers',
        'answer_bank', 'resumes', 'ai_usage', 'ai_answers', 'accounts', 'queue_orders', 'queue_order_items',
        'job_details', 'company_names', 'boards']
# Columns the one-person app added to older databases as it grew (store.migrate did this on every start).
OLD_COLUMNS = [('applications', 'submitted_at'), ('resumes', 'context_key'), ('jobs', 'queue_position'), ('jobs', 'apply_checked_at')]
# Tables that carry user_id afterwards.
OWNED = ['saved_searches', 'settings', 'application_runs', 'applications', 'application_answers', 'answer_bank',
         'resumes', 'ai_usage', 'ai_answers', 'accounts', 'queue_orders', 'user_jobs']


def now():
    return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z'


def sql(name):
    with open(os.path.join(DB_DIR, name), encoding='utf-8') as f:
        return f.read()


def columns(conn, table):
    return {r[1] for r in conn.execute(f'PRAGMA table_info({table})')}


def counts(conn):
    """Rows in each kept table that exists (an older database can lack a newer table)."""
    have = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    return {t: conn.execute(f'SELECT COUNT(*) FROM {t}').fetchone()[0] for t in KEPT if t in have}


def app_running(db_path):
    """True when a launcher is running on this database: it holds data/app.lock next to it (launcher.Lock)."""
    root = os.path.dirname(HERE)
    if root not in sys.path:
        sys.path.append(root)
    import launcher
    return launcher.Lock(os.path.join(os.path.dirname(os.path.abspath(db_path)), 'app.lock')).holder() is not None


def backup(conn, db_path):
    stamp = datetime.datetime.now().strftime('%Y-%m-%d-%H%M%S')
    root, _ = os.path.splitext(db_path)
    path = f'{root}.before-multi-user-{stamp}.db'
    if os.path.exists(path):
        raise SystemExit(f'{path} already exists.')
    out = sqlite3.connect(path)
    with out:
        conn.backup(out)
    ok = out.execute('PRAGMA integrity_check').fetchone()[0]
    copied = counts(out)
    out.close()
    if ok != 'ok' or copied != counts(conn):
        raise SystemExit(f'The backup at {path} did not check out ({ok}). Nothing was changed.')
    return path


def migrate(db_path, admin_name, admin_email, admin_id=None, make_backup=True):
    """Returns (admin_id, backup_path, before_counts)."""
    if not os.path.exists(db_path):
        raise SystemExit(f'No database at {db_path}.')
    if app_running(db_path):
        raise SystemExit('Job Apply is running on this database. Close it (after checking nothing is running), then try again.')
    # autocommit=True: no hidden transactions, and executescript runs inside ours instead of committing it first.
    conn = sqlite3.connect(db_path, autocommit=True)
    try:
        conn.execute('PRAGMA foreign_keys = OFF')
        if 'user_id' in columns(conn, 'settings'):
            raise SystemExit('This database is already in the several-people shape. Nothing was changed.')
        # The backup comes before anything at all is written.
        backup_path = backup(conn, db_path) if make_backup else None
        # Bring an older database up to today's one-person shape first (the app does the same on start).
        conn.executescript(sql('schema-v1.sql'))
        for table, column in OLD_COLUMNS:
            if column not in columns(conn, table):
                conn.execute(f'ALTER TABLE {table} ADD COLUMN {column} ' + ('REAL' if column == 'queue_position' else 'TEXT'))
        before = counts(conn)
        jobs_state = conn.execute('SELECT url, status, manual_only, queue_position, source, search_url FROM jobs ORDER BY url').fetchall()
    except BaseException:
        conn.close()
        raise
    admin_id = admin_id or str(uuid.uuid4())
    try:
        conn.execute('BEGIN IMMEDIATE')
        conn.executescript('SAVEPOINT shape;' + sql('users.sql') + 'RELEASE shape;')
        conn.execute('INSERT INTO users (id, name, email, role, status, password_hash, created_at, decided_at, folder) '
                     "VALUES (?, ?, ?, 'admin', 'approved', '!', ?, ?, '.')", (admin_id, admin_name, admin_email, now(), now()))
        conn.execute('CREATE TEMP TABLE migration_admin (id TEXT NOT NULL)')
        conn.execute('INSERT INTO temp.migration_admin VALUES (?)', (admin_id,))
        conn.executescript('SAVEPOINT rows;' + sql('multi-user-migrate.sql') + 'RELEASE rows;')
        conn.executescript('SAVEPOINT rest;' + sql('schema.sql') + 'RELEASE rest;')  # tables added since, such as field_recipes
        conn.execute('DROP TABLE temp.migration_admin')
        after = counts(conn)
        problems = [f'{t}: {before[t]} rows before, {after[t]} after' for t in KEPT if before[t] != after[t]]
        moved = conn.execute('SELECT url, status, manual_only, queue_position, source, search_url FROM user_jobs '
                             'WHERE user_id = ? ORDER BY url', (admin_id,)).fetchall()
        if moved != jobs_state:
            problems.append("the jobs' state did not move to user_jobs one for one")
        for t in OWNED:
            if conn.execute(f'SELECT COUNT(*) FROM {t} WHERE user_id IS NOT ?', (admin_id,)).fetchone()[0]:
                problems.append(f'{t} has rows that are not the admin\'s')
        bad_keys = conn.execute('PRAGMA foreign_key_check').fetchall()
        if bad_keys:
            problems.append(f'{len(bad_keys)} rows point at rows that do not exist')
        if problems:
            raise RuntimeError('; '.join(problems))
        conn.execute('COMMIT')
    except BaseException:
        if conn.in_transaction:
            conn.execute('ROLLBACK')
        conn.close()
        raise
    ok = conn.execute('PRAGMA integrity_check').fetchone()[0]
    conn.close()
    if ok != 'ok':
        raise SystemExit(f'integrity_check says {ok}. Restore the backup: {backup_path}')
    return admin_id, backup_path, before


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    p.add_argument('--db', required=True)
    p.add_argument('--admin-name', required=True)
    p.add_argument('--admin-email', required=True)
    a = p.parse_args(argv)
    admin_id, backup_path, before = migrate(a.db, a.admin_name, a.admin_email)
    print(f'Done. Every row now belongs to {a.admin_name} ({admin_id}).')
    print(f'Backup: {backup_path}')
    print('Rows kept: ' + ', '.join(f'{t} {n}' for t, n in before.items()))
    print('Next: set the admin password with gateway set-password.')


if __name__ == '__main__':
    sys.exit(main())
