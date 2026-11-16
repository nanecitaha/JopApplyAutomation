# Job-site accounts in Smart Filler

Status: built on branch `feature/site-accounts` (off local `dev`), nothing pushed. The owner said "go" on 2026-11-16
to the design below. Follows [phase-3-workday.md](phase-3-workday.md), where Smart Filler filled Workday but left
sign-in and account creation to the person.

## What it does

When a Workday application in Smart Filler reaches a Sign In or Create Account page, and the person has turned this on:

1. **No account yet**: Smart Filler runs the admin's account creator (`accounts/src/signup.js`, the same code, copied
   into `filler/workday/accounts/`) in the person's own tab: it fills the sign-up form with their email, a new random
   password that fits the site's rules, and their name and phone from the answer bank, ticks only real terms and privacy
   boxes (never marketing), and sends the form. The password is saved on the server at once, encrypted.
2. **The site emails a code**: the panel asks for it ("Type the code Cotality emailed to you@…") and Smart Filler puts
   it in.
3. **The site emails a link**: the panel says to open the link in that email, then press **Done**. Smart Filler then
   signs in with the saved password. (The admin's Gmail reader stays for the admin's runs on the server: reading other
   people's mail would need Google's approval of the app.)
4. **An account it made before**: it signs in with the saved password by itself.
5. **An account the person made by hand**, or a saved password that's refused: the person signs in in the tab, as in
   phase 3, and the panel offers a box to save that site's password for next time (optional).

Off (the default), Smart Filler works as in phase 3: the person signs in or creates the account themselves.

## Where things are kept

- **The switch and the email**: on the dashboard, in the Smart Filler section: "Let Smart Filler create and sign in to
  job-site accounts for me" (off by default) and "Email for job-site accounts" (empty: the email they sign in to the
  website with). Turning it on also lets the account creator accept a site's terms and privacy notice for them; the
  text says so.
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
