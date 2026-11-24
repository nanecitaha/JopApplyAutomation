---
id: 20261123-local-gateway
title: Job Apply on the Mac also starts the sign-in gateway, so Smart Filler in a tab reaches job-site accounts
type: feature
status: draft
originator: owner
created: 2026-11-23
---

# Intent: Job Apply on the Mac also starts the sign-in gateway, so Smart Filler in a tab reaches job-site accounts

> **Owner review required.** This touches sign-in: `gateway/` (who may reach the dashboard, cookies, the address
> check) and `launcher.py` (what starts on the Mac). The spec must flag every change to how the gateway checks people
> or addresses as a concern for the owner, and the owner reviews it before it is built.

## Problem
Work item 20261123-workday-account-creator turns job-site accounts (the logins Smart Filler makes and reuses on Workday
and similar sites) on by default. A batch run on the owner's Mac already reaches them. Smart Filler running in a
Chrome tab on the Mac does not.

What was found on 2026-11-23:
- `Job Apply.command` runs `launcher.py`, which starts two things only: the Python server (port 5070) and the
  dashboard (port 4173). It has no way to start the sign-in gateway (`gateway/gateway.py`), and nothing listens on
  port 8470 on the Mac.
- Smart Filler asks for a site's account with `GET /accounts/site` and saves one with `POST /accounts/save`
  (`filler/workday/run.js`). Only the dashboard answers these (`/ext/accounts/*`, `finder/src/extCrawl.js:270`), and
  only the gateway passes them on to it (`gateway/gateway.py`, `EXT_DASHBOARD_PATTERN`). The Python server has no such
  path.
- The Smart Filler copy on the Mac is not linked to any gateway, so it talks to `http://localhost:5070`
  (`filler/panel/panel.js`, `DEFAULTS`). The account lookup gets "404 not found", and Smart Filler always says
  "Sign in or create your account on this site in this tab". It never fills in a saved account or saves a new one.
  This is reproduced by `work/20261123-workday-account-creator/evidence/repro-extension-account-lookup.mjs` on branch
  `work/20261123-workday-account-creator`.
