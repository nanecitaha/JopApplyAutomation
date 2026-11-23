#!/bin/bash
# syntax-check: a quick check that JavaScript and Python files parse. The project has no linter,
# so format-after-edit runs this on each edited file (LINT_CMD in .claude/hooks/kit.conf), and
# CI runs it on every file.
# Usage: .claude/scripts/syntax-check.sh [file ...]   (no files: every tracked .js/.mjs/.cjs/.py file)
set -u
cd "$(git rev-parse --show-toplevel)" || exit 1
set -f
if [ $# -eq 0 ]; then
  # shellcheck disable=SC2046
  set -- $(git ls-files '*.js' '*.mjs' '*.cjs' '*.py')
fi
set +f

bad=0
for f in "$@"; do
  case "$f" in
    *.py) out="$(python3 -c 'import ast, sys; ast.parse(open(sys.argv[1], encoding="utf-8").read(), sys.argv[1])' "$f" 2>&1)" ;;
    *.js | *.mjs | *.cjs) out="$(node --check "$f" 2>&1)" ;;
    *) continue ;;
  esac || {
    bad=$((bad + 1))
    printf 'Syntax error in %s:\n%s\n' "$f" "$out"
  }
done
[ "$bad" -eq 0 ]
