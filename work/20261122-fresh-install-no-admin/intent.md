---
id: 20261122-fresh-install-no-admin
title: A new install can't open its own dashboard
type: bugfix
status: ready
originator: bug-hunt
created: 2026-11-22
---

# Intent: A new install can't open its own dashboard

## Problem
On a computer that has never run Job Apply, the first start can't be used. The launcher starts everything, but the
dashboard refuses its own sign-in link with "Open Job Apply to use the dashboard", and the server refuses the
extension's access key. The README says the first start "opens the dashboard signed in".

The cause: since the several-people change, the dashboard and server only let in an approved admin, and nothing makes
one in a new database.
- `finder/src/ui.js:531-532`: the sign-in link (`/open`) is refused when there is no admin.
- `finder/src/ui.js:732-733` and `server/store.py:173-175`: the access key is only given to an existing admin.
- The only places that add an admin are `server/multi_user_migrate.py`, which refuses a database that is already in
  the several-people shape (every new database is), and the gateway's Request access page, which adds a *pending
  user* that only an admin can approve.

The owner's own install works because it was migrated from the old one-person database. Anyone setting up a new
computer (a Windows VPS, a new person's own copy, a reinstall after losing `data/`) is stuck.

**Steps to reproduce**
1. Start Job Apply with an empty data folder (`python3 launcher.py`, or double-click **Job Apply**).
2. Open the dashboard with the link the launcher makes.

**What happens:** the link answers 401 and shows "Open Job Apply to use the dashboard". The server answers 401 to the
access key. The database has no admin.

**What should happen:** the dashboard opens signed in, and the extension's key works, as on the owner's machine.

**Reproduction** (run from the repo root; it uses its own temp folder and ports 5171/4274, and changes nothing else):

```bash
#!/bin/bash
set -u
T=$(mktemp -d); mkdir -p "$T/data"
python3 - "$T" <<'PY'
import json, sys, os
t = sys.argv[1]
c = json.load(open('config.example.json'))
c['db_path'] = os.path.join(t, 'data', 'jobs.db'); c['output_dir'] = os.path.join(t, 'data', 'resumes')
json.dump(c, open(os.path.join(t, 'config.json'), 'w'))
PY
env -u ANTHROPIC_API_KEY -u JOB_APPLY_KEY python3 launcher.py --no-browser --config "$T/config.json" --data-dir "$T/data" --server-port 5171 --dashboard-port 4274 > "$T/launcher.log" 2>&1 &
for i in $(seq 1 40); do grep -q 'is running at' "$T/launcher.log" && break; sleep 1; done
grep 'is running at' "$T/launcher.log"
LINK=$(env -u JOB_APPLY_KEY python3 -c "import launcher,sys; print(launcher.dashboard_link('http://127.0.0.1:4274/', sys.argv[1]))" "$T/config.json")
echo "Sign-in link answer: $(curl -s -o /dev/null -w '%{http_code}' "$LINK")   (200 expected)"
echo "Server with the access key (the extension's key): $(curl -s -o /dev/null -w '%{http_code}' -H "X-Job-Apply-Key: $(cat "$T/access-key")" http://127.0.0.1:5171/spend)   (200 expected)"
echo "Admins in the new database: $(sqlite3 "$T/data/jobs.db" "SELECT COUNT(*) FROM users WHERE role='admin'")"
env -u JOB_APPLY_KEY python3 launcher.py --stop --config "$T/config.json" --data-dir "$T/data" | tail -1
echo "Migration tool on it:"; server/venv/bin/python -m server.multi_user_migrate --db "$T/data/jobs.db" --admin-name Test --admin-email test@example.com 2>&1 | tail -1
rm -rf "$T"
```

Output on `main` (5d38830):

```
Job Apply is running at http://127.0.0.1:4274/
Sign-in link answer: 401   (200 expected)
Server with the access key (the extension's key): 401   (200 expected)
Admins in the new database: 0
Job Apply is closed.
Migration tool on it:
This database is already in the several-people shape. Nothing was changed.
```

Control: the same `/spend` call with the key, on a database that has an approved admin, answers 200.

## Proposed outcome
The first start on a new computer gives the person running it an admin account, so the dashboard opens signed in and
the extension's key works. A database that already has an admin is left as it is.

## Affected users and systems
Anyone installing Job Apply fresh. Launcher, dashboard sign-in (`finder/src/ui.js`), server key check
(`server/store.py`), the `users` table.

## Constraints
- Never add a second admin to a database that already has one.
- The admin's name is shown across the app (gateway, billing, name answers), so it should be their real name.
- Don't weaken the gateway's sign-in or the one-time link.

## Out of scope
- Changing how other people request and get access through the gateway.

## Open questions
- Where the first admin's name and email come from: asked on the first start (dashboard or launcher window), or read
  from `private/config.json`.
