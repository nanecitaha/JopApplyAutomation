#!/bin/bash
# guard-git: agents never commit on main, push to main, force-push, merge PRs or approve PRs.
# Changes reach main only through a pull request that the owner merges.
# Runs before every Bash command. Exit code 2 blocks the command and shows Claude the reason.
HOOK_NAME="guard-git"
. "$(dirname "$0")/lib.sh"

cmd="$(field tool_input.command)"
[ -z "$cmd" ] && exit 0
case "$cmd" in *git*|*gh*) ;; *) exit 0 ;; esac

dir="$(field cwd)"
[ -z "$dir" ] && dir="$PROJECT_ROOT"
main_alt="$(printf '%s' "$MAIN_BRANCHES" | xargs | tr ' ' '|')"

re_cd='^[[:space:]]*cd[[:space:]]+([^[:space:]]+)'
re_git='(^|[[:space:](])git[[:space:]]'
re_git_c='git[[:space:]]+-C[[:space:]]+([^[:space:]]+)'
re_push='(^|[[:space:](])git([[:space:]]+-C[[:space:]]+[^[:space:]]+)?[[:space:]]+push([[:space:]]|$)'
re_change='(^|[[:space:](])git([[:space:]]+-C[[:space:]]+[^[:space:]]+)?[[:space:]]+(commit|merge|cherry-pick|revert|am|rebase)([[:space:]]|$)'
re_force='[[:space:]](--force|--force-with-lease|--force-if-includes|-f)([[:space:]=]|$)|[[:space:]]\+[^[:space:]]'
re_main_ref="([[:space:]:]|refs/heads/)(${main_alt})([[:space:]]|$)"
re_gh_merge='(^|[[:space:](])gh[[:space:]]+pr[[:space:]]+merge([[:space:]]|$)'
re_gh_approve='(^|[[:space:](])gh[[:space:]]+pr[[:space:]]+review([[:space:]].*)?[[:space:]](--approve|-a)([[:space:]]|$)'
re_gh_api_merge='(^|[[:space:](])gh[[:space:]]+api[[:space:]].*pulls/[0-9]+/merge'

unquote() { printf '%s' "$1" | tr -d "\"'"; }
resolve_dir() {
  case "$1" in
    /*) printf '%s' "$1" ;;
    "~"|"~/"*) printf '%s%s' "$HOME" "${1#\~}" ;;
    *) printf '%s/%s' "$dir" "$1" ;;
  esac
}

# Check each part of a compound command (split on && || ; |) separately.
segments="$(printf '%s\n' "$cmd" | awk '{ gsub(/&&|\|\||;|\|/, "\n"); print }')"
while IFS= read -r seg; do
  [ -z "${seg//[[:space:]]/}" ] && continue

  # Follow "cd somewhere" so later parts are checked against the right branch.
  if [[ $seg =~ $re_cd ]]; then
    dir="$(resolve_dir "$(unquote "${BASH_REMATCH[1]}")")"
    continue
  fi

  if [[ $seg =~ $re_gh_merge ]] || [[ $seg =~ $re_gh_api_merge ]]; then
    block "merging a pull request" "Merging is the owner's decision. Tell the owner the PR is ready and give them the link. (In /orchestrate automerge mode, merge only with .claude/scripts/merge-if-ready.sh.)"
  fi
  if [[ $seg =~ $re_gh_approve ]]; then
    block "approving a pull request" "Agents comment; only the owner approves and merges. Post findings with gh pr comment."
  fi

  [[ $seg =~ $re_git ]] || continue
  segdir="$dir"
  if [[ $seg =~ $re_git_c ]]; then
    segdir="$(resolve_dir "$(unquote "${BASH_REMATCH[1]}")")"
  fi
  branch="$(current_branch "$segdir")"

  if [[ $seg =~ $re_push ]]; then
    if [[ $seg =~ $re_force ]]; then
      block "force-pushing" "Never rewrite pushed history. Merge origin/main into your branch instead of rebasing, then push normally."
    fi
    if [[ $seg =~ $re_main_ref ]]; then
      block "pushing to ${main_alt//|/ or }" "Push your own branch (work/<id> or docs/<id>) and open a pull request. The owner merges it."
    fi
    if is_main_branch "$branch"; then
      # From main, a push without an explicit branch (or with HEAD) would push main itself.
      rest="${seg#*push}"
      n=0
      head=0
      set -f
      for w in $rest; do
        case "$w" in
          -*) ;;
          HEAD|@) n=$((n + 1)); head=1 ;;
          *) n=$((n + 1)) ;;
        esac
      done
      set +f
      if [ "$n" -le 1 ] || [ "$head" -eq 1 ]; then
        block "pushing from $branch" "Create a branch first (git switch -c work/<id>), commit there, and push that branch."
      fi
    fi
  fi

  if [[ $seg =~ $re_change ]] && is_main_branch "$branch"; then
    block "changing $branch directly (commit, merge or rebase on $branch)" "Work on a branch: git switch -c work/<id> for code, docs/<id> for intent and spec. Changes reach $branch only through a merged pull request."
  fi
done <<< "$segments"

exit 0
