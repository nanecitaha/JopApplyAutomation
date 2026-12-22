# Job-site accounts in Smart Filler

Status: built on branch `feature/site-accounts` (off local `dev`), nothing pushed. The owner said "go" on 2026-11-16
to the design below. Follows [phase-3-workday.md](phase-3-workday.md), where Smart Filler filled Workday but left
sign-in and account creation to the person. On by default for everyone, in Smart Filler and in batch runs in their own
window, since 2026-11-23 (`work/20261123-workday-account-creator`).

## What it does

When a Workday application in Smart Filler reaches a Sign In or Create Account page, and job-site accounts are on (the
default):

1. **No account yet**: Smart Filler runs the admin's account creator (`accounts/src/signup.js`, the same code, copied
   into `filler/workday/accounts/`) in the person's own tab: it fills the sign-up form with their email, a new random
   password that fits the site's rules, and their name and phone from the answer bank, ticks only real terms and privacy
   boxes (never marketing, job alerts or text messages), and sends the form. A box labeled only "I understand" (or
   "I have read", "Understood") right under the site's terms, privacy or data-use notice counts as a privacy box; a
   personal statement (age, a licence, work authorization) never does. A box
   labeled only "I agree" or "I accept" is judged by the text it belongs to: when that asks to receive information,
   surveys, news, offers or job opportunities, it stays unticked. One exception: when a single sentence is both a
   privacy, terms or data-use notice and about contact for future jobs, and nothing in the text asks for anything else,
   the box is ticked. If the site
   still answers "Please check the box to continue", it ticks that box and sends the form once more, but only if the
   box is a terms, privacy or data-use box and accepting terms is on; otherwise the job stops as Needs you, naming the
   box. The password is saved on the server at once, encrypted.
2. **The site emails a code**: the panel asks for it ("Type the code Cotality emailed to you@…") and Smart Filler puts
   it in.
3. **The site emails a link**: the panel says to open the verification link in that email. Smart Filler tries to sign in
   with the saved password every 20 seconds, for up to 10 minutes, and goes on once it works (**Retry now** tries at
   once). Nobody verifies in time: the job stops as Needs you, and the account and its password stay saved, so a later
   run signs in once it's verified. (The admin's Gmail reader stays for the admin's runs on the server: reading other
   people's mail would need Google's approval of the app.)
4. **An account it made before**: it signs in with the saved password by itself.
5. **An account the person made by hand**, or a saved password that's refused: the person signs in in the tab, as in
   phase 3, and the panel offers a box to save that site's password for next time (optional).

To turn it off, untick the box on the dashboard and press Save. Off, Smart Filler works as in phase 3: the person signs
in or creates the account themselves.

## Batch runs in their own window

`smart-filler/src/cli.js` obeys the same switch. On, it makes and signs in to accounts the same way, and waits the same
way while the person verifies: it says to open the verification link the site emailed, or to type the code into the
Workday page in the Job Apply Chrome window and press its button (`--sign-in-wait-ms`, 10 minutes). The admin's Gmail,
when connected, is looked in first. Terms and privacy boxes are ticked unless `private/config.json` says
`"accept_terms": false`. An account a run made or signed in to is never put on hold by that run. Off, the run makes and
uses no account: the person signs in in the window. The admin's runs keep `private/config.json`'s email and the plain
`accounts.password`; anyone else's use their own job-site email, with the password sealed as below.

## Where things are kept

- **The switch and the email**: on the dashboard, in the Smart Filler section: "Let Smart Filler create and sign in to
  job-site accounts for me" (on by default; settings saved before 2026-11-23 were switched on once, and an off saved
  since then sticks) and "Email for job-site accounts" (empty: the email they sign in to the website with). On, the
  account creator also accepts a site's terms and privacy notice for them, never marketing or text messages; the text
  says so.
- **The passwords**: `accounts.secret`, one row per person, site and email (the existing `accounts` table, a new
  column). AES-256-GCM with a key in `private/site-accounts.key` (made on first use; 32 random bytes), which only the
  app reads: a copy of the database alone gives no passwords. Passwords never appear on a page, in a log, in the filler
  record or in an error.
- **Who gets one**: `GET /ext/accounts/site?site=<host>` answers that person's Smart Filler only (their key, their
  signed-in Chrome), for that one site. `POST /ext/accounts/save` stores what happened (status, reason, a new password).
- **Admins**: their server runs keep the plain `accounts.password` and Gmail as before; their own Smart Filler also
  finds those.

## Tests (test data, mock Workday only)

1. Encryption: what's stored isn't the password; the right key reads it; another key or a changed byte doesn't.
2. Each person gets only their own site account; off means no password is handed out; the email defaults to theirs.
3. Smart Filler on the mock Workday: Create Account in the step bar is filled and sent with the email from the server,
   the password is saved encrypted, and the application goes on to Review; on a sign-in page it signs in with the saved
   password; with the switch off it waits for the person, as before.
4. The existing account-creator and filler tests still pass.

## Going live (with the owner's go)

Back up `data\jobs.db`; merge; restart the app and the gateway (the `/ext/accounts/` paths). On start the `accounts`
table gets the `secret` column. Smart Filler 3.3.0: people update it as usual.
