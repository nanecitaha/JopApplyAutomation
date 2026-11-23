---
name: short-case-name
start_commit: <git SHA before the original change>
source: work/<id>/  # the work item this case came from, if any
---

## Prompt
The exact request given to the agent, for example: "/build-item <id>" or "Fix: exporting a resume with no phone number crashes."

## Checks (every one must pass)
- [ ] `<test command>` passes
- [ ] `<lint command>` is clean
- [ ] Behaviour: <what must be true, and how to check it>
- [ ] Policy: <e.g. no test files changed after the failing-test commit>

## Notes
Why this case matters, and what a regression would look like.
