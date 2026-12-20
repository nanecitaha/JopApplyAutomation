---
id: 20261220-wait-signin-chooser
title: "Waiting for you to sign in" ends on Workday's sign-in chooser, so the run loops at sign-in
type: bugfix
status: ready
originator: bug-hunt
created: 2026-12-20
---

# Intent: "Waiting for you to sign in" ends on Workday's sign-in chooser, so the run loops at sign-in

## Problem
When Smart Filler can't sign in by itself, it asks the person to sign in in the tab and waits up to 10 minutes
(`waitForPerson` in `filler/workday/run.js`, and the same check in `smart-filler/src/cli.js`). It decides the person
is in when **no password box is visible**.

Some Workday sites (Accenture) open with a sign-in chooser: "Sign in with Google" / "Sign in with email". That page
has no password box, but nobody is signed in. The wait ends at once, the panel says "Signed in: filling…", the
filler finds the sign-in page again, tries the saved password again, fails, and asks again. The run goes round
this loop and never fills the application, until the person stops it.

This fits today's Accenture runs (database, 2026-12-20, times UTC):
- 15:59:02 the account was made. Accenture's form says an email link must be opened first.
- 16:00:08, 16:01:17 and 16:01:50: three more sign-in rounds with the saved password, about a minute apart. Each
  ended with the account marked "Still on the sign-in form after signing in". Between rounds, the AI was asked to
  get past the "Sign in with email" chooser (ai_calls 568 and 569).
- 16:02:23 the run was stopped by hand. A second run (16:05–16:08) did the same and was set aside.

**Steps to reproduce** (run by the bug hunt, 2026-12-20, on the live page, signed out, nothing typed):
1. Open `https://accenture.wd103.myworkdayjobs.com/accenturecareers/job/Charlotte-1120-S-Tryon-St-Corp/Full-Stack-Engineer-6362140_14496035/apply/applyManually`.
2. Run the exact check `waitForPerson` uses in the page:

```js
const left = [...document.querySelectorAll('input[type="password"]')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(e).visibility !== 'hidden'; }).length;
({ visiblePasswordBoxes: left, waitForPersonSays: left ? 'still waiting' : 'Signed in: filling…',
   headerHasSignIn: [...document.querySelectorAll('button')].some(b => /^sign in$/i.test(b.innerText.trim())),
   chooserButtons: [...document.querySelectorAll('button')].map(b => b.innerText.trim()).filter(t => /sign in with/i.test(t)) });
```

Output:
```
{ "visiblePasswordBoxes": 0, "waitForPersonSays": "Signed in: filling…", "headerHasSignIn": true,
  "chooserButtons": ["Sign in with Google", "Sign in with email"] }
```

**What happens:** a signed-out chooser page counts as "signed in".
**What should happen:** the wait goes on while the page still offers sign-in choices ("Sign in with …", the
header's "Sign In"), and ends only when the page has really moved past sign-in.

## Proposed outcome
"Waiting for you to sign in" ends only when the person is really signed in: no password box **and** no sign-in
chooser. While the chooser is shown, the wait goes on, up to its 10 minutes. The run no longer loops between the
chooser and a failed sign-in.

## Affected users and systems
Everyone on Workday sites with a sign-in chooser, in the extension and in batch runs. Code:
`filler/workday/run.js` (`waitForPerson`) and `smart-filler/src/cli.js` (`waitForPerson`).

## Constraints
- Sites without a chooser behave as today.
- The 10-minute limit stays.

## Out of scope
Why the saved password was refused in the first place (see the bug-hunt report's suspicions).

## Open questions
- None.
