---
id: 20261122-gateway-empty-secret
risk: low
areas:
  - gateway/gateway.py
  - gateway/test_gateway.py
---

# Spec: An empty gateway-secret file stops the gateway from starting

## Summary
If the gateway's secret file is empty, the gateway loops until Python stops it. It will write a new secret into the
empty file and start.

## Requirements
1. An empty or blank secret file gets a new secret, and that secret is returned.
2. A file that already holds a secret is read, never changed.

## Design
In `load_gateway_secret`, when the file exists but is blank, write the new secret into it (mode 600) instead of
calling itself again. Keep the exclusive create for the case where there is no file.

## Acceptance criteria
- AC-1: The reproduction in `intent.md` prints `secret: True`, and the file then holds that secret.
- AC-2: With a file that already holds a secret, `load_gateway_secret` returns that secret and the file is unchanged.
- AC-3: After AC-1 the file's mode is 600.
- AC-4: `python3 -m unittest gateway.test_gateway` passes.

## Real-world check
- Real input to test with: an empty `gateway-secret` in a temp config folder.
- End-to-end check: start the gateway with an empty secret file in a temp folder. It starts and the dashboard accepts it.

## Policies applied
None.

## Flagged concerns
None.

## Risk
Low: one function, only on the empty-file path.

## Out of scope
- Rotating or changing an existing secret.
