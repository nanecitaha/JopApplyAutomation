# Sign-in gateway

The front door for everyone who uses this Job Apply (docs/multi-user.md). People ask for access, the admin approves
them, and then each one signs in with their email and password, and reaches their
own dashboard. Nobody but the admin signs in to the machine itself.

```
browser ──HTTPS──> Caddy :443 ──> gateway 127.0.0.1:8470 ──> the dashboard 127.0.0.1:4173 (as that person)
```

- Ports 5070, 4173 and 8470 never open to the internet. Only Caddy's 443 does, plus 80, which only redirects to it and
  renews the certificate.
- Standard library only. Runs with any Python 3.10 or newer, on Windows and macOS.

## Pages

- **Request access** (`/gateway/request`): name, email and a password. The request waits; nothing opens until it is approved.
  It says what is recorded about each person.
- **Sign in** (`/gateway/login`): email and password.
- **Account** (`/gateway/account`): whether you are approved; the Chromes your Smart Filler signed in on, each with
  Remove; uploads (resume template, backup resume, experience.json, answer style, an answer bank export); this month's
  AI use and your limit. Nobody sees their own key (docs/phase-2-extension.md).
- **Smart Filler** (`/gateway/extension`): **Download Smart Filler** (a zip made for you, with your key inside), the steps
  with pictures (`gateway/static/extension/`, made by `node filler/test-harness/screenshots.mjs`), and common questions.
- **`/ext/...`**: Smart Filler's own calls, with its key: `/ext/sign-in` (once per Chrome), the app's server paths
  (`/ext/tailor` is the server's `/tailor`) and the dashboard's searches (`/ext/crawl/...`).
- **Getting started** (`/gateway/start`): before an approved person (not the admin) reaches the dashboard or makes a key:
  the published questions one at a time, then their resume (.docx), and a cover letter they upload or have written from
  their resume (AI, charged to their wallet). See docs/onboarding-and-messages.md.
- **Messages** (`/gateway/messages`): each person's conversation with the admin, with a type (question, issue, billing,
  feature request, other).
- **Admin** (`/gateway/admin`, admin only): approve or reject requests; each person's last sign-in, all-time AI use (tokens and dollars),
  their wallet (prepaid AI credit: add or remove dollars; their AI stops at $0) and price; **Questions**
  (`/gateway/admin/questions`: build the Getting started list from the admin's answer bank with the AI, edit, order,
  publish); **Messages** (`/gateway/admin/messages`: everyone's conversations, unread marked, reply, mark done); rename (the name is locked for everyone else) or remove someone; monthly billing with a Paid switch;
  each person's Smart Filler key (**Show key**, **New key**; an admin's is for their own Chrome, the server keeps its own
  key); the latest sign-ins.

## How it keeps people apart

- **Everyone is in the users table** of the app's one database. Passwords are scrypt hashes and need 12 characters with
  upper and lower case, a number and a special character; a key is kept only as its SHA-256.
- **The dashboard trusts only the gateway's secret** (`private/gateway-secret`, made on first start) to say who a request
  is for, never a cookie or anything the browser sent.
- **Wrong tries:** 5 in a row lock the account for 15 minutes. 20 from one address in 15 minutes block that address (access
  requests count too).
- **Sessions** end after 8 hours without use, after 7 days in any case, and at once when the password or status
  changes (approved, removed). Every sign-in attempt and how each session ended is in `user_sign_ins`.
- **Changes** (anything but viewing) must come from the gateway's own page (Origin check) and carry the page's own form
  value, so another site can't press buttons for you.
- The log has one line per request: time, address, email, method, path and status. It never has passwords, keys or
  query strings.

## On the owner's Mac
Job Apply's launcher runs the gateway itself at `http://localhost:8470` (`--public-origin http://localhost:8470 --redirect-host 127.0.0.1`), listening on this machine only. `http://` is allowed for the exact name `localhost` and nothing else, and then only requests for `localhost:<port>` are answered (others get 421). Use Chrome: it keeps the `Secure` sign-in cookies on `localhost`. Steps: start Job Apply, set the gateway password when asked (or `python gateway/gateway.py set-password <email>`), open `http://localhost:8470/gateway/extension`, sign in, download, load it in Chrome, and remove the old unlinked copy. `--no-gateway` turns it off, for a machine where IIS runs the gateway.

## Setting it up

1. **The database:** move it to the several-people shape once (README, "Moving an existing database").
2. **Your password:** `python gateway/gateway.py set-password you@example.com`.
3. **A name for the machine:** a DNS name, like `jobs.example.com`, pointing at this machine's address.
4. **The gateway:** `python gateway/gateway.py serve --public-origin https://jobs.example.com`. Add
   `--redirect-host OLD` (more than once if needed, e.g. the server's IP and `www.jobs.example.com`) to send requests for
   an old address to the public origin with a 301, same path and query. The new address always comes from
   `--public-origin`, never from the request. Sign-in cookies belong to one host, so people sign in again after a move.
5. **HTTPS:** install Caddy, copy `Caddyfile.example` to `Caddyfile` with your name in it, and run `caddy run --config Caddyfile`.
6. **Firewall:** allow inbound 443 and 80 only. Leave 5070, 4173 and 8470 closed.

### On Windows with IIS instead of Caddy (how the VPS runs it)

IIS runs the gateway itself through the ASP.NET Core Module (out of process): it starts `gateway.py`, gives it a port in
`ASPNETCORE_PORT`, restarts it if it stops, and needs no URL Rewrite or ARR.

1. **Site:** a folder like `C:\inetpub\jobapply` holding `iis/web.config.example` as `web.config`, with the paths and the
   address filled in. An app pool `JobApply` (No Managed Code, ApplicationPoolIdentity, AlwaysRunning, no idle timeout),
   and a site `JobApply` on https port 443: one SNI binding (host name, "Require SNI") per DNS name with the domain
   certificate. While an old IP address must still answer during a move, add a binding with no host name and an IP
   certificate; the gateway redirects it to the domain (`--redirect-host`). The VPS has dropped its IP binding.
2. **What the app pool may touch:** read Python's folder, the repo folder itself, `gateway`, `server` and `db`; read
   `private\config.json` and `private\gateway-secret` only (make the secret first by running the gateway once as
   yourself); change `data`; change the site's `logs` folder.
3. **Certificate:** Let's Encrypt with Posh-ACME (`Install-Module Posh-ACME -Scope AllUsers`), using the `WebRoot`
   plugin on the Default Web Site (port 80, with a `web.config` serving extensionless files in
   `.well-known\acme-challenge`): `New-PACertificate 'jobs.example.com','www.jobs.example.com' -Plugin WebRoot
   -PluginArgs @{ WRPath = 'C:\inetpub\wwwroot' } -Install` (90 days). An IP address only gets the `shortlived`
   profile: 6 days. `iis/renew.ps1` renews each certificate in its list when due and moves the bindings named for it;
   a scheduled task runs it as SYSTEM twice a day and at startup, writing `renew.log` next to the Posh-ACME data.
   Once nobody uses the IP any more, drop its line from the list (and its binding).
4. **Firewall:** 443 and 80 only, as above.

**Managing people from the command line:** `list`, `set-password EMAIL`, `unlock EMAIL`.

**Tests:** `python -m unittest gateway.test_gateway` uses a test database, test people and a stand-in dashboard only.
