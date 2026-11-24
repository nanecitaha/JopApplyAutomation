#!/bin/bash
# block-secrets: keeps credentials out of the files the agent writes and the commands it runs,
# and keeps agents away from secret files (.env, ~/.ssh, ~/.aws/credentials, .netrc).
# Runs before every Bash, Edit, Write, MultiEdit and NotebookEdit call.
HOOK_NAME="block-secrets"
. "$(dirname "$0")/lib.sh"

# Shapes of common credentials. Messages never repeat the matched text.
SECRET_RE='AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|-----BEGIN ([A-Z]+ )?PRIVATE KEY-----|gh[opsur]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,}|sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,}|sk_live_[0-9A-Za-z]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}'
# Secret files. Placeholder files such as .env.example are removed before this check.
SECRET_FILE_RE='(^|[^A-Za-z0-9_.])\.env(\.[A-Za-z0-9_-]+)?([^A-Za-z0-9_.-]|$)|(^|[^A-Za-z0-9_])\.ssh/|\.aws/credentials|(^|[^A-Za-z0-9_])\.netrc([^A-Za-z0-9_]|$)|(^|[^A-Za-z0-9_])\.pgpass([^A-Za-z0-9_]|$)'

tool="$(field tool_name)"
case "$tool" in
  Bash)
    cmd="$(field tool_input.command)"
    [ -z "$cmd" ] && exit 0
    if printf '%s' "$cmd" | grep -Eq -e "$SECRET_RE"; then
      block "a command that contains what looks like a credential" "Never put secrets in commands. Ask the owner to store the value as an environment variable or a GitHub secret themselves."
    fi
    scan="$(printf '%s' "$cmd" | sed -E 's/\.env\.(example|sample|template|dist)//g')"
    if printf '%s' "$scan" | grep -Eq -e "$SECRET_FILE_RE"; then
      block "a command that touches a secret file (.env, ~/.ssh, ~/.aws/credentials, .netrc)" "Agents never read or change secret files. Use .env.example for placeholder names, and ask the owner if the app needs a real value."
    fi
    ;;
  Edit|Write|MultiEdit|NotebookEdit)
    path="$(target_path)"
    base="${path##*/}"
    case "$base" in
      .env.example|.env.sample|.env.template|.env.dist) ;;
      .env|.env.*)
        block "writing $base" "Secret files belong to the owner. Put placeholder names in .env.example and ask the owner to fill in the real values."
        ;;
    esac
    if new_text | grep -Eq -e "$SECRET_RE"; then
      block "writing what looks like a credential into $(rel_path "$path")" "Read the value from an environment variable instead, put a placeholder in .env.example, and ask the owner to store the real secret."
    fi
    ;;
esac

exit 0
