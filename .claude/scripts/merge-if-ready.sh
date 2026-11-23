#!/usr/bin/env bash
# merge-if-ready: the rule check behind `/orchestrate automerge`. Fixed rules, not an agent's
# judgement, decide whether one pull request may be merged without the owner.
#   .claude/scripts/merge-if-ready.sh <PR number>           check only, and say why
#   .claude/scripts/merge-if-ready.sh <PR number> --merge   merge it, but only if every rule holds
#
# A PR may be merged only when all of these hold:
#   1. It is open, not a draft, from work/<id> into the main branch, with no merge conflicts.
#   2. The spec on main (the one the owner accepted) has a risk listed in AUTOMERGE_RISK, and
#      flags no concerns for the owner.
#   3. The newest AI review says "Ready for your merge decision", came after the last commit,
#      and asks the owner no questions.
#   4. Its changed lines are at most OVERSIZE_FACTOR times the budget on the review's Size line.
#   5. It changes no file in PROTECTED_ASK or AUTOMERGE_NEVER, and not its own spec.
#   6. Every check on the PR finished and passed. The evidence check is one of them.
#   7. The newest commit on main finished and passed its own checks. Never merge onto a red main.
# Exit codes: 0 = ready (and merged, with --merge), 1 = not ready, 2 = couldn't check.
# JSON is read with gh's own --jq, so nothing else needs installing.
# Keep it compatible with macOS's bash 3.2.
set -u

n="${1:-}"
mode="${2:-check}"
case "$n" in '' | *[!0-9]*) echo "usage: merge-if-ready.sh <PR number> [--merge]"; exit 2 ;; esac
case "$mode" in check | --merge) ;; *) echo "usage: merge-if-ready.sh <PR number> [--merge]"; exit 2 ;; esac

ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "merge-if-ready: not inside a git repository"; exit 2; }
cd "$ROOT" || exit 2

MAIN_BRANCHES="main master"
PROTECTED_ASK=""
AUTOMERGE_RISK="low"
AUTOMERGE_NEVER=""
OVERSIZE_FACTOR=2
# shellcheck source=/dev/null
[ -f .claude/hooks/kit.conf ] && . .claude/hooks/kit.conf

problems=0
lines=""
problem() { lines="$lines$(printf 'FAIL  %s' "$1")
"; problems=$((problems + 1)); }
ok() { lines="$lines$(printf 'ok    %s' "$1")
"; }
matches_any() { # matches_any <path> <patterns...>
  local p="$1" pat
  shift
  for pat in "$@"; do
    # shellcheck disable=SC2254
    case "$p" in $pat) return 0 ;; esac
  done
  return 1
}
view() { gh pr view "$n" --json "$1" --jq "$2"; }

# --- 1. The PR itself -------------------------------------------------------------------------
info="$(view state,isDraft,baseRefName,headRefName,headRefOid,mergeable,additions,deletions,changedFiles \
  '[.state, .isDraft, .baseRefName, .headRefName, .headRefOid, .mergeable, (.additions + .deletions), .changedFiles] | map(tostring) | join(" ")')" ||
  { echo "merge-if-ready: can't read PR #$n with gh"; exit 2; }
# shellcheck disable=SC2086
set -- $info
state="$1" draft="$2" base="$3" head="$4" oid="$5" mergeable="$6" changed="$7" nfiles="$8"
id="${head#work/}"

is_main=0
for b in $MAIN_BRANCHES; do [ "$base" = "$b" ] && is_main=1; done
if [ "$state" != OPEN ]; then problem "the PR is $state, not open"
elif [ "$draft" = true ]; then problem "the PR is a draft"
elif [ "$is_main" -ne 1 ]; then problem "the PR goes into $base, not the main branch"
elif [ "$id" = "$head" ] || [ -z "$id" ]; then problem "the PR comes from $head, not from a work/<id> branch. Specs, bug hunts and kit updates always wait for the owner"
elif [ "$mergeable" != MERGEABLE ]; then problem "GitHub can't merge it cleanly yet ($mergeable)"
else ok "the PR is open, from $head into $base, with no merge conflicts"
fi

# --- 2. The spec the owner accepted -------------------------------------------------------------
git fetch -q origin 2>/dev/null
ref="origin/$base"
git rev-parse -q --verify "$ref" >/dev/null || ref="$base"
if ! spec="$(git show "$ref:work/$id/spec.md" 2>/dev/null)"; then
  problem "there's no work/$id/spec.md on $base"
else
  risk="$(printf '%s\n' "$spec" | sed -n 's/^risk:[[:space:]]*\([A-Za-z]*\).*/\1/p' | head -1)"
  allowed=0
  for r in $AUTOMERGE_RISK; do [ "$risk" = "$r" ] && allowed=1; done
  if [ "$allowed" -eq 1 ]; then ok "the spec's risk is $risk (automerge allows: $AUTOMERGE_RISK)"
  else problem "the spec's risk is '${risk:-missing}', and automerge allows only: ${AUTOMERGE_RISK:-nothing}"
  fi
  concerns="$(printf '%s\n' "$spec" |
    awk '/^## /{ on = ($0 ~ /^## Flagged concerns/); next } on' |
    sed -e 's/<!--.*-->//g' |
    grep -v -i -E '^[[:space:]*-]*((none|n/a)[.]?)?[[:space:]]*$' | head -1)"
  if [ -z "$concerns" ]; then ok "the spec flags no concerns for the owner"
  else problem "the spec flags a concern for the owner: $(printf '%s' "$concerns" | cut -c1-160)"
  fi
fi

