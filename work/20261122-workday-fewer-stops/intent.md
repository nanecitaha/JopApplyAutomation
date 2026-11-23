---
id: 20261122-workday-fewer-stops
title: Workday runs answer from your saved answers and instructions instead of stopping
type: feature
status: draft
originator: owner
created: 2026-11-22
---

# Intent: Workday runs answer from your saved answers and instructions instead of stopping

## Problem
In the owner's words: "Workday application stop frequently, how ever set up should either make filler choose from
saved answers or make ai to come up with a decision with using given instructions or using resume and answers, fix it"

The owner notices it when Workday jobs end as **Needs you** instead of reaching Review.

What the code does today:
- Since 2026-11-20 (commit baeeaae, `server/ai.py` `PERSONAL_FACTS`), the AI is never asked about these topics,
  however the owner has set things up. Only an answer saved in the bank, matched by the filler, fills them:
  - work authorization and sponsorship;
  - non-compete and non-solicitation;
  - notice period;
  - years of related or professional experience;
  - government employment;
  - relatives or friends at the company;
  - board seats and conflicts of interest.
- For these topics `/ai/answer` returns `needs_standard` even when the dashboard's Standard answers cover the topic,
  so the run stops.
- Dropdowns, radio groups and search lists also stop when no option matches the saved wording exactly and the AI picks
  none.

The Workday filler (`smart-filler/`, and its copy in the extension) uses the same server routes, so all of this hits
Workday runs directly.

## Proposed outcome
1. Saved answers in the bank are used first, as today.
2. Next, the AI decides from the owner's Standard answers (dashboard), saved bank answers and resume. It applies them
   to any question they cover, however the question is worded. This includes the personal and legal topics listed
   above.
3. The AI never makes up a fact that none of these states. When nothing the owner has written covers a question, the
   run still stops, and the stop names the question, so adding it to Standard answers fixes it next time.
4. Each AI answer in the run report says which Standard answer, saved answer or resume line it came from.
5. This applies on every site, since all sites share the server's AI rules.

How the owner will check it:
- On saved copies of real Workday pages (`smart-filler/test/fixtures/`) and the mock Workday site, never submitting,
  a run whose Standard answers cover these topics reaches Review without stopping on them.
- On the same pages, a question that nothing covers still stops, by name.

## Affected users and systems
- The owner, and anyone who sets up Standard answers.
- Code: `server/ai.py` (the `PERSONAL_FACTS` rule and the answer rules), the Workday engine's stop reasons and report
  (`smart-filler/src/`, synced into `filler/workday/engine/`), the dashboard's Standard answers help text
  (`finder/src/ui.html`), and the README's *AI safety* section.

## Constraints
- **This deliberately loosens an AI safety rule** (the one added 2026-11-20). The owner asked for it. The spec must
  flag it.
- Demographic and ID questions stay bank-only and are never sent to the AI: SSN, date of birth, gender, race,
  disability, veteran status, and the other private IDs.
- CAPTCHAs, email codes and sign-in problems still stop.
- The spend limit and the AI model (Claude Haiku) stay the same.
- Nothing is ever submitted to a real site while testing.
- The NCR Atleos problem must not come back. On 2026-11-20 the AI answered government employment, personal
  relationship and board questions that nothing the owner had written covered.

## Out of scope
- Solving or bypassing CAPTCHAs or email codes.
- Changing the demographic and ID rules.
- Work Experience and Education sections. These are filled from `private/experience.json` by their own code, never
  from the bank or the AI (`smart-filler/src/engine.js:903-906`, `:1195` onward).

## Open questions
- Should AI answers on these personal topics be saved like other AI answers? Suggested: yes, saved as an unapproved
  suggestion (`auto`), never reused or sent back to the AI until the owner approves it on the dashboard.
- Bug-hunt item `20261122-stale-tests-on-main` (PR #2) assumes the 2026-11-20 rule stays. Its three AI tests (1–3)
  and its help-text change must follow this item's rule instead. The spec should say which item owns them.
