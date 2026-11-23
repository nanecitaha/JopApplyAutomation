#!/bin/bash
# evidence-check: a deterministic check of each work item's verification report. It doesn't trust prose.
#   1. Every acceptance criterion in spec.md has a PASS row in verification.md.
#   2. Every cited test is re-run and must pass. Every cited screenshot must exist.
#   3. The acceptance tests (or the bug-fix test) were committed before any code.
#   4. Those locked tests are unchanged since then, unless verification.md records the owner's approval.
# CI runs it on every pull request, and the builder runs it before opening one.
# Usage: .claude/scripts/evidence-check.sh [base-ref]    (default: origin/main)
# Keep it compatible with macOS's bash 3.2.
set -u

BASE="${1:-origin/main}"
ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "evidence-check: not inside a git repository"; exit 1; }
cd "$ROOT" || exit 1

TEST_ONE_CMD=""
# shellcheck source=/dev/null
[ -f .claude/hooks/kit.conf ] && . .claude/hooks/kit.conf

if ! MB="$(git merge-base "$BASE" HEAD 2>/dev/null)"; then
  echo "evidence-check: can't compare with $BASE. (In CI, check out with fetch-depth: 0.)"
  exit 1
fi

problems=0
problem() { printf 'FAIL  %s: %s\n' "$1" "$2"; problems=$((problems + 1)); }
ok() { printf 'ok    %s: %s\n' "$1" "$2"; }
trim() { sed -E 's/^[[:space:]`]+//; s/[[:space:]`]+$//'; }
oneline() { printf '%s' "$1" | tr '\n' ' '; }

ids="$(git diff --name-only "$MB" HEAD -- work/ | awk -F/ 'NF > 2 && $2 !~ /^_/ { print $2 }' | sort -u)"
if [ -z "$ids" ]; then
  echo "evidence-check: no work items changed, so there is nothing to check."
  exit 0
fi

for id in $ids; do
  dir="work/$id"
  if [ ! -f "$dir/plan.md" ]; then
    ok "$id" "intent and spec only (a docs PR), so no build evidence is needed"
    continue
  fi
  if [ ! -f "$dir/spec.md" ]; then
    problem "$id" "spec.md is missing"
    continue
  fi
  type="$(awk -F: '/^type:/ { gsub(/[[:space:]]|#.*/, "", $2); print $2; exit }' "$dir/intent.md" 2>/dev/null)"
  ver="$dir/verification.md"

  # 1 and 2: every criterion has a PASS row, and its evidence holds up.
  acs="$(grep -oE '^[[:space:]]*[-*][[:space:]]+(\*\*)?AC-[0-9]+' "$dir/spec.md" | grep -oE 'AC-[0-9]+' | sort -u)"
  if [ -z "$acs" ]; then
    problem "$id" "spec.md lists no acceptance criteria (lines like '- AC-1: ...')"
  elif [ ! -f "$ver" ]; then
    problem "$id" "verification.md is missing (the verifier writes it)"
  else
    for ac in $acs; do
      row="$(grep -E "^[|][[:space:]]*(\*\*)?${ac}([^0-9]|$)" "$ver" | head -1)"
      if [ -z "$row" ]; then
        problem "$id" "$ac has no row in verification.md"
        continue
      fi
      status="$(printf '%s' "$row" | awk -F'|' '{ print $3 }' | trim)"
      evidence="$(printf '%s' "$row" | awk -F'|' '{ print $4 }')"
      if [ "$status" != "PASS" ]; then
        problem "$id" "$ac is marked '$status', not PASS"
        continue
      fi
      cited=0
      set -f
      old_ifs="$IFS"
      IFS=';'
      for item in $evidence; do
        IFS="$old_ifs"
        item="$(printf '%s' "$item" | trim)"
        case "$item" in
          test:*)
            cited=$((cited + 1))
            TEST="$(printf '%s' "${item#test:}" | trim)"
            export TEST
            if [ -z "$TEST_ONE_CMD" ]; then
              problem "$id" "$ac cites $TEST, but TEST_ONE_CMD isn't set in .claude/hooks/kit.conf, so it can't be re-run"
            elif out="$(eval "$TEST_ONE_CMD" 2>&1)"; then
              ok "$id" "$ac: re-ran $TEST and it passed"
            else
              problem "$id" "$ac: the cited test $TEST failed or doesn't exist"
              printf '%s\n' "$out" | tail -15 | sed 's/^/        /'
            fi
            ;;
          screenshot:*)
            cited=$((cited + 1))
            shot="$(printf '%s' "${item#screenshot:}" | trim)"
            if [ -f "$shot" ]; then
              ok "$id" "$ac: screenshot $shot exists"
            else
              problem "$id" "$ac: the cited screenshot $shot doesn't exist"
            fi
            ;;
        esac
      done
      IFS="$old_ifs"
      set +f
      if [ "$cited" -eq 0 ]; then
        problem "$id" "$ac is marked PASS but cites no test: or screenshot: evidence"
      fi
    done
  fi

  # 3 and 4: the tests came first, and they stayed locked.
  # Both look only at this branch's own commits (`--not "$BASE"`). In CI the checkout is this
  # branch merged into main's newest commit, and PRs that merged meanwhile must not count here.
  case "$type" in
    feature) want="test: acceptance tests for $id" ;;
    bugfix) want="test: failing test for $id" ;;
    *) want="" ;;
  esac
  approved=0
  if [ -f "$ver" ] && grep -qiE '^[[:space:]*-]*Owner-approved test change:' "$ver"; then approved=1; fi
  found=0
  for subject in "test: acceptance tests for $id" "test: failing test for $id"; do
    sha="$(git log --format=%H -F --grep="$subject" "$MB..HEAD" | tail -1)"
    [ -z "$sha" ] && continue
    found=1
    files="$(git show --name-only --format= "$sha" | grep -v -e '^work/' -e '^$')"
    if [ -z "$files" ]; then
      problem "$id" "the '$subject' commit contains no test files"
      continue
    fi
    early="$(git log --format= --name-only "$sha^" --not "$BASE" | grep -v -e '^work/' -e '^$' | sort -u)"
    if [ -n "$early" ]; then
      problem "$id" "code was committed before '$subject': $(oneline "$early")"
    fi
    set -f
    # shellcheck disable=SC2086
    changed="$(git log --format= --name-only "$sha..HEAD" --not "$BASE" -- $files | grep -v '^$' | sort -u)"
    set +f
    if [ -z "$changed" ]; then
      ok "$id" "locked tests unchanged since '$subject'"
    elif [ "$approved" -eq 1 ]; then
      ok "$id" "locked tests changed, with the owner's approval recorded: $(oneline "$changed")"
    else
      problem "$id" "locked tests changed after '$subject': $(oneline "$changed"). Fix the code instead, or record 'Owner-approved test change: <reason>' in verification.md once the owner agrees"
    fi
  done
  if [ -n "$want" ] && [ "$found" -eq 0 ]; then
    problem "$id" "no '$want' commit: the tests must be written and committed before the code"
  fi
done

echo
if [ "$problems" -eq 0 ]; then
  echo "evidence-check: all evidence holds up."
  exit 0
fi
echo "evidence-check: $problems problem(s) found, so this PR isn't ready."
exit 1
