# Workday field agent

Branch `feature/workday-field-agent` (off `dev`, 2026-11-17). Not live.

## Why

On Nov 17 three Workday runs stopped on dropdowns the filler could not settle with text alone:

- **SHI**: "How Did You Hear About Us?" saved as "Other Job Board". The site's "Job Board" is a category that opens a
  sub-list (Indeed, LinkedIn, ...). The AI picked "Job Board", the click opened the sub-list, and the run reported
  "did not retain".
- **Duck Creek**: Workday prefilled ethnicity "Asian ...". The saved decline was matched to "I do not wish to answer."
  but Workday ignored the click twice.
- **M&T Bank**: the posting was gone ("The page you are looking for doesn't exist"), but a browser error came first and
  the run said "unexpected browser or filler error".

The old repair (`/ai/repair`) sent the question, option labels and an error message. It could not see that a click
opened a nested list, that React set the value late, or that the old value stayed.

## Design: observe, act, verify

`smart-filler/src/agent.js`, called from `recoverFields` in `engine.js` for Workday `listbox` and `multiselect` fields
that block Next (no match, not kept, incomplete selection, conflict, required and empty).

Each round the filler sends `/ai/workday-step`:

- question, saved answer, alternates, the rules for this question and the allowed labels
- what the field shows now, whether its list is open, what the last action did ("the field still shows X", "a list
  opened", "the list changed (6 options now: ...)", "refused: ...")
- the options with refs (parent = opens a nested list), the field's own controls with refs
- a cleaned HTML fragment of the field and its open list: no scripts, styles, pictures, hidden or password inputs, ids,
  classes or handlers; emails and long numbers masked; 9000 characters at most
- a JPEG cropped to the field and its list (Smart Filler: `captureClip` in `cdp-page.js`; Playwright: `screenshot({ clip })`)

The AI answers with up to four actions: `open`, `click ref`, `type text`, `key ref`, `scroll ref`, `wait ms`, `reread`,
`done`, `stop`, `ai_check`. The server drops any action with a ref that wasn't in the view; the filler checks again
against its latest view (a redraw that removes a ref stops the chain, and the AI gets a fresh view), refuses an option
the policy doesn't allow, and runs the rest with real mouse and keyboard input. The AI never runs code or names a
selector. "done" is only a claim: the filler waits for React to settle and checks what the field shows. At most 6 rounds
per field, 8 fields per page; the server's 40 field-agent calls per application still apply.

## What may be left in a field (`agentPolicy`)

| Question | Allowed |
| --- | --- |
| Ordinary ("How did you hear", degree, field of study) | Any offered option; the AI must pick the closest in meaning |
| Race / ethnicity / Hispanic | Saved answer; else an equal decline in any wording; else **the first real option in the site's order** (the owner's rule, logged in the run as "your race fallback") |
| Gender, disability, veteran, orientation | Saved answer or an equal decline; nothing offered: left for you |
| Work authorization, sponsorship, consent | Only the option that says the saved answer (unchanged rules) |
| SSN, passport, password, credit card | Never |

When the AI stops or runs out of rounds and the policy names one option (a decline, the race fallback, or the known
answer whose click failed), the filler picks it itself: mouse click, then a forced click scrolled into view, then focus
and Enter, checking the field after each.

## Other fixes

- Plain listbox fill: if the field doesn't show the clicked option, the same option is retried (scrolled, forced,
  keyboard) before it counts as not kept.
- After a browser error the page is read again; if it says the posting is gone the run is `closed`.
- Gateway: `/ai/field-step` (the non-Workday field agent, missing until now) and `/ai/workday-step` are allowed
  through `/ext/`.

## Nov 18 fixes (3.5.1)

- **Pennant, How did you hear**: the AI opened "Job Boards" and took Craigslist with Indeed on screen. "How did you hear"
  now has its own mode: the filler itself walks your order (saved answer, then Indeed, LinkedIn, Job Board, ...),
  opening a category on the way, before the AI is asked; the AI is told the same order if that fails. Workday's real
  categories carry no `promptParentNode`, so the walk goes by what the list does after a click, not by a marker.
- **Ambient**: the field already showed "Indeed" (kept from before), yet the filler clicked the "Job Sites" category and
  flagged it. A job site already shown is kept, and the filler never clicks an option that is already selected (in a
  multiselect a second click removes it).
- **Pennant, I-9**: "I agree to submit the I-9 ... a valid social security number is required" was treated as a private
  ID field. An agreement on a choice field is a consent ("I Acknowledge"); a field that asks for the number stays private.

## Tests

`smart-filler/test/workday-agent.test.js`: policy units, and mock Workday dropdowns that draw late, set the value late,
ignore clicks and nest: Duck Creek (equal decline through an ignored click; filler fallback by keyboard), race with no
decline (first option), SHI (category, sub-list, child verified), refused option and stale ref, M&T (closed after an
error). `server/test_server.py`: `check_workday_steps`.

## Going live

Merge into `dev` in the live folder, `node filler/workday/sync-engine.mjs` (already done on the branch), bump Smart
Filler's version, restart the app (after the running-work check) and `Restart-WebAppPool JobApply` for the gateway
allowlist, then reload Smart Filler in Chrome. Watch the first real Workday run.
