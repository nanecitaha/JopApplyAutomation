# Sign-in gateway

Reach your dashboard from a phone or another computer. Each person keeps their own copy of Job Apply under their own account on this machine. The gateway is the one front door: it asks for a name, password and a code from an authenticator app, then shows that person their own dashboard and nobody else's.

```
browser ──HTTPS──> Caddy :443 ──> gateway 127.0.0.1:8470 ──> your dashboard 127.0.0.1:4173 (with your access key)
                                                        └──> Ibrahim's dashboard 127.0.0.1:4174 (with his)
```

- Only the dashboard can be reached this way. The server (5070) stays on the machine for the extension and the Workday filler, so applying still happens in Chrome on this machine, through Remote Desktop.
- Ports 5070, 4173 and 8470 never open to the internet. Only Caddy's 443 does, plus 80, which only redirects to it and renews the certificate.
- Standard library only. Runs with any Python 3.10 or newer, on Windows and macOS.

## How it keeps people apart

- **Each copy has an access key** (`private/access-key`, made on first start). The server and dashboard refuse every request without it, so another account on the same machine can't use your ports. The gateway adds the key for the person who signed in.
- **Passwords** are stored as scrypt hashes. **Codes** are standard 6-digit authenticator codes (TOTP), each usable once.
- **Wrong tries:** 5 in a row lock that name for 15 minutes. 20 from one address in 15 minutes block that address.
- **Sessions** end after 8 hours without use, after 7 days in any case, and when the password or code is reset or the person is removed. Cookies are `Secure`, `HttpOnly` and `SameSite`.
- **Changes** (anything but viewing) must come from the gateway's own page (Origin check), so another site can't press buttons for you.
- **The user list** is in `C:\ProgramData\JobApplyGateway\users.json` (macOS: `/Library/Application Support/JobApplyGateway`), readable by administrators only. It holds each copy's dashboard port and access key, and each person's code secret.
- The log has one line per request: time, address, name, method, path and status. It never has passwords, codes, keys or query strings.

## Setting it up

1. **A name for the machine:** a DNS name, like `jobs.example.com`, pointing at this machine's address.
2. **People:** for each copy, once its Job Apply has started once (so it has an access key):
   ```
   python gateway\gateway.py add-user alex --dashboard-port 4173 --key-file C:\Users\Administrator\Desktop\JopApplyAutomation\private\access-key
   ```
   It asks for a password (12 characters or more), shows a code secret to add to an authenticator app, and checks one code. `windows\new-user.ps1` does this for a new person.
3. **The gateway:** `python gateway\gateway.py serve --public-origin https://jobs.example.com`. Run it as an administrator, since only administrators can read the user list.
4. **HTTPS:** install Caddy, copy `Caddyfile.example` to `Caddyfile` with your name in it, and run `caddy run --config Caddyfile`.
5. **Firewall:** allow inbound 443 and 80 only. Leave 5070, 4173 and 8470 closed.

**Managing people:** `list`, `set-password NAME`, `reset-2fa NAME` (lost phone), `unlock NAME`, `remove-user NAME`.

**Tests:** `python -m unittest gateway.test_gateway` uses test users, temp files and stand-in dashboards only.
