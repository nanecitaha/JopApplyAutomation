# Rules audit, 2026-11-24

Every file that tells the agents what to do, checked against the others. Nothing was changed.
Each finding cites `file:line` so it can be checked. You decide each one; the questions are at the end.

Files read: `CLAUDE.md`, `README.md`, `REVIEW.md`, `work/README.md`, `work/_template/*`,
`.claude/agents/*`, `.claude/skills/*`, `.claude/hooks/kit.conf`, `.claude/settings.json`,
`docs/no-stop-filler.md`, the work item `20261124-injection-skip-invent-answers` (intent, spec,
and the builder's branch), and `20261123-looser-ai-answers/intent.md`.

## Why this keeps happening

The rules live in at least four places that were written at different times by different agents:

| Where | Written | Who reads it |
|---|---|---|
| `README.md` "AI safety", "Rules for Auto Submit", "Rules for working on this" | before the kit, updated through 2026-11-23 | nobody is told to, except "the owner's rules from README.md" in CLAUDE.md |
| `docs/no-stop-filler.md` | 2026-11-16 design, plus an implementation log | nobody is told to |
| `CLAUDE.md` | 2026-11-22 (kit install), edited since | every agent |
| `work/*/spec.md` | per item | the builder of that item |

The kit's own check for conflicts does not reach the old rules:
- `/intent-capture` has no step that checks a new request against existing rules.
- `/spec-writer` (`.claude/skills/spec-writer/SKILL.md:13`) is told to read CLAUDE.md and the "policy skills". **This project has no policy skills**, so README's AI safety rules are never read at spec time.
- The reviewer's "Conventions" pass (`REVIEW.md`, pass 8) checks CLAUDE.md only.

So the AI catches a conflict only when it happens to remember a rule from somewhere else. That's why it sometimes catches it and sometimes doesn't.

## A. Urgent: the item being built right now

*Update, later on 2026-11-24:* PR #32 (owner's chat overrides) put the three tiers into CLAUDE.md and part of README, which covers A1 and part of A5. The owner's per-topic decisions below cover the rest.

`20261124-injection-skip-invent-answers` is mid-build on `work/20261124-injection-skip-invent-answers`
(server side done, extension and Smart Filler not done). Its spec rewrites the "never invent" rule in
CLAUDE.md, and the branch changes **only CLAUDE.md** (`git diff origin/main origin/work/... --stat`).
After it merges, README will still say the opposite in these places:

| # | README says | The new spec says |
|---|---|---|
| A1 | `README.md:229` "Never invent the owner's answers." | Tier 3: the AI may invent. |
| A2 | `README.md:155` the AI "never invents an employer, date, degree, certification or skill" and "what it leaves unknown comes to you" | Tier 3 lets it invent anything not in tier 1 or 2. |
| A3 | `README.md:152` citizenship or permanent residency claims are "never used" | Tier 2: citizenship may be answered by reasoning from a similar saved answer. |
| A4 | `README.md:71`, `:107`, `:152-153`: work authorization, sponsorship, non-compete, notice period, pay, age 18+, government employment, relatives, conflicts of interest are answered **only** from what you wrote | These topics are **not listed** in tier 1 or tier 2, so by the spec's wording they fall into tier 3 ("may invent"). |
| A5 | `README.md:140` Auto Submit "goes to NeedsHuman instead of guessing" on "a required question with no answer" | An invented answer fills it, and in Auto Submit it is sent before you review it. The spec flags the AI-safety change but not this Auto Submit change. CLAUDE.md asks for your OK on both. |

Also reversed by this item, with no update planned:
- `docs/no-stop-filler.md` rule 6 (AI-check text stops the application) becomes "skip the question".
- `docs/no-stop-filler.md:63` (veteran and disability default to "No"). The builder's test changes now make veteran status with no saved answer `restricted` (commit `20c7339`, `server/test_server.py`).
- Gender, race and disability are not in tier 1 or 2 either. Today they are protected by `DEMOGRAPHIC` in `server/ai.py:126`, and `20261123-looser-ai-answers` says "the AI never invents an identity answer". The spec doesn't say whether that protection stays.

One more for your attention: commit `20c7339` changed expectations in existing tests, including one from
another item's locked acceptance tests (`test_acceptance_20261122_workday_fewer_stops`), marked
"owner-approved". Please confirm you approved those changes.

## B. Already contradicting before today

| # | Conflict | Evidence |
|---|---|---|
| B1 | README says "no generic answer", but the code has used a generic sentence since 2026-11-16. | `README.md:152`; `server/ai.py:572` `GENERIC_TEXT`, used at `:618` |
| B2 | The 2026-11-16 design says "Do you have X experience?" is answered **Yes** with "accuracy isn't checked". README says the AI never invents a skill. | `docs/no-stop-filler.md:34`; `README.md:155` |
| B3 | README says "every AI call uses Claude Haiku 5.5 only" with "no second try". The Automatic field recovery section, written later in a different voice, says recovery uses "the configured AI model" and allows two requests per field and eight per application. (The wording conflicts; I didn't check what the code does.) | `README.md:155`; `README.md:258` |
| B4 | `docs/no-stop-filler.md` still opens with "design, waiting for the owner's OK. Nothing here is built", but it was built on 2026-11-16 (commits `d5c9454`, `4c99cbb`). An agent reading it would think none of it exists. | `docs/no-stop-filler.md:3` |
| B5 | README's test command runs every server test file at once. CLAUDE.md says that makes them fail by interfering with each other. | `README.md:201`; CLAUDE.md "Things Claude gets wrong" |
| B6 | README's "Rules for working on this" is a copy of CLAUDE.md's conventions, but an older one: it lacks your 2026-11-23 change (tests run on real sites and stop at Review). After A1 the two copies will disagree on inventing answers too. | `README.md:224-232`; CLAUDE.md Conventions |

## C. Leftovers from the generic kit (wrong paths for this project)

The kit was written for a project that keeps tests in `tests/acceptance/`. This project keeps them
next to each part, as CLAUDE.md and `kit.conf` say. Agents that follow these files literally will
put files in the wrong place:

| File | Says |
|---|---|
| `work/README.md:13` | acceptance tests live in `tests/acceptance/` |
| `.claude/agents/test-writer.md:23` | default is `tests/acceptance/` |
| `.claude/agents/test-writer.md:28`, `work/_template/spec.md:27` | real samples go in `tests/fixtures/real/` (this project uses `smart-filler/test/fixtures/`) |
| `.claude/agents/test-writer.md:33` | may create only test files and files under `tests/fixtures/` |
| `work/_template/plan.md:29`, `.claude/agents/verifier.md:46` | example ids use `tests/acceptance/test_<id>.py` |
| `.claude/skills/spec-writer/SKILL.md:13`, `work/_template/spec.md:32` | "policy skills", which this project doesn't have |

## Decisions for you

1. **Tier 3 and the protected topics (A4).** Do work authorization, sponsorship, non-compete, notice period, pay, age 18+, government employment, relatives and conflicts of interest stay "only from what I wrote"? Or may the AI now invent them? My suggestion: they stay protected, as tier 2.
2. **Citizenship (A3).** May the AI answer it by reasoning from a similar answer, or does "never claim citizenship or permanent residency" stay?
3. **Gender, race, disability.** Do they keep the EEO chain (closest to your saved answer), as decided on 2026-11-23?
4. **Auto Submit (A5).** In Auto Submit, may an invented answer be sent before you've reviewed it? Or should a job with an invented answer on a required question wait for you?
5. **One home for the rules.** Make README's AI safety and Auto Submit sections the single source, have CLAUDE.md point to them instead of copying, and mark `docs/no-stop-filler.md` as history (built, partly replaced)?
6. **A conflict check at the start.** Add a step to `/intent-capture` and `/spec-writer` that quotes every existing rule a request touches, from README, CLAUDE.md and docs/, and asks you "keep, change, or make an exception?"
7. **Kit paths (C).** Fix the leftover `tests/acceptance/` and "policy skill" references to match this project?

Answers 1–4 belong in the current item's spec, before the builder starts on the extension and Smart Filler side.
Answers 5–7 are a separate chore item.

## Owner's decisions (chat, 2026-11-24)

Decisions 1–4, topic by topic, for a question the answer bank can't answer exactly.
Tier 2 means the AI may reason from a similar answer in the resume, standard answers or bank; if there's none, the job stops for the owner.
Tier 3 means the AI may make up an answer.

| Topic | Decision | Was (README) |
|---|---|---|
| Work authorization | Tier 2 | only from what the owner wrote |
| Visa sponsorship | Tier 2 | only from what the owner wrote |
| Citizenship | Tier 2, **including claiming citizenship** (the `CLAIMS_MORE` block in `server/ai.py` goes) | never claimed |
| Age 18+ | Only from what the owner wrote (unchanged) | same |
| Pay / salary | Tier 3: may invent when nothing is written | only from the owner's written position |
| Notice period | Tier 2 | only from what the owner wrote |
| Non-compete / non-solicitation | Tier 2 | Standard answers only |
| Government employment, relatives, board seats, conflicts of interest | Tier 2 | Standard answers only |
| Gender, race/ethnicity, disability | Tier 3: may invent when nothing is saved | closest to the saved answer, never invented (2026-11-23) |
| Auto Submit with an invented answer on a required question | Sent without waiting; logged as `ai` for review afterwards | NeedsHuman instead of guessing |

These change the AI safety checks and the Auto Submit rules. Each one was asked and answered one at a time in chat.
They still need to go into `work/20261124-injection-skip-invent-answers/spec.md` through a docs PR, with README.md and
`docs/no-stop-filler.md` added to its areas, so all three files say the same thing.

## Rerun, later on 2026-11-24 (main at `01f1daf`, plus PR #35)

Since the first run, PRs #32, #33 (rule wording) and #34 (CI on your Mac) were merged, and #35 is open.

### Status of the first run's findings
| # | Status |
|---|---|
| A1 never invent | **Fixed** on main (#32) |
| A2 "never invents an employer, date, degree, certification or skill" | **Open, on purpose.** #33 added "for any other question it may make an answer up" to the same README sentence (`README.md:155`), so it now says both. Waiting for your decision (PR #35, concern 7). |
| A3 citizenship claims | Fixed in **PR #35** (not merged) |
| A4 protected topics in tier 3 | Fixed in **PR #35** |
| A5 Auto Submit | Fixed in **PR #35** |
| Old design doc reversed | Fixed in **PR #35** (marked as history) |
| B1 generic sentence | **Open** in code (`server/ai.py:572`). The builder's spec replaces it. |
| B2 "experience → Yes, accuracy not checked" | **Open** (`docs/no-stop-filler.md:34`). The doc is now marked as history in PR #35, so README wins. |
| B3 recovery model wording | **Open** (`README.md:259`) |
| B4 "nothing here is built" | Fixed in **PR #35** |
| B5 README runs all server tests at once | **Open** (`README.md:201`) |
| B6 README rules out of date | **Fixed** on main (#32) |
| C kit paths and "policy skills" | **All open**, the same 8 places |

### New findings
**N1 (important). Once the live Workday tests are built, every test run would submit real applications, including CI on every PR.**
- `CLAUDE.md` (Conventions, #32): tests may submit real applications, at most 3 per run.
- `work/20261123-workday-real-url-tests/spec.md:36,47`: the live tests run inside `cd smart-filler && npm test`, and "they are not skipped". They use the owner's real name, phone and answers from `~/.jobapply-live/`.
- `.github/workflows/ci.yml:46` (#34): CI runs `cd smart-filler && npm test` on every pull request and on main, now on your Mac (`runs-on: [self-hosted, macOS]`). If the runner runs as your user (not checked), it can read `~/.jobapply-live/`.
- `.github/workflows/ci.yml:7` still says "Nothing here reaches a real job site".
- Builders (`CLAUDE.md` "Before you report done"), the verifier and the evidence check all run the tests too.

Result, once built: every PR, every builder's final check and every evidence re-run could send up to 3 real applications in your name. The ledger stops repeats on the same posting, so the 3 postings get used up quickly. Nothing is live yet: `smart-filler/test/live/` doesn't exist on main. This is a conflict between three files, not a reproduced bug.
Decision for you: should the live tests run only through their own command (`npm run test:workday-live`), not inside `npm test` and CI?

**N2 (fixed in PR #35 during this rerun).** PR #35's requirement 8 told the builder to rewrite the rule files, but #33's amendment says the builder "does not rewrite these files again". Requirement 8 now says the builder checks the merged text instead (commit on `docs/20261124-injection-skip-invent-answers-topics`).

**N3 (minor).** `work/20261124-injection-skip-invent-answers/spec.md` *Real-world check* still says "No real site is opened". #33 notes that the *Policies applied* line is out of date, but not this one. It is now a choice, not a rule.

**N4 (no conflict).** #33's rule "never hold or stop a builder because of usage" (`.claude/skills/orchestrate/SKILL.md:48`) and the context-window restart in `kit.conf` (`CONTEXT_RESTART_AT=70`) are different things. A restart replaces a builder; it doesn't hold it.

**Kept as is:** "stops at Review" in `filler/`, `smart-filler/src/` and `server/server.py` describes Manual mode, not a test rule. Old "never submit while testing" lines in finished work items (`20261122-workday-fewer-stops`, `20261123-answers-by-meaning`, `20261123-e2e-checks-stale`) are history.
