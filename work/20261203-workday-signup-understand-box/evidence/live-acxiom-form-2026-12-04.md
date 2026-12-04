# Live Acxiom sign-up form, checked 2026-12-04 (read-only, nothing typed or sent)

Page: Acxiom's Workday "Apply Manually" → Create Account form for JR014681, opened in the Claude browser pane.

## Where the notice sits (ancestors of the "I understand" checkbox)
```
id=input-9 label=I understand closestLabel=false
0 <div > len=0
1 <div > len=12 :: I understand
2 <div > len=12 :: I understand
3 <div > len=12 :: I understand
4 <div formField-> len=12 :: I understand
5 <div > len=12 :: I understand
6 <form signInFormo> len=471 :: Email Address* Password* Verify New Password* By creating an account I understan…
7 <div > len=700 :: Create Account Password Requirements: …
```
The notice is in the form element, 7 levels above the box. The first build climbed at most 6 levels, which is why the
first live run (2026-12-04T01-18-34-042Z) logged `Left the box "I understand" unticked.` and only the retry ticked it.
The limit is now 8 levels (never into a block over 1,500 characters).

## The fixed reader (nearBox from accounts/src/signup.js) run on the live page
```
{ "label": "I understand", "shortUnderstand": true, "consent": true, "notTerms": false, "invalid": false, "error": false,
  "context": "Email Address*\nPassword*\nVerify New Password*\n\nBy creating an account I understand that Acxiom will use my data for the purposes of application for employment.\n\nWe will use the personal information we…" }
```
So with accepting terms on, the box is ticked on the first pass, without the AI.

## First live run (2026-12-04T01-18-34-042Z), before this fix to the reader
Log lines for Acxiom:
```
No account on acxiomllc.wd5.myworkdayjobs.com yet: creating one.
Left the box "I understand" unticked.
Clicked "Create Account": the page changed
The site asked for the box "I understand" to be ticked. Ticked it and trying once more.
Clicked "Create Account": the page changed
Account: needs_human. Signup did not show a success result; account creation is unconfirmed.
```
The sign-up record shows the site accepted the second click (`POST …/register` 303, then `…/jobapplications` 200), so the
account was made. The creator read the page before Workday moved on: the old error disappearing counted as "the page
changed". It now waits for what the click itself does when only the old error went away.

## After the review fixes (PR #57 review, round 1), checked 2026-12-04 (read-only, nothing typed or sent)
The reader now takes only the text closest to the box (the first wrapper with more than 25 characters besides the
label and the site's error), and a personal statement in it blocks the tick. Run on the same live form:
```
{ "label": "I understand", "shortUnderstand": true, "consent": true, "notTerms": false, "personal": false,
  "contextStart": "Email Address*\nPassword*\nVerify New Password*\n\nBy creating an account I understand that Acxiom will use my data for the purposes of application for employment.\n" }
```
So the real Acxiom box is still ticked on the first pass. Personal boxes and an "I understand" under a work-authorization
certification on the same layout are covered by accounts/test/signup-notice-in-form.test.js.
