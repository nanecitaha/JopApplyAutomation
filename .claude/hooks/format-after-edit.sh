#!/bin/bash
# format-after-edit: right after Claude edits a code file, run the formatter on that one file,
# then the linter. Lint problems are shown to Claude (exit code 2) so it fixes them at once.
# It stays fast by checking only the changed file. The full test suite runs in CI and before a PR.
# Commands and file globs live in kit.conf (FORMAT_CMD, LINT_CMD, CODE_GLOBS).
HOOK_NAME="format-after-edit"
. "$(dirname "$0")/lib.sh"

[ -z "$FORMAT_CMD$LINT_CMD" ] && exit 0
path="$(target_path)"
[ -n "$path" ] && [ -f "$path" ] || exit 0
rel="$(rel_path "$path")"
if [ -n "$CODE_GLOBS" ] && ! matches_any "$rel" "$CODE_GLOBS"; then
  exit 0
fi

root="$(repo_root_of "$(dirname "$(abs_physical "$path")")")"
FILE="$path"
export FILE

if [ -n "$FORMAT_CMD" ]; then
  (cd "$root" && eval "$FORMAT_CMD") >/dev/null 2>&1 || true
fi

if [ -n "$LINT_CMD" ]; then
  if ! out="$(cd "$root" && eval "$LINT_CMD" 2>&1)"; then
    printf 'Lint problems in %s. Fix them before moving on:\n%s\n' "$rel" "$(printf '%s\n' "$out" | head -40)" >&2
    exit 2
  fi
fi

exit 0
