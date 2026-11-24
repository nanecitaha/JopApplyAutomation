#!/bin/bash
# protect-locked-tests: the tests that define "done" can't be changed by the agent they judge.
# - Locked tests: every file added in this branch's "test: acceptance tests for <id>" or
#   "test: failing test for <id>" commit. The lock comes from git history, so restarting a
#   session or deleting a file doesn't unlock anything.
# - Fix mode: while .claude/state/fix-mode exists, every test file (TEST_PATTERNS) is blocked.
# CI's evidence check is the backstop. Locked tests must stay unchanged unless the owner's
# approval is recorded in verification.md.
# Runs before every Edit, Write, MultiEdit and NotebookEdit.
HOOK_NAME="protect-locked-tests"
. "$(dirname "$0")/lib.sh"

path="$(target_path)"
[ -z "$path" ] && exit 0
abs="$(abs_physical "$path")"
root="$(repo_root_of "$(dirname "$abs")")"
rel="$(rel_path "$path")"

if locked_tests "$root" | grep -qxF -- "$rel"; then
  if ! { [ -f "$root/.claude/state/unlocked-tests" ] && grep -qxF -- "$rel" "$root/.claude/state/unlocked-tests"; }; then
    block "editing $rel, a locked test" "This test defines when the work is done, so it can't change during the build. Change the code instead. If you believe the test itself is wrong, stop and explain why to the owner in plain language. Only after the owner says yes: add the path to .claude/state/unlocked-tests and record 'Owner-approved test change: <reason>' in verification.md."
  fi
fi

if [ -f "$root/.claude/state/fix-mode" ] && matches_any "$rel" "$TEST_PATTERNS"; then
  block "editing test file $rel while fix mode is on" "Change the code, not the tests: the failing test defines the bug. If a test itself is wrong, stop and explain why to the owner."
fi

exit 0
