---
id: 20261127-workday-click-submit-applied
title: On Workday, clicking Submit marks the job Applied
type: bugfix
status: ready        # draft → ready (the spec PR sets this) → done (the build PR sets this) | parked
originator: owner
created: 2026-11-27
---

# Intent: On Workday, clicking Submit marks the job Applied

## Problem
On 2026-11-27 the owner ran `npm run test:workday-live -- --submit` and typed `submit` for Alkami Technology
(Sr Staff Software Engineer). The filler clicked Submit and Workday showed its confirmation, which the owner saw on
screen. The filler still reported:

> needs_human: Clicked Submit, but no confirmation showed.

The owner's words: "i saw the confirmation actually, if code can click submit on workday applications it should mark
the job as applied it shouldnt wait for the confirmation".

What happens: the job ends as needs-you, although it was sent.
What should happen: the job is marked Applied.

## Proposed outcome
On a Workday posting, once the filler clicks Submit and Workday shows no error, the job is **Applied**. The filler
doesn't wait for, or look for, a confirmation message. This holds in a batch (Auto), in a Manual batch the filler
submits, and in the live test with `--submit`.

## Affected users and systems
The owner's Workday applications. Smart Filler's Workday engine (`smart-filler/src/engine.js`) and its copy in the
extension (`filler/workday/engine/engine.js`). README's status table and Auto Submit rules.

## Constraints
- This changes the Auto Submit rule "`Applied` means a confirmation was seen" (README) for Workday only. The owner
  decided it in chat on 2026-11-27, choosing "Click = Applied (Workday)" over "Fix detection only" and "Both".
- Every check *before* the click stays as it is: nothing new is sent, and nothing is sent that wasn't sent before.
- Never submit while testing (CLAUDE.md). Only the owner's own `--submit` run can prove the live part.
- No mock or fake Workday tests (CLAUDE.md, owner, 2026-11-24).

## Out of scope
- Other sites (Greenhouse, Lever, Ashby, the extension's generic filler). They keep "Applied means a confirmation was seen".
- Teaching the filler to recognise Workday's confirmation text.
- The Highmark sign-in and school bug (`docs/20261127-workday-highmark-signin-school`, on hold).

## Open questions
- If Workday shows an error after the click (the page's own error text), is it still Applied? The spec keeps it as
  needs-you and flags it.
