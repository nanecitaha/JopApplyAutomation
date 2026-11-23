#!/bin/bash
# run-one-test: runs one test by its id. The evidence check uses it (TEST_ONE_CMD in
# .claude/hooks/kit.conf) to re-run every test the verifier cites.
# Ids:
#   <test file>::<test name>   one test,      e.g. finder/test/queue.test.js::saves the queue order
#                                             e.g. server/test_server.py::ServerTests.test_health
#   <test file>                the whole file
# A name that matches no test counts as a failure, so a made-up test id can't pass.
set -u
id="${1:-${TEST:-}}"
if [ -z "$id" ]; then
  echo "usage: run-one-test.sh '<test file>[::<test name>]'"
  exit 2
fi
cd "$(git rev-parse --show-toplevel)" || exit 1
file="${id%%::*}"
name=""
case "$id" in *::*) name="${id#*::}" ;; esac
if [ ! -f "$file" ]; then
  echo "No such test file: $file"
  exit 1
fi

case "$file" in
  */test/*.js | */test/*.mjs | */test/*.cjs)
    # Node parts (finder, accounts, smart-filler): node's built-in test runner, run from the part's folder.
    part="${file%%/*}"
    rel="${file#*/}"
    if [ -n "$name" ]; then
      out="$(cd "$part" && node --test --test-force-exit --test-reporter=tap --test-name-pattern="$name" "$rel" 2>&1)"
    else
      out="$(cd "$part" && node --test --test-force-exit --test-reporter=tap "$rel" 2>&1)"
    fi
    code=$?
    printf '%s\n' "$out" | tail -25
    [ "$code" -ne 0 ] && exit "$code"
    if ! printf '%s\n' "$out" | grep -Eq '^# pass [1-9]'; then
      echo "No test matched: $id"
      exit 1
    fi
    # When no name matches, node still reports the file itself as one passing test, so
    # require a passing result that is a real test, not just the file.
    if [ -n "$name" ] && [ -z "$(printf '%s\n' "$out" | sed -nE 's/^[[:space:]]*ok [0-9]+ - (.*)$/\1/p' | grep -vxF -- "$rel" | head -1)" ]; then
      echo "No test matched: $id"
      exit 1
    fi
    ;;
  *.js | *.mjs | *.cjs)
    # A plain test script, such as filler/test-harness/match-tests.js.
    node "$file"
    ;;
  server/*.py)
    # The server's tests come in two styles. Most import the server's modules directly and run
    # through discovery, as in the README. A test that imports "from server import ..." runs as a
    # package module from the project folder instead.
    py=python3
    [ -x server/venv/bin/python ] && py=server/venv/bin/python
    mod="$(basename "$file" .py)"
    if grep -qE '^(from server import|from server\.|import server\.)' "$file"; then
      "$py" -m unittest "server.$mod${name:+.$name}"
    elif [ -n "$name" ]; then
      "$py" -m unittest discover -s server -p "$mod.py" -k "$name"
    else
      "$py" -m unittest discover -s server -p "$mod.py"
    fi
    ;;
  *.py)
    # test_launcher.py and gateway/test_gateway.py run as modules from the project folder.
    mod="$(printf '%s' "${file%.py}" | tr / .)"
    python3 -m unittest "$mod${name:+.$name}"
    ;;
  *)
    echo "Don't know how to run $file"
    exit 1
    ;;
esac
