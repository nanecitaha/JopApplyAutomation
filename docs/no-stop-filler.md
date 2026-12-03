# No-stop filler: every application finishes without a person

Status: **history.** Designed and built 2026-11-16 (commits `d5c9454`, `4c99cbb`), with a log of later changes below. Parts are replaced by the owner's 2026-11-24 rules: rule 6 (an AI-check question now skips that question instead of stopping the application) and the EEO chain (answers follow the tiers in CLAUDE.md). When this file and CLAUDE.md or README.md disagree, CLAUDE.md and README.md win. See `work/20261124-injection-skip-invent-answers/spec.md` and `work/_reports/rules-audit-20261124.md`.

## Goal

The filler never waits for a person on a question, unless the person turns on **Wait for me** (Workday in this Chrome only, owner 2026-12-03: a stop then waits for them to fix it, with a countdown; see README.md). Every field ends up filled, and every application ends in one of two states:
- **submitted** (auto mode) or **ready** (manual mode), or
- **parked** as ActionNeeded (`needs_human`), with the reason, screenshots and steps tried saved, while the queue moves on.

A job is parked for only four reasons: a protected question with no profile answer, an AI-check field, a CAPTCHA or bot check, or a required field that could not be filled within its limits.

## What stops today (dev at f18a971)

Auto mode already submits and moves on (`filler/panel/panel.js` `applyToCurrent` → `autoBlockReason` → `autoSubmit`). A job gets parked when `autoBlockReason` finds a required field with no answer. Those fields come from:

| Where | What happens | File |
|---|---|---|
| AI is allowed to say "unknown" | Unknown is "the last resort", and the rule is "never stretch a skill/years; answer No if it isn't in the resume" | `server/ai.py` `SYSTEM_TEMPLATE`, `ANSWER_SCHEMA` |
| Answer not exactly one of the options | Answer thrown out as `rejected`, never retried | `server/ai.py` `check_answer` / `_pick_options` |
| Legal/work/pay topics not in Standard answers | `needs_standard`, never asked. Topics include consent/terms/certify/signature, background/drug check, in-office/relocation | `server/ai.py` `LEGAL_TOPICS`, `WORK_TOPIC`, `PAY_TOPIC` |
| Date pieces with no context ("Month", "Year") | `unknown` | `server/ai.py` `DATE_PART` |
| EEO with no "decline" option | `restricted` (bank only) | `server/ai.py` `DEMOGRAPHIC`, `NEVER_AI` |
| Workday check boxes | Ticked only from an exact bank answer; anything else `unknown` | `filler/workday/engine/engine.js` ~L661-711 |
| AI off, or AI call fails | `unknown` | engine.js ~L716-731 |
| Widgets that aren't input/select/textarea/`role=combobox` | Not seen at all by the general filler | `filler/content.js` `collect()` |
| Workday: Next doesn't move on 3 times | `needs_human` | engine.js ~L1785-1791 |

## Rules (agreed with the owner, 2026-11-16)

### 1. Experience and skills (not protected)
- "Do you have X experience?" → **Yes**.
- "How many years of X?" → the **minimum the job posting states** for X, if it states one. Otherwise **the applicant's longest experience span on their resume** (worked out from the resume dates and given to the AI as a fact, not guessed).
- Accuracy isn't checked here: the applicant explains in the interview.

### 2. Protected questions (answered only from the applicant's profile)
For now all 15 are protected, until the owner picks which to keep:

| # | Question | Answer from |
|---|---|---|
| 1 | Legally authorized to work in [country] | profile |
| 2 | Needs sponsorship now or in the future | profile |
| 3 | US citizen / "US person" (export control) | profile |
| 4 | Criminal convictions / felonies | profile |
| 5 | Active security clearance (and level) | profile |
| 6 | Holds a specific license (CDL, RN, PE, CPA, bar) | profile, else "No" |
| 7 | Highest degree completed / degree in X | profile |
| 8 | Holds a specific certification (AWS, PMP, CISSP) | profile, else "No" |
| 9 | Worked for this company before | profile (resume work history) |
| 10 | Related to a current employee / conflict of interest | profile |
| 11 | Bound by a non-compete or similar | profile |
| 12 | At least 18 years old | profile |
| 13-15 | Gender / race / ethnicity, veteran, disability | EEO chain below |

