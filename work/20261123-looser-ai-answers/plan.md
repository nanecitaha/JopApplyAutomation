---
id: 20261123-looser-ai-answers
---

# Plan: The AI may answer more questions, and picks the closest match for identity questions

## Approach
Plain language: a question is sorted into one of three groups (identity, strict, ordinary).
Identity questions pick the offered choice that means the same as the saved answer. Ordinary
questions may be answered by the AI with nothing saved. Strict questions stay as they are.
Optional questions with nothing to go on are left blank instead of stopping the run. Every
answer in the log says where it came from.

Technical:
- `server/ai.py` `repair_field`: classify the field (new `classify_question(text, options)` returning
  `identity | strict | ordinary`). Ordinary: no early stop when `original` is empty; the model answers
  from profile and resume, result marked `source: "ai-guess"`. Identity with a saved answer: the model
  may pick the one option meaning the same; result carries `match: "closest"` and the saved answer.
  Identity with none, and strict: early stop kept (unchanged). The "bot/AI" check and Auto Submit untouched.
- `smart-filler/src/recovery.js` `vetRepair` and `isProtected`: for identity fields, accept the AI's pick
  when it is one of the offered options AND the server marked `match: "closest"`. Strict keeps the exact-label rule.
  Ordinary fields are no longer treated as protected.
- `smart-filler/src/engine.js` `recoverFields`: optional field with no answer -> push a `skipped`
  entry "left blank: optional, no saved answer" and continue; required -> stop with a reason naming the question.
  Log `source`: `bank` (saved answer), `closest-match` (with the saved text), `ai-guess`, `left-blank`.
- Same edits copied byte-identically to `filler/workday/engine/` (recovery.js, engine.js, answers.js), as the
  existing sync comment requires. The generic extension (`filler/lib/match.js`) has no such rule: not touched.

## Interface
- `server/ai.py: classify_question(question: str, options: list[str]) -> "identity"|"strict"|"ordinary"`
- `server/ai.py: repair_field(conn, field)` returns `{action, target, value, reason, source, match?}`
- `smart-filler/src/recovery.js: classifyQuestion(field) -> same three words` (same word lists as the server)
- `vetRepair(action, field, {..., match})` accepts identity picks with `match === "closest"`
- Log entries: `source` in `bank | closest-match | ai-guess | left-blank`

## Size budget
- Files: ~8 (ai.py, recovery.js, engine.js, 3 mirrored copies, 2 acceptance tests, 1 new fixture page)
- Lines: ~+250 / -30 (excluding tests and fixture)
- New libraries: none

## Steps (in order)
1. Add a hand-made mock of the Workday gender question (Female | Male | Undisclosed) to `smart-filler/test/fixtures/`, served on localhost. No real page, real site or real application is used or fetched.
2. test-writer writes acceptance tests from the spec; commit `test: acceptance tests for 20261123-looser-ai-answers`.
3. `server/ai.py`: `classify_question`, `repair_field` changes.
4. `smart-filler/src/recovery.js` + `engine.js`: classify, vet, blank-vs-stop, source logging.
5. Mirror to `filler/workday/engine/`.
6. Verify, simplify, PR.

## Tests that prove it
| AC | Test |
|---|---|
| AC-1, AC-2, AC-8 | smart-filler acceptance test on the FedEx page (saved "Prefer not to say" -> Undisclosed; "Male" -> Male; only Female/Male -> stop/blank) |
| AC-3, AC-4 | smart-filler test, identity with no saved answer, required vs optional |
| AC-5, AC-9 | server test (mock `call_model`) + smart-filler log check: "How did you hear about us?" -> `ai-guess` |
| AC-6, AC-7 | server + smart-filler tests: authorization/sponsorship stops; optional salary blank |
| AC-10 | all use saved pages, mock server, fake model; no real site |

## Risks
- Riskiest step: loosening `vetRepair`. A bug there could let the AI pick an identity answer the saved answer doesn't support. Mitigation: pick must be an offered option AND flagged by the server as same meaning; tests for AC-2 and AC-8 cover wrong picks.
- Classification by word lists can misfile a question (e.g. "sex" matches inside other words in today's `PROTECTED`). Misfiling as ordinary is the dangerous direction, so unknown-but-protected-looking words stay strict.
- Flagged for the owner: AI guesses can reach employers under Auto Submit. This plan does not change Auto Submit; a run containing "AI guess" auto-submitting is the owner's call.
- Two code copies (smart-filler and filler/workday) must stay identical.

## Options considered and rejected
- Letting the AI pick freely for identity questions: rejected, could answer for the owner.
- A new generic "similarity" library: rejected, the server's model already judges meaning.
- Touching the extension's generic filler: rejected, it has no such rule.

## Rollback
Revert the PR on GitHub; no data or schema changes.

## Divergences
Spec's Real-world check mentions a saved real FedEx page; a local mock is used instead (owner, 2026-11-23, first said no real URLs; later asked for real-site checks, which are pending: no job named).
Simplifier step skipped to save the owner's usage budget. Generic AI answers keep source 'ai' (an existing test needs it); 'ai-guess' is used on the no-saved-answer path.
- 2026-11-23 Owner said "yes" in chat to: (1) renaming source labels (built-in default answer = 'default', real AI answer = 'ai-guess') and changing the locked AC-5/AC-9 and engine tests; (2) a new rule: legal-status questions (work authorization, sponsorship) WITH related saved facts may be answered by the AI reasoning from those facts (source 'ai-reasoned'); with no related facts they still stop; never IDs, money, age, bank, consent. Identity with nothing similar saved: stop (required) or blank (optional). Everything else: AI guess. (3) The CLAUDE.md testing-rule edit moved out of this PR. Code: server/ai.py repair_field, smart-filler recovery.js vetRepair and engine.js, copied byte-identically to filler/workday/engine/. Bot/AI check, Auto Submit and resume tailor untouched.

## Progress
- 2026-11-23 Plan committed
- 2026-11-23 Plan updated: mock fixture only, no real pages or URLs (owner instruction)
- 2026-11-23 Tests committed (d3088b6); code implemented (d4d6178, 4c99a70)
- 2026-11-23 Verify round 1: FAIL (engine test expected source 'ai'; fixed by keeping 'ai' for generic AI answers)
- 2026-11-23 BLOCKER: live check on a real Workday job (Review, no submit) not done: owner has not named a job; no data/ or private/ files opened. Run on the owner's next batch.
- 2026-11-23 Verify round 2: PASS
- 2026-11-23 Review fixes: round 1 (finding 1 fixed: age, bank, routing, DOB, licence, work permit, immigration now strict on server and filler; findings 2-5 and nits left for the owner, see PR comment)
- 2026-11-23 Review fixes: round 2 (labels renamed, work-status reasoning rule, new server tests, CLAUDE.md edit reverted)
