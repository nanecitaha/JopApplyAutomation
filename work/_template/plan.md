---
id: YYYYMMDD-short-slug   # same as the intent
---

# Plan: <title>

## Approach
Plain-language summary first (3–5 lines), then the technical detail.
Build the simplest thing that meets the acceptance criteria. Leave out speculative options,
settings and abstractions "for later".

## Interface
The names the code will expose, so the test-writer can write tests before the code exists:
functions and their arguments, commands, pages and their visible elements, endpoints.
- `<module.function(args) -> result>`

## Size budget
- Files to change: ~<n> (list them in Steps)
- Lines added/removed: ~<n>
- New libraries: none. If one is truly needed, name it and say why. The owner approves it.

## Steps (in order)
1. `<file or component>`: what changes and why
2. ...

## Tests that prove it
| Acceptance criterion | Test or check |
|---|---|
| AC-1 | `tests/acceptance/test_<id>.py::test_ac1_...` |
| AC-2 | screenshot of ... compared with ... |

## Risks
- Riskiest step: ...
- What could break: ...

## Options considered and rejected
- ... (rejected because ...)

## Rollback
How to undo this change if it misbehaves after merge. Usually: revert the PR on GitHub.

## Divergences
Fill this in during the build if the implementation departs from the steps or the size budget, with the reason. "None" otherwise.

## Progress
The builder adds one line after each step, so a fresh session can pick up exactly here.
The watchdog also reads it.
- <YYYY-MM-DD HH:MM> Plan committed
