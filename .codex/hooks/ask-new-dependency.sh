#!/bin/bash
# ask-new-dependency: adding a library is a decision, not a detail. A command that adds a new
# package needs the owner's click. Installing what the project already lists goes through
# without asking: pip install -r ..., npm install or npm ci with no package name, pip install -e .
# Runs before every Bash command. Direct edits to the dependency files (requirements.txt,
# pyproject.toml, package.json ...) are covered by PROTECTED_ASK in kit.conf.
HOOK_NAME="ask-new-dependency"
. "$(dirname "$0")/lib.sh"

cmd="$(field tool_input.command)"
[ -z "$cmd" ] && exit 0

re_add='(^|[[:space:](])((npm|pnpm|yarn|bun)[[:space:]]+(install|i|add)|pip3?[[:space:]]+install|python3?[[:space:]]+-m[[:space:]]+pip[[:space:]]+install|uv[[:space:]]+add|uv[[:space:]]+pip[[:space:]]+install|poetry[[:space:]]+add|pipenv[[:space:]]+install|cargo[[:space:]]+add|go[[:space:]]+get|gem[[:space:]]+install|brew[[:space:]]+install)([[:space:]]|$)'

segments="$(printf '%s\n' "$cmd" | awk '{ gsub(/&&|\|\||;|\|/, "\n"); print }')"
while IFS= read -r seg; do
  [[ $seg =~ $re_add ]] || continue
  verb="${BASH_REMATCH[2]}"
  rest="${seg#*"$verb"}"
  pkgs=""
  skip=0
  set -f
  for w in $rest; do
    if [ "$skip" -eq 1 ]; then skip=0; continue; fi
    case "$w" in
      '>'*|'<'*|[0-9]'>'*) break ;;
      -r|--requirement|-c|--constraint|-e|--editable|-f|--find-links|-i|--index-url|--extra-index-url|-t|--target|--prefix|-w|--workspace|--registry) skip=1 ;;
      -*) ;;
      .|./*|pip|setuptools|wheel) ;;
      *) pkgs="$pkgs $w" ;;
    esac
  done
  set +f
  if [ -n "$pkgs" ]; then
    ask "This adds a new library or tool:$pkgs. New libraries are your decision. Approve only if the spec or plan calls for it."
  fi
done <<< "$segments"

exit 0
