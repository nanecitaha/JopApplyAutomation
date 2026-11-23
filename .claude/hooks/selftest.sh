#!/bin/bash
# selftest: proves each guardrail hook and the evidence check block what they should and let
# normal work through. Run it from the project root: .claude/hooks/selftest.sh
# It works in throwaway git repos, so it never touches the project itself.
set -u

SRC="$(cd "$(dirname "$0")" && pwd)"
SCRIPTS="$(cd "$SRC/../scripts" 2>/dev/null && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
T="$(cd "$T" && pwd -P)"
R="$T/repo"

mkdir -p "$R/.claude/hooks" "$R/src" "$R/tests"
cp "$SRC"/*.sh "$SRC"/kit.conf "$R/.claude/hooks/"
cat >> "$R/.claude/hooks/kit.conf" <<'EOF'

# --- selftest overrides ---
PROTECTED_BLOCK="$PROTECTED_BLOCK selftest-frozen/*"
PROTECTED_ASK="$PROTECTED_ASK selftest-rules/*"
TEST_PATTERNS="$TEST_PATTERNS tests/*"
CODE_GLOBS=""
FORMAT_CMD=""
LINT_CMD=""
EOF

# A second copy of the hooks with a linter that always fails, to test format-after-edit.
L="$T/lint-hooks"
mkdir -p "$L"
cp "$R/.claude/hooks/"* "$L/"
cat >> "$L/kit.conf" <<'EOF'
CODE_GLOBS="*.py"
LINT_CMD='echo "E999 pretend lint error in $FILE"; false'
EOF

g() { git -C "$R" -c user.email=selftest@example.invalid -c user.name=selftest "$@"; }
g init -q
g symbolic-ref HEAD refs/heads/main
echo "print('hi')" > "$R/src/app.py"
g add -A
g commit -q -m init
export CLAUDE_PROJECT_DIR="$R"

pass=0
fail=0
report() { # report <want> <got> <label> <description> <output>
  if [ "$2" = "$1" ]; then
    pass=$((pass + 1))
    printf 'ok    %-26s %-6s %s\n' "$3" "$1" "$4"
  else
    fail=$((fail + 1))
    printf 'FAIL  %-26s %-6s %s (got %s)\n%s\n' "$3" "$1" "$4" "$2" "$5"
  fi
}

# expect <block|allow|ask> <hooks dir> <hook> <description> <json>
expect() {
  local want="$1" dir="$2" hook="$3" desc="$4" json="$5" out code got
  out="$(printf '%s' "$json" | "$dir/$hook.sh" 2>&1)"
  code=$?
  if [ "$code" -eq 2 ]; then
    got=block
  elif [ "$code" -eq 0 ] && printf '%s' "$out" | grep -q '"permissionDecision": *"ask"'; then
    got=ask
  elif [ "$code" -eq 0 ]; then
    got=allow
  else
    got="error($code)"
  fi
  report "$want" "$got" "$hook" "$desc" "$out"
}

H="$R/.claude/hooks"
bash_in() { printf '{"tool_name":"Bash","cwd":"%s","tool_input":{"command":"%s"}}' "${2:-$R}" "$1"; }
edit_in() { printf '{"tool_name":"%s","cwd":"%s","tool_input":{"file_path":"%s","content":"%s","new_string":"%s"}}' "$1" "$R" "$2" "${3:-x = 1}" "${3:-x = 1}"; }

echo "== guard-git, on main =="
expect block "$H" guard-git "commit on main"                  "$(bash_in 'git commit -m wip')"
expect block "$H" guard-git "bare push from main"             "$(bash_in 'git push')"
expect block "$H" guard-git "push HEAD from main"             "$(bash_in 'git push -u origin HEAD')"
expect block "$H" guard-git "push origin main"                "$(bash_in 'git push origin main')"
expect block "$H" guard-git "merge into main"                 "$(bash_in 'git merge work/x')"
expect block "$H" guard-git "gh pr merge"                     "$(bash_in 'gh pr merge 12 --squash')"
expect block "$H" guard-git "gh pr review --approve"          "$(bash_in 'gh pr review 12 --approve')"
expect block "$H" guard-git "merge via gh api"                "$(bash_in 'gh api -X PUT repos/o/r/pulls/12/merge')"
expect allow "$H" guard-git "git status"                      "$(bash_in 'git status')"
expect allow "$H" guard-git "git pull --ff-only"              "$(bash_in 'git pull --ff-only')"
expect allow "$H" guard-git "worktree add for docs branch"    "$(bash_in 'git worktree add .worktrees/docs-1 -b docs/1 origin/main')"
expect allow "$H" guard-git "non-git command"                 "$(bash_in 'ls -la')"

g switch -q -c work/demo
echo "== guard-git, on work/demo =="
expect allow "$H" guard-git "commit on work branch"           "$(bash_in 'git commit -m wip')"
expect allow "$H" guard-git "push own branch"                 "$(bash_in 'git push -u origin work/demo')"
expect allow "$H" guard-git "push branch named like main-*"   "$(bash_in 'git push -u origin work/main-menu')"
expect allow "$H" guard-git "fetch main, then push branch"    "$(bash_in 'git fetch origin main && git push -u origin work/demo')"
expect allow "$H" guard-git "merge origin/main into branch"   "$(bash_in 'git merge origin/main')"
expect block "$H" guard-git "push to main from work branch"   "$(bash_in 'git push origin main')"
expect block "$H" guard-git "push HEAD:main"                  "$(bash_in 'git push origin HEAD:main')"
expect block "$H" guard-git "force-push"                      "$(bash_in 'git push --force origin work/demo')"
expect block "$H" guard-git "force-push -f"                   "$(bash_in 'git push -f')"
expect block "$H" guard-git "force-push +refspec"             "$(bash_in 'git push origin +work/demo')"

g worktree add -q "$T/main-wt" main
echo "== guard-git, other checkouts on main =="
expect block "$H" guard-git "git -C <main checkout> commit"   "$(bash_in "git -C $T/main-wt commit -m x")"
expect block "$H" guard-git "cd <main checkout> && commit"    "$(bash_in "cd $T/main-wt && git commit -m x")"
expect allow "$H" guard-git "git -C <work checkout> commit"   "$(bash_in "git -C $R commit -m x" "$T/main-wt")"

echo "== protect-paths =="
expect allow "$H" protect-paths "edit source file"            "$(edit_in Write "$R/src/app.py")"
expect ask   "$H" protect-paths "edit .claude/settings.json"  "$(edit_in Edit "$R/.claude/settings.json")"
expect ask   "$H" protect-paths "edit CI workflow"            "$(edit_in Write "$R/.github/workflows/ci.yml")"
expect ask   "$H" protect-paths "edit requirements.txt"       "$(edit_in Edit "$R/requirements.txt")"
expect ask   "$H" protect-paths "edit custom ask path"        "$(edit_in Write "$R/selftest-rules/rule.md")"
expect block "$H" protect-paths "edit frozen path"            "$(edit_in Write "$R/selftest-frozen/data.txt")"
expect block "$H" protect-paths "edit lockfile"               "$(edit_in Edit "$R/poetry.lock")"

echo "== protect-locked-tests =="
expect allow "$H" protect-locked-tests "test edit, nothing locked"     "$(edit_in Edit "$R/tests/acceptance/test_demo.py")"
mkdir -p "$R/tests/acceptance"
echo "def test_ac1(): pass" > "$R/tests/acceptance/test_demo.py"
g add tests/acceptance/test_demo.py
g commit -q -m "test: acceptance tests for demo"
expect block "$H" protect-locked-tests "edit a locked acceptance test" "$(edit_in Edit "$R/tests/acceptance/test_demo.py")"
expect allow "$H" protect-locked-tests "edit an unlocked test"         "$(edit_in Edit "$R/tests/test_other.py")"
expect allow "$H" protect-locked-tests "edit code"                     "$(edit_in Edit "$R/src/app.py")"
mkdir -p "$R/.claude/state"
echo "tests/acceptance/test_demo.py" > "$R/.claude/state/unlocked-tests"
expect allow "$H" protect-locked-tests "locked test, owner unlocked it" "$(edit_in Edit "$R/tests/acceptance/test_demo.py")"
rm -f "$R/.claude/state/unlocked-tests"
touch "$R/.claude/state/fix-mode"
expect block "$H" protect-locked-tests "any test, fix mode on"         "$(edit_in Edit "$R/tests/test_other.py")"
expect block "$H" protect-locked-tests "nested test, fix mode on"      "$(edit_in Write "$R/src/pkg/tests/test_x.py")"
expect allow "$H" protect-locked-tests "code edit, fix mode on"        "$(edit_in Edit "$R/src/app.py")"
rm -f "$R/.claude/state/fix-mode"

echo "== ask-new-dependency =="
expect ask   "$H" ask-new-dependency "pip install a package"          "$(bash_in 'pip install requests')"
expect ask   "$H" ask-new-dependency "python -m pip install --upgrade" "$(bash_in 'python -m pip install --upgrade requests')"
expect ask   "$H" ask-new-dependency "npm install a package"          "$(bash_in 'npm install left-pad')"
expect ask   "$H" ask-new-dependency "uv add"                         "$(bash_in 'uv add httpx')"
expect ask   "$H" ask-new-dependency "cd, then poetry add"            "$(bash_in 'cd src && poetry add rich')"
expect allow "$H" ask-new-dependency "pip install -r requirements"    "$(bash_in 'pip install -r requirements.txt > /dev/null 2>&1')"
expect allow "$H" ask-new-dependency "pip install -e ."               "$(bash_in 'pip install -e .')"
expect allow "$H" ask-new-dependency "upgrade pip itself"             "$(bash_in 'pip install --upgrade pip')"
expect allow "$H" ask-new-dependency "npm install (existing deps)"    "$(bash_in 'npm install')"
expect allow "$H" ask-new-dependency "npm ci"                         "$(bash_in 'npm ci')"

echo "== block-secrets =="
fake_key="AKIA""ABCDEFGHIJKLMNOP"
expect block "$H" block-secrets "credential in file content"  "$(edit_in Write "$R/src/config.py" "KEY = $fake_key")"
expect allow "$H" block-secrets "ordinary file content"       "$(edit_in Write "$R/src/config.py" "KEY = read_env()")"
expect block "$H" block-secrets "write .env"                  "$(edit_in Write "$R/.env")"
expect block "$H" block-secrets "write .env.local"            "$(edit_in Write "$R/.env.local")"
expect allow "$H" block-secrets "write .env.example"          "$(edit_in Write "$R/.env.example")"
expect block "$H" block-secrets "cat .env"                    "$(bash_in 'cat .env')"
expect block "$H" block-secrets "read ~/.ssh key"             "$(bash_in 'cat ~/.ssh/id_rsa')"
expect block "$H" block-secrets "credential in command"       "$(bash_in "export KEY=$fake_key")"
expect allow "$H" block-secrets "cat .env.example"            "$(bash_in 'cat .env.example')"
expect allow "$H" block-secrets "ordinary command"            "$(bash_in 'pytest -q')"

echo "== format-after-edit =="
expect allow "$H" format-after-edit "no formatter configured"  "$(edit_in Edit "$R/src/app.py")"
expect block "$L" format-after-edit "lint error reported back" "$(edit_in Edit "$R/src/app.py")"
echo "# notes" > "$R/notes.md"
expect allow "$L" format-after-edit "non-code file skipped"    "$(edit_in Edit "$R/notes.md")"

# ---------------------------------------------------------------------------------------------
echo "== evidence-check =="
if [ -z "$SCRIPTS" ] || [ ! -f "$SCRIPTS/evidence-check.sh" ]; then
  report present missing evidence-check "script found next to the hooks" "expected it in .claude/scripts/"
else
  E="$T/evidence"
  mkdir -p "$E/.claude/hooks" "$E/.claude/scripts"
  cp "$SCRIPTS/evidence-check.sh" "$E/.claude/scripts/"
  cat > "$E/.claude/hooks/kit.conf" <<'EOF'
# A stand-in test runner: a cited test "passes" when its file contains the word PASSING.
TEST_ONE_CMD='grep -q PASSING "${TEST%%::*}"'
EOF
  e() { git -C "$E" -c user.email=selftest@example.invalid -c user.name=selftest "$@"; }
  ev() { # ev <pass|fail> <description>
    local out code got
    out="$(cd "$E" && bash .claude/scripts/evidence-check.sh main 2>&1)"
    code=$?
    if [ "$code" -eq 0 ]; then got=pass; elif [ "$code" -eq 1 ]; then got=fail; else got="error($code)"; fi
    report "$1" "$got" evidence-check "$2" "$out"
    # For an expected failure, show the reason, so a pass can't hide the wrong reason.
    if [ "$1" = fail ] && [ "$got" = fail ]; then
      printf '%s\n' "$out" | grep '^FAIL' | head -1 | sed 's/^FAIL  /        because: /'
    fi
  }
  new_item() { # new_item <id> <type>
    mkdir -p "$E/work/$1"
    printf -- '---\nid: %s\ntype: %s        # feature | bugfix | chore\nstatus: ready\n---\n' "$1" "$2" > "$E/work/$1/intent.md"
    printf -- '# Spec\n\n## Acceptance criteria\n- AC-1: first thing\n- AC-2: second thing\n' > "$E/work/$1/spec.md"
    printf -- '# Plan\n' > "$E/work/$1/plan.md"
  }
  passing_tests() { mkdir -p "$E/tests/acceptance"; printf 'def test_ac1():\n    pass  # PASSING\n\ndef test_ac2():\n    pass  # PASSING\n' > "$E/tests/acceptance/test_$1.py"; }
  ver() { # ver <id> <rows...>
    printf '# Verification: %s\n\n| Criterion | Status | Evidence | Notes |\n|---|---|---|---|\n%s\n' "$1" "$2" > "$E/work/$1/verification.md"
  }
  sw() { # sw <git switch args...>: a failed switch is a test failure, not a silent skip
    local out
    if ! out="$(e switch -q "$@" 2>&1)"; then report switched failed evidence-check "git switch $*" "$out"; fi
  }
  rows() { printf '| AC-1 first | PASS | test:tests/acceptance/test_%s.py::test_ac1 | |\n| AC-2 second | %s | %s | |' "$1" "${2:-PASS}" "${3:-test:tests/acceptance/test_$1.py::test_ac2}"; }

  e init -q
  e symbolic-ref HEAD refs/heads/main
  echo base > "$E/README.md"
  e add -A
  e commit -q -m base

  # A well-behaved feature: plan, then tests, then code, then verification.
  e switch -q -c work/demo
  new_item demo feature
  e add work/demo && e commit -q -m "plan: demo"
  passing_tests demo
  e add tests && e commit -q -m "test: acceptance tests for demo"
  mkdir -p "$E/src" && echo "print(1)" > "$E/src/app.py"
  e add src && e commit -q -m "feat: demo"
  ver demo "$(rows demo)"
  e add work/demo && e commit -q -m "verify: demo"
  ev pass "complete, honest evidence"

  ver demo "| AC-1 first | PASS | test:tests/acceptance/test_demo.py::test_ac1 | |"
  ev fail "a criterion with no row"
  ver demo "$(rows demo FAIL)"
  ev fail "a criterion not marked PASS"
  ver demo "$(rows demo PASS 'looked fine to me')"
  ev fail "PASS with no test or screenshot cited"
  ver demo "$(rows demo PASS test:tests/acceptance/test_missing.py::test_x)"
  ev fail "a cited test that doesn't exist"
  printf 'def test_x():\n    assert False\n' > "$E/tests/acceptance/test_broken.py"
  ver demo "$(rows demo PASS test:tests/acceptance/test_broken.py::test_x)"
  ev fail "a cited test that fails"
  rm -f "$E/tests/acceptance/test_broken.py"
  ver demo "$(rows demo PASS screenshot:work/demo/evidence/ac2.png)"
  ev fail "a cited screenshot that doesn't exist"
  mkdir -p "$E/work/demo/evidence" && echo png > "$E/work/demo/evidence/ac2.png"
  ev pass "a cited screenshot that exists"
  rm -rf "$E/work/demo/evidence"
  ver demo "$(rows demo)"

  echo "# loosened" >> "$E/tests/acceptance/test_demo.py"
  e commit -q -am "loosen the test"
  ev fail "a locked test changed after the lock"
  ver demo "$(rows demo)
Owner-approved test change: the owner agreed AC-2 was misread"
  ev pass "a locked test changed, owner approval recorded"
  e checkout -q -- work/demo/verification.md

  # Code written before the tests.
  sw -c work/early main
  new_item early feature
  e add work/early && e commit -q -m "plan: early"
  mkdir -p "$E/src" && echo "print(2)" > "$E/src/early.py"
  e add src && e commit -q -m "feat: early"
  passing_tests early
  e add tests && e commit -q -m "test: acceptance tests for early"
  ver early "$(rows early)"
  e add work/early && e commit -q -m "verify: early"
  ev fail "code committed before the tests"

  # Tests never committed on their own.
  sw -c work/notests main
  new_item notests feature
  mkdir -p "$E/src" && echo "print(3)" > "$E/src/notests.py"
  passing_tests notests
  ver notests "$(rows notests)"
  e add -A && e commit -q -m "feat: notests, tests and code together"
  ev fail "no acceptance-tests commit at all"

  # A bug fix that follows the protocol.
  sw -c work/bug main
  new_item bug bugfix
  e add work/bug && e commit -q -m "plan: bug"
  passing_tests bug
  e add tests && e commit -q -m "test: failing test for bug"
  mkdir -p "$E/src" && echo "print(4)" > "$E/src/bug.py"
  e add src && e commit -q -m "fix: bug"
  ver bug "$(rows bug)"
  e add work/bug && e commit -q -m "verify: bug"
  ev pass "bug fix with its failing test committed first"

  # A docs PR: intent and spec only.
  sw -c docs/idea main
  mkdir -p "$E/work/idea"
  printf -- '---\nid: idea\ntype: feature\nstatus: ready\n---\n' > "$E/work/idea/intent.md"
  printf -- '# Spec\n\n## Acceptance criteria\n- AC-1: something\n' > "$E/work/idea/spec.md"
  e add work/idea && e commit -q -m "intent + spec: idea"
  ev pass "a docs-only PR (intent and spec)"

  # A bug-hunt PR: ready bug-fix items plus a report in work/_reports/.
  sw -c docs/bug-hunt-20261122 main
  mkdir -p "$E/work/20261122-crash-on-empty" "$E/work/_reports"
  printf -- '---\nid: 20261122-crash-on-empty\ntype: bugfix\nstatus: ready\noriginator: bug-hunt\n---\n' > "$E/work/20261122-crash-on-empty/intent.md"
  printf -- '# Spec\n\n## Acceptance criteria\n- AC-1: an empty file shows a friendly message\n' > "$E/work/20261122-crash-on-empty/spec.md"
  printf -- '# Bug hunt 20261122\n\n| # | Bug | Severity |\n|---|---|---|\n| 1 | crash on empty file | high |\n' > "$E/work/_reports/bug-hunt-20261122.md"
  e add work && e commit -q -m "bug hunt: 20261122, 1 bugs"
  ev pass "a bug-hunt PR (ready bug items plus a report)"

  # Another PR merges into main while this item is being built. CI checks a merge of this branch
  # into main's newest commit, and the other PR's changes must not count against this one, even
  # where both touched the same test file.
  sw main
  mkdir -p "$E/tests"
  printf 'a\nb\nc\nd\ne\nf\ng\n' > "$E/tests/test_shared.py"
  e add tests && e commit -q -m "shared tests"
  sw -c work/late main
  new_item late bugfix
  e add work/late && e commit -q -m "plan: late"
  passing_tests late
  echo "# late's failing test" >> "$E/tests/test_shared.py"
  e add tests && e commit -q -m "test: failing test for late"
  mkdir -p "$E/src" && echo "print(5)" > "$E/src/late.py"
  e add src && e commit -q -m "fix: late"
  ver late "$(rows late)"
  e add work/late && e commit -q -m "verify: late"
  sw main
  mkdir -p "$E/lib" && echo "print(6)" > "$E/lib/other.py"
  sed 's/^a$/a changed by another PR/' "$E/tests/test_shared.py" > "$E/tests/t" && mv "$E/tests/t" "$E/tests/test_shared.py"
  e add -A && e commit -q -m "another PR, merged first"
  sw -c ci-merge main
  e merge -q --no-ff --no-edit work/late >/dev/null
  ev pass "main moved on after the branch started (CI's merged checkout)"
  sw work/late
  echo "# loosened" >> "$E/tests/acceptance/test_late.py"
  e commit -q -am "loosen late's test"
  sw -C ci-merge main
  e merge -q --no-ff --no-edit work/late >/dev/null
  ev fail "a locked test changed on the branch, seen through CI's merged checkout"
fi

echo
echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