# --- 3. The newest AI review ----------------------------------------------------------------------
pick='[.comments[] | select(.body | startswith("<!-- ai-review -->"))] | last'
review="$(view comments "$pick | .body // \"\"")" || review=""
review_at="$(view comments "$pick | .createdAt // \"\"")" || review_at=""
last_commit_at="$(view commits '.commits | last | .committedDate // ""')" || last_commit_at=""
if [ -z "$review" ]; then
  problem "no AI review yet"
else
  if printf '%s\n' "$review" | grep -q '^\*\*Verdict for the owner:\*\* Ready for your merge decision'; then
    ok "the newest AI review says ready"
  else
    problem "the newest AI review doesn't say ready: $(printf '%s\n' "$review" | grep -m1 '^\*\*Verdict' | sed 's/\*//g' | cut -c1-120)"
  fi
  if [ -n "$last_commit_at" ] && [[ "$review_at" > "$last_commit_at" ]]; then
    ok "that review came after the last commit"
  else
    problem "there are commits after the newest AI review, so it needs a fresh one"
  fi
  questions="$(printf '%s\n' "$review" |
    awk '/^### /{ on = ($0 ~ /^### Questions for the owner/); next } on' |
    grep -E '^[[:space:]]*([0-9]+[.)]|[-*])[[:space:]]+[^[:space:]]' | head -1)"
  if [ -z "$questions" ]; then ok "the review asks the owner no questions"
  else problem "the review asks the owner a question: $(printf '%s' "$questions" | sed 's/^[[:space:]]*//' | cut -c1-160)"
  fi

  # --- 4. Size --------------------------------------------------------------------------------------
  budget="$(printf '%s\n' "$review" | grep -m1 '^\*\*Size:\*\*' | sed -n 's/.*budget of[^0-9]*\([0-9][0-9]*\).*/\1/p')"
  if [ -z "$budget" ]; then
    problem "the review's Size line gives no budget to compare with"
  elif [ "$changed" -le $((OVERSIZE_FACTOR * budget)) ]; then
    ok "$changed lines changed, within $OVERSIZE_FACTOR x the budget of ~$budget"
  else
    problem "$changed lines changed, more than $OVERSIZE_FACTOR x the budget of ~$budget"
  fi
fi

# --- 5. Files that always need the owner -------------------------------------------------------------
files="$(view files '.files[].path')" || files=""
listed="$(printf '%s\n' "$files" | grep -c .)"
if [ "$listed" -ne "$nfiles" ]; then
  problem "GitHub listed $listed of $nfiles changed files, so they can't all be checked"
else
  hits=""
  set -f
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    # shellcheck disable=SC2086
    if [ "$f" = "work/$id/spec.md" ] || matches_any "$f" $PROTECTED_ASK $AUTOMERGE_NEVER; then hits="$hits $f"; fi
  done <<EOF
$files
EOF
  set +f
  if [ -z "$hits" ]; then ok "it changes no file that needs the owner"
  else problem "it changes files that need the owner:$hits"
  fi
fi

# --- 6. The PR's checks -------------------------------------------------------------------------------
passed_re='\|(success|skipped|neutral)$'
# not_passed: from "name|result" lines, list the ones that didn't pass as "name (result); ..."
not_passed() { grep . | grep -v -E "$passed_re" | sed 's/|/ (/; s/$/)/' | paste -s -d ';' - | sed 's/;/; /g'; }
checks="$(view statusCheckRollup '.statusCheckRollup[] | "\(.name // .context)|\(if (.status // "COMPLETED") == "COMPLETED" then ((.conclusion // .state) | ascii_downcase) else "still running" end)"')" || checks=""
not_passed="$(printf '%s\n' "$checks" | not_passed)"
count="$(printf '%s\n' "$checks" | grep -c .)"
if [ "$count" -eq 0 ]; then problem "the PR has no checks, so nothing proves it works"
elif [ -n "$not_passed" ]; then problem "not every check has passed: $not_passed"
else ok "all $count checks passed"
fi

# --- 7. Main itself ---------------------------------------------------------------------------------
main_checks="$(gh api "repos/{owner}/{repo}/commits/$base/check-runs" --jq '.check_runs[] | "\(.name)|\(if .status == "completed" then .conclusion else "still running" end)"' 2>/dev/null)" || main_checks=""
main_bad="$(printf '%s\n' "$main_checks" | not_passed)"
main_count="$(printf '%s\n' "$main_checks" | grep -c .)"
if [ "$main_count" -eq 0 ]; then problem "$base's newest commit has no finished checks yet"
elif [ -n "$main_bad" ]; then problem "$base's newest commit hasn't passed its own checks: $main_bad"
else ok "$base's newest commit passed its own $main_count checks"
fi

# --- Verdict --------------------------------------------------------------------------------------------
printf '%s' "$lines"
echo
if [ "$problems" -ne 0 ]; then
  echo "merge-if-ready: #$n isn't ready: $problems rule(s) failed, so it waits for the owner."
  exit 1
fi
if [ "$mode" != --merge ]; then
  echo "merge-if-ready: #$n meets every rule. Run with --merge to merge it."
  exit 0
fi
if ! gh pr merge "$n" --merge --match-head-commit "$oid"; then
  echo "merge-if-ready: GitHub refused to merge #$n, so it waits for the owner."
  exit 2
fi
body="<!-- ai-automerge -->
**Merged by \`/orchestrate automerge\`.** Every rule in \`.claude/scripts/merge-if-ready.sh\` held:

\`\`\`
$lines\`\`\`

To undo it, open this PR and click **Revert**."
gh pr comment "$n" --body "$body" >/dev/null 2>&1 || echo "merge-if-ready: merged, but couldn't post the comment on #$n"
echo "merge-if-ready: merged #$n."
exit 0