A protected question with no profile answer **parks the job** (auto mode moves on). It is never guessed.

Note: 6 and 8 default to "No", which matches the "else No" column, but they conflict with rule 1 ("Yes" for experience). Protected wins: a license or certification is checked, a skill is not.

### 3. EEO chain
1. "Decline to self-identify".
2. The closest decline wording on the form ("I don't wish to answer", "Prefer not to say"), matched by the existing `DECLINE_OPTION`.
3. The fallback the applicant picked at account setup (for example Gender: "Woman"; race/ethnicity: their pick).
4. Veteran and disability: **"No"** (setup shows "No" pre-selected, and the applicant can change it).

### 4. No longer protected: tick or answer what's needed to get through
- Terms, privacy, SMS, arbitration, "I certify the above is true", signatures (typed full name, today's date): **accept / tick / sign**.
- Background check, drug test, credit check consent: **Yes**.
- In-office, hybrid, on-site, relocation, travel, shifts, willingness: **Yes**.
- Pay: unchanged (from Standard answers; the bracket rules in `ai.py` stay).
- Start date: unchanged (three weeks out).
- Date pieces with no context: the AI picks from the section and resume, else the fixed default (today's month/year).

### 5. Free text
The AI writes a short answer from **the job posting + resume + answers already given on this form** (so it stays consistent with them). Same length limits and safety checks as today (`check_answer`: no links or emails that aren't the applicant's, no markup, no claim of being written by hand).

### 6. AI-check fields: hard stop
Any field or page text that asks whether a bot/AI is filling the form, or gives instructions to an AI, **stops that application at once**: no more fields, no Next, no Submit. It is parked with reason "AI check", the text and a screenshot, and auto mode moves to the next job. The filler never answers it and never claims to be human.

Detection, all three run before anything on the page is filled:
1. Keywords: the existing `BOT_CHECK` and `INJECTION` patterns, widened (AI, bot, automated, robot, language model, LLM, ChatGPT, assistant, "if you are an AI", "humans leave this blank", "do not check this box").
2. The AI's own judgment: the per-page sorting call has an **ai_check** category, for wording nobody has thought of.
3. Hidden fields (display:none, off-screen, zero size, opacity 0) are never filled. A hidden field that mentions AI or bots is a hard stop.

Today `BOT_CHECK` gives `human_check` and `INJECTION` gives `suspicious`. Both just leave the field blank. They become the hard stop.

CAPTCHAs work as today: parked, never worked around.

## The answer ladder (each step runs only if the one before failed)

1. **Answer bank** (exact or fuzzy, as today).
2. **Sorting, one AI call per page**: each field is `normal`, `protected:<n>`, `eeo`, or `ai_check`. Keywords run first, and the AI handles the rest. `ai_check` → hard stop; `protected` → profile or park; `eeo` → EEO chain.
3. **AI answer with context**: the rules above. `unknown` is **no longer allowed** for normal fields (removed from the schema for them). Choice fields must return one of the listed options.
4. **Option repair**: if the answer isn't exactly an option, closest match first (plain-text and word overlap). If nothing is close, one more AI call: "pick exactly one of these: [...]".
5. **AI generic mode**: "give the most broadly acceptable answer; never refuse".
6. **Fixed defaults by field type (no AI)**: select → "Other", a neutral option, or the first real option; yes/no → Yes (willingness/experience); text → a short generic sentence from the resume summary; textarea → the generic paragraph; number → the years rule; date → three weeks out (start) or today; required check box → tick.
7. **Site rejects it**: read the error next to the field, give it back to step 3, at most 2 times, then use step 6.

**Optional fields**: today the Workday engine leaves optional fields that aren't in the bank empty (no AI cost). That stays. Only required fields, and optional ones the bank already answers, get filled.

### Learning: answers go into the answer bank automatically
Every answer from steps 3-6 is saved to the applicant's answer bank, tagged with where it came from: `bank`, `ai`, `ai_generic`, `default`. Protected and EEO answers are never saved this way. The owner and Claude audit the `ai_generic`/`default` ones together when the owner asks. Each application also keeps a "generic answers used" list, shown on the job.

## Widgets: open → read → choose → select → check, then the field agent

Each field goes through: **saved recipe → known pattern → field agent → check → skip (optional) or park (required)**.

### Known patterns (fast, no AI)
For `select`, `role=combobox`/`listbox`/`option`, react-select, MUI Autocomplete, search-as-you-type, card radios, and Workday prompts (nested):
1. Open it (click, or focus + ArrowDown; for search, type a word the AI suggested).
2. Wait until the page is still for ~300 ms (MutationObserver), not a fixed delay.
3. Read every option, scrolling long lists until no new ones appear.
4. Choose with the answer ladder, from the options read.
5. Select with **real input** (Chrome debugger connection, like `filler/workday/cdp-page.js`): keyboard first, then click.
6. Check the field shows it; else retry the other way.
7. Nested list → repeat; search finds nothing → a broader word, then the first letter, then empty.
8. After each answer, scan the form again (answers can reveal new questions).

`filler/content.js` `collect()` today only sees input/select/textarea/`role=combobox`. It gains: anything with an ARIA form role, plus "looks like a question" blocks (a label and something clickable) for the agent.

### Field agent (for anything the patterns don't handle)
A loop on one field: screenshot of the field's area + its accessibility tree + the question + the answer wanted → **haiku-5-5** returns one action (click element, type, key, scroll, or STOP) → done with real input → look again.
- At most **8 actions per field**. Stops early if two screenshots in a row look the same.
- Clicks only inside the field's area. It can't press Submit/Next, follow links or close the tab.
- STOP if it sees anything AI-check-like (hard stop as in rule 6).
- **"Done" is the result, not the method**: the field shows a value, its required/invalid marker (`aria-invalid`, red error text) is gone, and Next moves on.
- When Next doesn't move on: gather every error message on the page, trace each to its field, run the agent on those.
- When the agent succeeds, its steps are saved as a **recipe** keyed by site + field structure, and the next time it's replayed with no AI. Recipes are audited like the bank.

## Limits per application

| Limit | Value | When reached |
|---|---|---|
| Answers and sorting | 60 AI calls | remaining fields use the fixed defaults; still finishes |
| Field agent | 40 actions, 8 per field | required unfilled field → park |
| No progress (no field confirmed and no new page) | 90 s | park |
| Total time | 8 min | park |

Each application logs its calls and time. The caps get set from real numbers after ~50 runs.

## What changes, by file

- `server/ai.py`: new prompt rules (1, 4, 5); `unknown` only for protected; option repair; generic mode; fixed defaults; sorting call with `ai_check`; `BOT_CHECK`/`INJECTION` → hard stop; years fact from the resume; EEO chain; per-application call counter (60).
- `server/server.py` / `server/store.py`: auto-save to the bank with `source`; "generic answers used" per application; recipes table; field-agent endpoint (`/ai/field-step`, image + tree → one action); the 40/8 counters.
- `server/onboarding.py` + gateway setup: EEO fallbacks; veteran/disability default "No"; profile answers for the protected list.
- `filler/content.js`: wider `collect()`; open→read→choose→select→check loop; hidden-field rule; AI-check hard stop; agent loop with trusted input.
- `filler/panel/panel.js`: `autoBlockReason` parks only for the four reasons; 90 s / 8 min timers; AI check as its own reason.
- `filler/workday/engine/engine.js` (and its `smart-filler/src` copy via `sync-engine.mjs`): check boxes from the ladder, not only exact bank; AI-off/failed → fixed defaults; agent hook before giving up on a field; AI-check hard stop.

**Data**: new settings (EEO fallbacks, protected-list profile answers) and new tables/columns (bank `source`, recipes, generic answers per application) change the live DB. Per the project rules that needs the owner's go and a backup first, at go-live.

## Tests (narrow, local only)

- Python unit tests for the new `ai.py` rules, with the AI call mocked: unknown removed, option repair, generic mode, defaults, protected → park, EEO chain, ai_check → stop, years rule.
- Local fake forms in `smart-filler/mock` / `filler/test-harness`, on ports 5975/5080 with test data: react-select, a nested list, a long list, a search box, card radios, an unknown custom widget (agent), a hidden honeypot, an AI-check checkbox, a field that rejects the first answer.
- Never against the live app on 5070, the real database, or a real job site. No real Submit.

## Build order

1. Answer ladder on the server (biggest win: removes most stops).
2. Protected/EEO/AI-check sorting and hard stop.
3. Auto-save to the bank + "generic answers used".
4. Widget loop in `content.js`.
5. Field agent + recipes.
6. Limits and timers.
7. Go-live: backup, migration, restart (after the running-work check).

## Built

### Step 1: answer ladder on the server (`server/ai.py`), not live
- Prompt: experience questions are "Yes"; years = the posting's minimum, else the applicant's longest span (`longest_span_years`, school lines skipped, sent as an applicant fact); willingness/consent/checks/signatures accept; a broadly acceptable answer when nothing says; "unknown" only for `must_be_stated`.
- `LEGAL_TOPICS` keeps only criminal, citizenship, clearance and non-compete. Consent/terms/certify/signature, biometrics, background/drug/credit checks and on-site/relocation are now answered (rule 4). Work authorization/sponsorship/18+ (`WORK_TOPIC`) and pay stay as before.
- Date pieces outside Education go to the AI, with the month/year default as the fallback.
- Option repair (`repair_option`): yes/no prefixes, numbers into ranges ("seven years" → "6+"), containment, word overlap. Multi-select drops parts that aren't listed.
- Ladder: first call → a **second try** (`SECOND_TRY`) only for normal questions still blank → **fixed defaults** (`default_answer`). Each answer carries `source`: `ai`, `ai_generic` or `default`. A bad reply (cut short, empty, malformed: `AiReplyBad`) falls back. A missing key, the spend limit or a connection error still fail the call, as before.
- Tests: `test_server.Answers`, `SavedAiAnswers`, `JobLocationRoute` (44) and `test_repair` (6) pass.

Still as before until later steps: Workday check boxes only from an exact bank answer and optional fields left empty (filler side, step 4), and no per-application AI call cap yet (step 6). At most one extra AI call per batch of questions.

### Step 2: protected list, EEO chain, AI-check hard stop, not live
- **Protected topics** (`server/ai.py`): from Standard answers only, else the job waits: criminal, citizenship/export control/"US person", clearance, non-compete, **relatives at the company / conflict of interest** (new). From Standard answers and the bank: work authorization, sponsorship, 18+, pay (as before). From the resume, always asked (`RESUME_TOPICS`): **degree** (not found → waits), **license, certification, worked here before** (not found → "No"). Protected questions never get the second try or a generic default.
- **EEO chain** (`eeo_answer`, no AI): a decline option (wider `DECLINE_OPTION`), then the person's saved fallback (`eeo_fallbacks` setting: gender/race/hispanic/veteran/disability, with Woman↔Female and Man↔Male), then "No" for veteran and disability (`EEO_DEFAULTS`, also the setting's default in `store.DEFAULT_SETTINGS`). Nothing saved and no decline → waits. Age, orientation and pronouns: decline if offered, else wait. Source `eeo`.
- **Account setup** (`gateway/gateway.py`, the "I set these up for you" page): a new "If a form won't let you decline" section with one list per category; veteran and disability show "No" chosen. Only listed choices are saved. The finder dashboard doesn't show these yet.
- **AI-check hard stop**:
  - Server: `AI_CHECK` words (plus the old `BOT_CHECK`/`INJECTION`, which no longer just leave a field blank) give status `ai_check` without asking the AI; the AI can also return `ai_check` for wording the list misses. Professions ("an AI engineer", "an AI researcher") are excluded.
  - Browser filler: `filler/lib/match.js` has the same words (`AI_CHECK`), a narrow page list (`AI_CHECK_PAGE`, since the page holds the posting) and `HIDDEN_TRAP` (bot/robot/honeypot). `content.js` `aiCheck()` checks every field, its options and hints, every hidden or concealed field (CAPTCHA parts skipped), and the page; it's a `block` blocker with `aiCheck: true`. Text boxes that are see-through, tiny or off the page (`concealed`) are never filled. `fill()` marks an AI-check field `ai_check` and never fills it.
  - Panel (`panel.js`): an AI check found by the scan stops before the resume, any field or the AI; one found while filling, or returned by the server, throws `AiCheckStop` before any of that batch's answers go in. The job ends `needs_human` with the AI-check reason, in Auto and Manual (it never waits for Submit). Fields the bank filled before a late AI check stay on the page, unsent.
  - Workday engine (`smart-filler/src/engine.js`, copied by `sync-engine.mjs`): `aiCheckOn(state)` before each page is filled and after each fill round; an `ai_check` AI answer stops the page. The run ends `needs_human`.
  - `server/test_server.py` keeps the three copies of the words the same.
- Tests: `test_server.Answers`, `SavedAiAnswers`, `JobLocationRoute`, `test_repair` (57), the two gateway setup tests, and `smart-filler/test/ai-check.test.js`, `answers.test.js`, `extension-workday.test.js` (14), plus `smart-filler/test/filler-ai-check.test.js` (4): `content.js` in headless Chrome on local fake forms (an ordinary form with hidden widget mirrors, styled radios and a CAPTCHA textarea is not an AI check; a hidden `bot_field`, a visible AI-check box and page words aimed at an AI are; an off-page box is never a field).

Not done in step 2: the Workday engine's own EEO path (a saved opt-out with no opt-out option goes to its AI choice reader, not this chain), and the finder dashboard has no EEO fallback editor yet (only account setup has it).

### Step 3: learning into the answer bank, not live
- **What's saved** (`ai.learned_entries`, called by `/ai/answer` in `server/server.py`): the AI's, the second try's and the default's answers to **choice** questions (lists, radios, buttons, multi-selects, single check boxes), as new bank entries `auto_<hash of the wording>` with `auto: true`, `source` (`ai`, `ai_generic`, `default`) and `jobUrl`. The aliases use `ai.normalize_question`, a port of `filler/lib/match.js` `normalize()` (a test runs both on the same wordings).
- **What isn't**, on purpose: free text (written for each job's posting, rule 5, so saving it would put one company's "why us" on the next form), protected and EEO questions, years questions (they follow each posting's minimum), dates and start dates, and anything naming "this company/job" or "our team/products/mission". A question the bank already has is never replaced: what the person saved always wins.
- No database change: an entry's extra fields live in `answer_bank.data` (JSON), and the source of each answer was already a column of `application_answers`.
- **Generic answers used, per application**: the panel and `content.js` now carry each answer's ladder step to the application log (`application_answers.source`: `ai`, `ai_generic`, `default`, `eeo`); the Workday engine passes it in its field rows. `ai`, `ai_generic` and `default` wait on the dashboard's review list (`store.AI_SOURCES`), which is the audit list. The dashboard names them "AI", "AI, generic answer", "Generic answer (no AI)", "EEO fallback".
- **Saved, not trusted** (2026-11-20): an `auto` entry is the AI's suggestion, not the person's answer. Until it's approved it never answers a form (`filler/lib/match.js` `matchQuestion` skips it), never counts as evidence of work status (`smart-filler/src/recovery.js` `permanentEvidence`) and is never sent to the AI as a fact (`server/ai.py` `facts_from_bank`). Found live on NCR Atleos: the AI's answer to "Are you currently employed by any … government?" was saved and then filled "Is any Family member currently employed by … government?" on the next run. A loose (word-overlap) match also never crosses who a question is about: you vs a family member, relative, spouse and so on (`samePerson`), and the "Worked here before" topic leaves out government-employment questions (row 84 of the same run took "Are you a former Employee/Contractor?" for "have you or any Family member(s) been employed by any … government").
- **Only from what you wrote** (2026-11-23, work item `20261122-workday-fewer-stops`, `server/ai.py` `PERSONAL_TOPICS`; replaces the 2026-11-20 rule, under which these never reached it): work authorization and sponsorship, government employment, family and personal relationships, board seats and conflicts of interest, non-compete and non-solicitation, notice period and years of related/professional experience. Before any AI call, `personal_covered` checks each topic against its source: Standard answers, or also a saved bank answer that isn't `auto` (work authorization, sponsorship, notice period), or the resume (years). Not covered: `needs_standard` with `NOT_COVERED`, never sent, so it is left for you and the Workday stop names it. Covered: sent as `must_be_stated` (no second try, no default, no "else No"), and the answer must carry a `basis` that `quoted` finds word for word in what was sent; it is never reused from `ai_answers` or learned into the bank, and waits on the review list. Work status also never names citizenship or permanent residency (`CLAIMS_MORE`) or answers another country you haven't written about; the Workday engine adds its country check (`statusScope`) and claim check (`vetChoiceClaims` with `statusFacts(bank, stated)`, `stated` read from your Standard answers by `stated_status`). The other AI routes (field agent, repair, option choice) already need a saved answer. Sponsorship matching: a loose match whose saved answer is none of the choices gives way to the saved sponsorship answer that is one (`matchQuestion`).
- **The audit** (`finder/src/ui.js` `reviewAnswer`): rejecting an answer also deletes its `auto` bank entry, so the next form asks again; approving or correcting makes the entry the person's own (`auto: false`). Entries the person made are never deleted from there.
- The extension gets new entries the next time it syncs its bank from the server (`/bank`); until then, the same question on another form goes to the AI again.
- Tests: `test_server.LearnedAnswers`, `Batches`, `Answers`, `SavedAiAnswers`, `JobLocationRoute`, `test_repair` (74), `finder/test/ui.test.js` review tests (2), and the smart-filler extension tests from step 2.

