#!/bin/bash
# protect-paths: some files must never be edited by an agent (PROTECTED_BLOCK), and some only
# after the owner clicks approve (PROTECTED_ASK), including the team's own rules and guardrails.
# The lists live in kit.conf. Runs before every Edit, Write, MultiEdit and NotebookEdit.
HOOK_NAME="protect-paths"
. "$(dirname "$0")/lib.sh"

path="$(target_path)"
[ -z "$path" ] && exit 0
rel="$(rel_path "$path")"

if matches_any "$rel" "$PROTECTED_BLOCK"; then
  block "editing $rel (a generated or frozen file)" "Change the source it is generated from, or use the tool that manages it. If this file really must change, ask the owner to remove it from PROTECTED_BLOCK in .claude/hooks/kit.conf."
fi

if matches_any "$rel" "$PROTECTED_ASK"; then
  ask "$rel is part of the team's rules, guardrails, CI or database structure. Approve only if you asked for this change."
fi

exit 0
