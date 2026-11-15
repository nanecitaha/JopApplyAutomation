"""Load an exported answer bank JSON into one person's bank. Existing entries are replaced by the file's version of them.
Usage: python server/import_bank.py private/answer-bank.json [--email person@example.com]
Without --email it is the admin's bank. Name entries are locked: only the admin's own import changes theirs."""
import argparse
import json

import server
import store

if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    p.add_argument('file')
    p.add_argument('--email')
    a = p.parse_args()
    with open(a.file, encoding='utf-8') as f:
        entries = json.load(f)['entries']
    conn = store.connect(server.DB_PATH)
    who = (conn.execute("SELECT id, role FROM users WHERE email = ? AND status = 'approved'", (a.email,)).fetchone() if a.email
           else conn.execute("SELECT id, role FROM users WHERE role = 'admin' AND status = 'approved' ORDER BY created_at LIMIT 1").fetchone())
    if not who:
        raise SystemExit('No approved person with that email.' if a.email else 'No admin yet. Run the migration first.')
    conn.uid = who['id']
    locked = store.upsert_bank(conn, [{**e, 'id': entry_id} for entry_id, e in entries.items()], admin=who['role'] == 'admin')
    total = conn.execute('SELECT COUNT(*) AS n FROM answer_bank WHERE user_id = ?', (who['id'],)).fetchone()['n']
    print(f'Imported {len(entries) - len(locked)} entries. The bank now has {total}.'
          + (f' Left as they are (locked): {", ".join(locked)}.' if locked else ''))