### Step 4: widgets in the browser filler, check boxes in the Workday engine, not live
- **More widgets found** (`content.js` `collect()`): a button that opens a list (`aria-haspopup="listbox"`: Radix, Headless UI, MUI Select) is a dropdown (`combo`); ARIA radio groups (`role="radio"` divs, card radios) are `buttons`; ARIA check boxes and switches are `check1`, or `checkbox` in a `role="group"`; a list that stays open (`role="listbox"`) is `buttons`, or `checkbox` when `aria-multiselectable`. A list that a dropdown opened is never taken for a field of its own. Their state is read from `aria-checked` / `aria-selected` / `aria-pressed` (`isOn`).
- **The loop** for dropdowns: open (scripted click, then ArrowDown, then real input) → **wait until the list stops changing** (`settledOptions`, ~300 ms of the same options, not a fixed delay) → **read every option**, scrolling long lists that draw only what's in view (`scrollOptions`; `readOptions` now sends up to 300) → choose: the option that says the answer word for word anywhere in the list, else the closest of the whole list (so "City 150" isn't matched to "City 193" because only that one was in view) → select (`pickOption`: scripted click, then a real click, then the keyboard: ArrowDown until it's the active option, then Enter, scripted then real) → **check** the field shows a value.
- **Search boxes** (`fillSearchBox`): the whole answer, then its first two words, its first word, its first letter; an option containing the answer wins, else the closest result ("Irvine, CA" → "Irvine, California, United States"). Schools still never take a loose match: "Other" instead.
- **Real input** (`background.js` `trustedInput`): a mouse click at the page's coordinates (top frame only) or keys to the focused element, through `chrome.debugger` (the extension already has the permission), attached only for that action. Used only when a widget ignored the scripted click or key. Chrome shows its "started debugging" bar while it's attached.
- **Workday engine** (`smart-filler/src/engine.js`): a required check-box group the bank doesn't answer goes to the answer ladder (answers like "Day; Weekend", ticked by `put`), and a box the bank matches only loosely is treated like one the bank doesn't have (required → ladder, optional → left). Optional boxes and groups stay empty.
- Not done: nested lists in the browser filler (the Workday engine already handles Workday's), and anything with no ARIA roles at all (that's the field agent, step 5).
- Tests: `smart-filler/test/filler-widgets.test.js` (6: button dropdown, 200-row list, ARIA radios/box/list, a widget that only takes real clicks, react-select, a search box) and `checkbox-ladder.test.js` (2), plus the step 2 fake-form tests and the existing engine tests (`choices`, `engine`, `verify`, `blockers`, `extension-workday`).

### Step 5: the field agent and recipes, not live
- **Server** (`server/ai.py` `field_step`, route `/ai/field-step`): the question, the answer, the field's kind, a numbered element list (ref, role, text, state; at most 150), what was tried (at most 10) and a picture (JPEG/PNG data URL) go to **haiku-5-5** (vision), which returns one action: `click`, `type`, `key`, `scroll`, `done`, `stop` or `ai_check`. Page data goes only in the `<field>` data block. `check_field_step` is the gate: only a ref from the list, only listed keys (Enter, ArrowDown, ArrowUp, Escape, Tab, Space), and typed text only when it's part of the answer. An AI check in the question or elements stops without calling the AI.
- **Recipes** (`db/schema.sql` table `field_recipes`, per person, by site and the field's shape; `store.get_recipe`/`save_recipe`/`forget_recipe`; routes `/recipes/find|save|forget`): steps of `{action, where (field or popup), path, role, text, key}`; the answer appears only as `{answer}`, and a recipe that would keep any other typed words is refused. **New table** (created by `schema.sql` on start, `IF NOT EXISTS`): no existing data changes.
- **Extension, background** (`filler/background.js`): `agentStep` adds a cropped picture of the field's area (`chrome.tabs.captureVisibleTab`, top frame only, at most 900 px wide, JPEG) and counts actions, **40 per application** (`agentReset` at the start of each job); `trustedInput` can also type for real (`Input.insertText`); `recipeFind/Save/Forget` relay to the server.
- **Extension, content** (`filler/content.js`): `agentFill(f, answer)`: a saved recipe first (replayed, checked, forgotten if it no longer works), else up to **8 actions**: the field's block (`regionOf`, never the whole page) and anything that opened since the first fill attempt are listed (`agentTree`; Submit, Next, Apply, links that leave the page, file and password boxes are never in it), each action is done scripted and then with real input if nothing changed, and "done" is checked on the page (`agentDone`: the field shows a value; for a block with no known field, its error is gone and it shows the answer). It stops early when the same look comes back three times. What worked is saved as a recipe.
  - Hooked in where a fill fails: bank answers in `fill()` and AI answers in `fillAi()` (`fillOrAgent`), only when the panel turns it on (`agent: settings.useAi`). An AI check met by the agent stops the application (rule 6).
  - **After Submit**: `errorFields()` finds what the site flagged (`aria-invalid`, `role="alert"`, error classes), each flag's question block and its question; `agentAnswer` fills it (known way first, then the agent).
- **Panel** (`panel.js`): when the site rejects the form after Submit, `repairFlagged()` once: the flagged questions go through the answer ladder, are filled, and Submit is pressed once more; an AI check there stops the job.
- Tests: `test_server.FieldAgent` (4) with the other server answer tests (66 in all); `smart-filler/test/filler-agent.test.js` (3: a no-role dropdown flagged after Submit is filled, saved and replayed with no AI; a known field the patterns can't fill; the AI check, the 8-action cap and the same-look stop) with the other fake-form tests (16 in all).
- **Not tested**: the background's picture and relay and the panel's repair-after-Submit round run only inside the real extension, so they're covered by syntax checks and the content-side tests only. The first real try should be a form you watch.

### Step 6: limits and timers, not live
- **Server caps per application** (`store.application_ai_calls`: this job's AI calls since its latest application began): **60 answer calls** (`ai.ANSWER_CALLS_PER_APPLICATION`; past it, `answer_questions` uses the fixed defaults with no AI) and **40 field-agent actions** (`ai.AGENT_CALLS_PER_APPLICATION`; past it, `field_step` returns stop). The extension also counts the agent's 40 per application and 8 per field (step 5).
- **Timers** (`filler/lib/limits.js`, used by `panel.js` `batchLoop`), **Auto mode only**: the job is parked (`needs_human`, with the reason) when nothing has moved for **90 seconds** or after **8 minutes** in all. With **Wait for me** on, the minutes the person set are added to both (`limitsFor` in `filler/lib/limits.js`; owner, 2026-12-03). These clocks don't run on Workday jobs, so today that only matters once the in-tab filler gets Wait for me. "Moved": anything the panel says, each field the page filled and each agent action that changed it (`content.js` `progressed()` → a `progress` message), and our own server working (`alive()`: tailoring, answering). The general filler's tab is sent to `about:blank`, which ends that job's work; the Workday filler is stopped through its `stop` object.
- **Never once Submit is pressed**: `autoSubmit` and the Workday filler's `beforeSubmit` (new `onSubmit` option in `filler/workday/run.js`) mark the job as submitting, and from then on no clock stops it; a clock that ran out just before refuses the Submit instead. Manual mode and the server's page-by-page filler (`filler: 'smart'`, which keeps its own limits) run no clock.
- Tests: `test_server.ApplicationLimits` (3), `smart-filler/test/limits.test.js` (2). The panel's clock itself runs only in the extension.

## Go-live (2026-11-16)
- Smart Filler **3.4.0** (`filler/manifest.json`).
- Data: **no existing table or row changes**. New: the `field_recipes` table (made by `db/schema.sql` on start), the `eeo_fallbacks` setting (its default comes from `store.DEFAULT_SETTINGS`), `auto`/`source`/`jobUrl` inside new answer-bank entries' JSON. A copy of the database is taken first anyway.
- Steps: running-work check → database copy → fast-forward the live folder's `dev` to this branch → restart the app (`Close Job Apply.cmd`, then the "Job Apply (start)" task) and the gateway's app pool (`gateway.py` changed) → check. Then: reload the VPS Chrome's own Smart Filler from the live `filler` folder; other people download Smart Filler again.

## First tests (2026-11-17), Smart Filler 3.4.1
- **C2Q Health Solutions** (Workday, Manual): filled to Review, you pressed Submit, and the panel logged "the tab was closed without submitting". `waitForSubmit` read the page while it was loading the next one, and any failed read counted as a closed tab. Now only a tab that's really gone counts; a tab that stays unreadable for a minute asks you to use the buttons.
- **DraftKings** (Workday account): after Create Account the site showed its sign-in choices (no password box), which `accounts/src/signup.js` took as signed in; signing in then wanted the email confirmed, and the panel waited for **Done**. Now the sign-in choices count as `verification_pending`, and while you confirm the email, `filler/workday/run.js` signs in again every 20 seconds (`signInAgain` in the engine), so Done isn't needed.
- Tests: `accounts/test/signup.test.js` (29, one new), `smart-filler/test/extension-workday`, `account-hold`, `extension-panel-workday` (11).

## Open

- Which of the 15 protected questions to keep (all 15 until the owner picks).
