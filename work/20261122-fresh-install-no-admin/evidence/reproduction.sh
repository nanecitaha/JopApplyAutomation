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
env -u ANTHROPIC_API_KEY -u JOB_APPLY_KEY python3 launcher.py --no-browser --admin-name "Test Person" --admin-email test@example.com --config "$T/config.json" --data-dir "$T/data" --server-port 5171 --dashboard-port 4274 > "$T/launcher.log" 2>&1 &
for i in $(seq 1 40); do grep -q 'is running at' "$T/launcher.log" && break; sleep 1; done
grep 'is running at' "$T/launcher.log"
LINK=$(env -u JOB_APPLY_KEY python3 -c "import launcher,sys; print(launcher.dashboard_link('http://127.0.0.1:4274/', sys.argv[1]))" "$T/config.json")
echo "Sign-in link answer: $(curl -s -o /dev/null -w '%{http_code}' "$LINK")   (200 expected)"
echo "Server with the access key (the extension's key): $(curl -s -o /dev/null -w '%{http_code}' -H "X-Job-Apply-Key: $(cat "$T/access-key")" http://127.0.0.1:5171/spend)   (200 expected)"
echo "Admins in the new database: $(sqlite3 "$T/data/jobs.db" "SELECT COUNT(*) FROM users WHERE role='admin'")"
env -u JOB_APPLY_KEY python3 launcher.py --stop --config "$T/config.json" --data-dir "$T/data" | tail -1
echo "Migration tool on it:"; server/venv/bin/python -m server.multi_user_migrate --db "$T/data/jobs.db" --admin-name Test --admin-email test@example.com 2>&1 | tail -1
rm -rf "$T"