- weapplywise.com (69.169.105.9) is a separate Windows VPS. IIS runs the gateway there (`gateway/README.md`, "On
  Windows with IIS"), against the VPS's own dashboard, server and database. It can't help the Mac: a copy linked to it
  reads the VPS's accounts, not the Mac's.

The owner's decision, in their words: "Why don't we run it? Jobapply.command can run it", then "yes" to doing it as a
separate work item.

## Proposed outcome
1. **The gateway starts with Job Apply.** Double-clicking **Job Apply** on the Mac starts the gateway next to the
   server and the dashboard. The launcher watches it like the other two (restarts it if it stops, shows it in the
   status, logs it to its own file) and closes it with them, including through `--stop` and the leftover clean-up.
2. **It is reachable only from the Mac,** at a local address such as `http://localhost:8470`. It listens on this
   machine only, as it does today. Nothing new is opened to the network or the internet.
3. **The secret is made once, by the app.** The gateway's secret (`private/gateway-secret`) is made on the first start
   if it isn't there, kept for later starts, and never shown. The dashboard already reads it, so it accepts the local
   gateway's requests without a restart.
4. **The owner can link a Smart Filler copy to the local gateway.** The owner opens the local gateway's Smart Filler
   page (`/gateway/extension`), signs in, and downloads their own copy. That download carries `connection.json` with
   the local address and the owner's key, as it does on the VPS. After loading it in Chrome and signing in once,
   Smart Filler in a tab finds a saved job-site account, fills it in, and saves a new one, all on the Mac.
5. **The owner knows what to do with the old copy.** The unlinked copy already in Chrome keeps working as it does today
   for everything except job-site accounts. Where it can't reach accounts, its message says how to get the linked copy
   instead of only "Sign in or create your account on this site in this tab". (The exact wording, and whether the old
   copy should be removed, is settled in the spec; see Open questions.)

How the owner would check it: start Job Apply, open `http://localhost:8470/gateway/extension`, download and load the
copy, then on a saved Workday page (or the localhost mock) see Smart Filler use the saved account instead of asking.

## Affected users and systems
- The owner, on their Mac. Nobody else uses the Mac's copy.
- `launcher.py` and `Job Apply.command` (what starts, is watched and is closed).
- `gateway/gateway.py`: today it refuses any address that isn't `https://` (`--public-origin must be an https://
  address`), and its sign-in cookies are marked `Secure`. A local `http://localhost` address needs a decision here.
- The dashboard (`finder/src/ui.js`): it already trusts the gateway's secret; no change is expected.
- Smart Filler (`filler/panel/panel.js`, `filler/workday/run.js`): the linked copy, and the message the unlinked copy
  shows.
- `gateway/README.md` and the main `README.md`: how the local gateway works.

## Constraints
- **Sign-in stays as strict as it is.** Password rules, lock-outs, sessions, the address (Origin) check, keys kept only
  as fingerprints: none of these get weaker. Any loosening for `localhost` must apply to `localhost` only, must be
  something the owner agreed to, and must be flagged in the spec.
- The gateway only ever listens on this machine (127.0.0.1 / localhost). Ports 5070, 4173 and 8470 stay closed to the
  network.
- **The VPS must keep working unchanged.** IIS starts its own gateway there. Running the launcher on a machine whose
  gateway is already running (IIS, or a second launcher) must not start a second one or break the first.
- The secret file stays readable by the owner's account only (mode 600), and two starts at once still end up with the
  same secret (work item 20261122-gateway-empty-secret).
- A machine with its own `"ports"` in the config (several copies on one machine) gets its own gateway port too.
- No new libraries. The gateway stays standard-library Python.
- The AI safety checks and the Auto Submit rules don't change. Nothing in this item submits anything.
- Tests use temp folders, test databases and test people only: never `private/` or `data/`, never a real site.
- Don't touch branch `work/20261123-workday-account-creator`.

## Out of scope
- HTTPS on the Mac (Caddy, certificates) or reaching the Mac's gateway from a phone or another computer.
- Changing how weapplywise.com (the VPS) is set up.
- Job-site accounts themselves (making them, saving them, turning them on by default): that is
  20261123-workday-account-creator.
- Making the Python server answer `/accounts/*` directly, so that an unlinked copy could reach accounts without the
  gateway. (A possible alternative; the owner chose the gateway.)
- Changing the gateway's pages, Getting started, billing or messages.

## Open questions
Each has a suggested answer the owner can simply confirm.

1. **The owner's gateway password.** The launcher made the Mac's admin with a name and email but no password, and both
   the gateway's sign-in page and Smart Filler's one-time sign-in ask for one. How does the owner set it?
   *Suggested:* the first time Job Apply starts the gateway and the admin has no password, its window asks for one
   (same rules as `python gateway/gateway.py set-password`) and says it is for the Smart Filler download page.
2. **`http://` on localhost.** The gateway refuses addresses that aren't `https://` and marks its cookies `Secure`.
   Chrome treats `http://localhost` as safe and keeps `Secure` cookies there; other browsers may not.
   *Suggested:* allow `http://localhost:<port>` (and only that, not `127.0.0.1` or any other host) as the gateway's
   address, keep the cookies `Secure`, and say in the README that the local pages are meant for Chrome.
3. **Two copies in one Chrome.** If the old unlinked copy and the new linked copy are both loaded, both may try to fill
   the same page. *Suggested:* the linked copy is the one to keep; the old copy's account message and the download page
   both say to remove the old copy from `chrome://extensions` after loading the new one. Nothing removes it
   automatically.
4. **Opening the dashboard.** Today Job Apply opens the dashboard at `http://127.0.0.1:4173` with a one-time link.
   *Suggested:* that stays as it is; the gateway is only for Smart Filler's download page and its calls. The
   dashboard's Smart Filler help (`show_extension_help`) gets a link to the local download page.
5. **Turning it off.** *Suggested:* on by default; a `--no-gateway` option (and a config setting) skips it, for a
   machine where IIS or another program already runs the gateway. If port 8470 is taken by something that isn't a
   Job Apply gateway, the launcher says so and starts the rest without it.
