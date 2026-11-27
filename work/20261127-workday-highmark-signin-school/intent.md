---
id: 20261127-workday-highmark-signin-school
title: Smart Filler can't sign in to Highmark's Workday or choose a school its list names another way
type: bugfix
status: draft
originator: owner
created: 2026-11-27
---

# Intent: Smart Filler can't sign in to Highmark's Workday or choose a school its list names another way

## Problem
Found by the live Workday tests of `20261123-workday-real-url-tests` (PR #40) on Highmark Health's Senior Software
Engineer posting. The owner accepted it there as a known failure (AC-6 fails for Highmark only) and asked for it to be
tracked here (chat, relayed 2026-11-26: "Accept as known failure").

1. **Sign-in.** Smart Filler types the saved email and password into Highmark's Workday "Sign In" form and clicks
   Sign In, but nothing happens: the run stops with "Still on the sign-in form after signing in." Workday's invisible
   click layer (`click_filter`) takes the click and doesn't pass it on to the button (on Alkami and Green Dot it does).
   A forced click and pressing Enter don't help. Declining the cookie banner and a fresh browser profile don't help
   either. When the owner clicked Sign In by hand in the same window, it worked. Reproduced in 4 live runs on
   2026-11-27 (run records in `data/smart-filler/live/`, audit events `signin.click`).
2. **School.** Once signed in (live run on 2026-11-27, 03:02 UTC), the filler stopped on My Experience at "School or
   University": Workday's search for the saved school showed only "No Items.", so nothing could be chosen, and the
   message said "The control did not retain 'No Items.'". PR #40 adds a search by the answer's distinctive words
   (`searchCore`), but no live run has reached that field since.

What should happen: Smart Filler signs in to Highmark the way a person does, and either chooses the school the list
names another way (by the same Tier 2 rule: only from the saved answer) or stops with a clear reason ("the site's list
has no match for your saved school").

## Proposed outcome
`npm run test:workday-live` reaches Review on Highmark Health, or stops at the school field with a plain reason when
its list truly has no match.

## Affected users and systems
The owner's real Workday applications on sites with this click layer or school list. `smart-filler/src/engine.js`
(sign-in, list search), and the extension's copy.

## Constraints
Tier 2: a school name is only ever chosen from the owner's saved answer, never invented. Workday is tested live only.
Agents never pass `--submit`.

## Out of scope
Other employers' sites, unless the same fix covers them.

## Open questions
- Does a direct click on the button (tried in PR #40's last run) get through Highmark's click layer?
- Does Highmark's school list name the owner's school at all?
