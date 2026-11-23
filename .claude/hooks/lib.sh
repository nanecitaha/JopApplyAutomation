#!/bin/bash
# Shared helpers for the AI-native SDLC kit hooks. Each hook sources this file; it is never run on its own.
# It reads the hook's JSON input once, loads kit.conf, and provides small helpers.
# Keep it compatible with macOS's bash 3.2 (no associative arrays, no ${var,,}, no mapfile).

HOOK_INPUT="$(cat)"
HOOKS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Defaults. kit.conf (next to this file) overrides them.
MAIN_BRANCHES="main master"
PROTECTED_BLOCK=""
PROTECTED_ASK=""
TEST_PATTERNS=""
CODE_GLOBS=""
FORMAT_CMD=""
LINT_CMD=""
MAX_BUILDERS=3
# shellcheck source=/dev/null
[ -f "$HOOKS_DIR/kit.conf" ] && . "$HOOKS_DIR/kit.conf"

if command -v jq >/dev/null 2>&1; then
  KIT_JSON=jq
elif command -v python3 >/dev/null 2>&1; then
  KIT_JSON=python3
else
  printf 'BLOCKED by %s: the kit hooks need jq or python3 to read their input.\nHow to proceed: ask the owner to install jq (brew install jq).\n' "${HOOK_NAME:-kit hook}" >&2
  exit 2
fi

# field <dotted.path>: print one value from the hook input, or nothing when it is missing.
field() {
  if [ "$KIT_JSON" = jq ]; then
    printf '%s' "$HOOK_INPUT" | jq -r --arg p "$1" \
      'getpath($p | split(".")) // empty | if type == "string" then . else tojson end' 2>/dev/null
  else
    printf '%s' "$HOOK_INPUT" | python3 -c '
import json, sys
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
for k in sys.argv[1].split("."):
    d = d.get(k) if isinstance(d, dict) else None
if d is not None:
    print(d if isinstance(d, str) else json.dumps(d))
' "$1"
  fi
}

# new_text: all the text an Edit, Write, MultiEdit or NotebookEdit call would put into a file.
new_text() {
  if [ "$KIT_JSON" = jq ]; then
    printf '%s' "$HOOK_INPUT" | jq -r \
      '.tool_input // {} | [.content, .new_string, .new_source, ((.edits // [])[] | .new_string)] | map(select(type == "string")) | join("\n")' 2>/dev/null
  else
    printf '%s' "$HOOK_INPUT" | python3 -c '
import json, sys
try:
    t = json.load(sys.stdin).get("tool_input") or {}
except Exception:
    sys.exit(0)
parts = [t.get("content"), t.get("new_string"), t.get("new_source")]
parts += [e.get("new_string") for e in (t.get("edits") or []) if isinstance(e, dict)]
print("\n".join(p for p in parts if isinstance(p, str)))
'
  fi
}

# target_path: the file an editing tool is about to touch.
target_path() {
  local p
  p="$(field tool_input.file_path)"
  [ -z "$p" ] && p="$(field tool_input.notebook_path)"
  printf '%s' "$p"
}

PROJECT_ROOT="${CLAUDE_PROJECT_DIR:-}"
[ -z "$PROJECT_ROOT" ] && PROJECT_ROOT="$(field cwd)"
[ -z "$PROJECT_ROOT" ] && PROJECT_ROOT="$PWD"

# existing_dir <path>: the nearest directory at or above <path> that exists.
existing_dir() {
  local d="$1"
  [ -z "$d" ] && d="."
  while [ ! -d "$d" ]; do d="$(dirname "$d")"; done
  printf '%s' "$d"
}

# abs_physical <path>: absolute path with symlinks resolved, even if the file does not exist yet.
abs_physical() {
  local p="$1" d rest=""
  case "$p" in /*) ;; *) p="$PROJECT_ROOT/$p" ;; esac
  d="$(dirname "$p")"
  while [ ! -d "$d" ]; do rest="/$(basename "$d")$rest"; d="$(dirname "$d")"; done
  printf '%s%s/%s' "$(cd "$d" && pwd -P)" "$rest" "$(basename "$p")"
}

# repo_root_of <dir>: the git work tree that contains <dir> (a worktree counts as its own root).
repo_root_of() {
  local d
  d="$(existing_dir "$1")"
  git -C "$d" rev-parse --show-toplevel 2>/dev/null || (cd "$(existing_dir "$PROJECT_ROOT")" && pwd -P)
}

# rel_path <path>: <path> relative to the root of the repo it lives in.
rel_path() {
  local a r
  a="$(abs_physical "$1")"
  r="$(repo_root_of "$(dirname "$a")")"
  case "$a" in
    "$r"/*) printf '%s' "${a#"$r"/}" ;;
    *) printf '%s' "$a" ;;
  esac
}

# matches_any <subject> "<glob> <glob> ...": true if any glob matches.
matches_any() {
  local subject="$1" pat
  set -f
  for pat in $2; do
    # shellcheck disable=SC2254
    case "$subject" in $pat) set +f; return 0 ;; esac
  done
  set +f
  return 1
}

current_branch() { git -C "$(existing_dir "$1")" rev-parse --abbrev-ref HEAD 2>/dev/null; }
is_main_branch() { [ -n "$1" ] && matches_any "$1" "$MAIN_BRANCHES"; }

# main_ref <repo dir>: the main branch to compare against (origin/main if present, else local main).
main_ref() {
  local b
  set -f
  for b in $MAIN_BRANCHES; do
    if git -C "$1" rev-parse --verify -q "refs/remotes/origin/$b" >/dev/null; then
      set +f; printf 'origin/%s' "$b"; return 0
    fi
  done
  for b in $MAIN_BRANCHES; do
    if git -C "$1" rev-parse --verify -q "refs/heads/$b" >/dev/null; then
      set +f; printf '%s' "$b"; return 0
    fi
  done
  set +f
  return 1
}

# locked_tests <repo root>: files added by this branch's "test: acceptance tests for <id>" and
# "test: failing test for <id>" commits. Those tests define "done", so they stay unchanged.
locked_tests() {
  local ref base
  ref="$(main_ref "$1")" || return 0
  base="$(git -C "$1" merge-base HEAD "$ref" 2>/dev/null)" || return 0
  git -C "$1" log --format= --name-only -E \
    --grep='^test: (acceptance tests|failing test) for ' "$base..HEAD" 2>/dev/null |
    grep -v -e '^work/' -e '^$' | sort -u
}

# block <what was stopped> <how to proceed>: stop the tool call and tell Claude why (exit code 2).
block() {
  printf 'BLOCKED by %s: %s\nHow to proceed: %s\n' "${HOOK_NAME:-kit hook}" "$1" "$2" >&2
  exit 2
}

# ask <reason>: let the call through only if the owner clicks approve.
ask() {
  if [ "$KIT_JSON" = jq ]; then
    jq -n --arg r "$1" \
      '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: $r}}'
  else
    python3 -c 'import json, sys; print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "ask", "permissionDecisionReason": sys.argv[1]}}))' "$1"
  fi
  exit 0
}
