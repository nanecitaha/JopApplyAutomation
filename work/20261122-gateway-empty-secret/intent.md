---
id: 20261122-gateway-empty-secret
title: An empty gateway-secret file stops the gateway from starting
type: bugfix
status: ready
originator: bug-hunt
created: 2026-11-22
---

# Intent: An empty gateway-secret file stops the gateway from starting

## Problem
The sign-in gateway keeps a secret in `private/gateway-secret`. On its first start it creates that file, then writes
the secret into it. If the file exists but is empty, the gateway can't start. This happens if it stopped between
those two steps (a crash, a power cut, a full disk), or if the file was emptied. `load_gateway_secret`
(`gateway/gateway.py:1628-1646`) reads the empty file and makes a new secret. It can't create the file because it
already exists, so it starts over, again and again, until Python stops it with a RecursionError. The dashboard side
(`finder/src/shared/accessKey.js:51`) treats an empty file as "no gateway". Nothing tells the owner what's wrong or how
to fix it.

**Steps to reproduce**
1. Leave an empty `gateway-secret` file next to the config.
2. Start the gateway (or call `load_gateway_secret` on that path).

**What happens:** `RecursionError: maximum recursion depth exceeded`. The gateway doesn't start.
**What should happen:** it writes a new secret into the empty file and starts.

**Reproduction** (run from the repo root; it uses a temp folder only):

```bash
T=$(mktemp -d); : > "$T/gateway-secret"
python3 -c "
import sys; sys.path.insert(0, 'gateway')
import gateway
try:
    print('secret:', bool(gateway.load_gateway_secret(sys.argv[1])))
except RecursionError as e:
    print('RecursionError:', e)
" "$T/gateway-secret"
rm -rf "$T"
```

Output on `main` (5d38830):

```
RecursionError: maximum recursion depth exceeded
```

## Proposed outcome
An empty (or blank) secret file is filled with a new secret and the gateway starts. A secret that is already there is
never replaced.

## Affected users and systems
Anyone using the gateway (phone or another computer). `gateway/gateway.py`.

## Constraints
- The file stays readable by this account only (mode 600).
- Two gateways starting at once must still end up with the same secret.

## Out of scope
- Other gateway start-up checks.

## Open questions
None.
