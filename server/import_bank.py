"""Load an exported answer bank JSON into the database. Existing entries are replaced by the file's version of them.
Usage: python server/import_bank.py private/answer-bank.json"""
import json
import sys

import server
import store

if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    with open(sys.argv[1], encoding='utf-8') as f:
        entries = json.load(f)['entries']
    conn = store.connect(server.DB_PATH)
    store.upsert_bank(conn, [{**e, 'id': entry_id} for entry_id, e in entries.items()])
    total = conn.execute('SELECT COUNT(*) AS n FROM answer_bank').fetchone()['n']
    print(f'Imported {len(entries)} entries. The bank now has {total}.')
