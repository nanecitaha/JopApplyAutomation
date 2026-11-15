# Phase 2: the extension from anywhere, and crawling on each person's computer

Status: design. Concepts agreed in chat on 2026-11-15, owner's answers added the same day. Waits for the owner's OK
before any code. Part of [multi-user.md](multi-user.md). Built on local `dev`, nothing pushed.

## What changes

- **Everything that visits a job site for a person runs on their own computer**, in their Chrome, through the
  extension: LinkedIn, MyGreenhouse, the Greenhouse, Lever and Ashby board lists, and reading each new posting. Their
  own sign-ins and their own internet address. The VPS never visits a job site for them.
- **Admins can do everything both ways**: on the VPS, as today, and in their own Chrome, like everyone else. Each run
  button on an admin's dashboard has a choice: **Run on the server** or **Run in my Chrome** (section 4).
- **The VPS keeps the brain**: sign-in, each person's data, the AI (tailored resumes, answers), the record of
  everything, the wallet.
- **The website is the main screen.** Jobs, saved searches, runs, resumes, answers to review, settings, history.
  What the extension's side panel shows today moves to the website, step by step.
- **The extension is the hands.** It crawls and fills, shows a small panel with what it's doing now, and links to the
  job on the website. Nothing has to be set in it.
- **Applying** stays as it is: the filler fills, the person checks and presses Submit. Workday in the extension is
  phase 3. Until then the VPS's Workday filler runs for admins only.

Why the extension has to stay: a web page can't read or fill another site, and most job sites refuse to be shown
inside another page. Only an extension (or an installed program) can work on LinkedIn and job sites in the person's
browser.

## 1. The access key: made for them, never shown to them

- **When the admin approves someone**, the gateway makes their access key at once. They never see it: there is no
  key box on their Account page any more and nothing to paste.
- **Admins can see it**: the Admin page has **Show key** for each person, and **Make a new key** (the old one stops
  working at once; the person downloads the extension again).
- **How it's kept**: the key isn't stored. It's worked out when needed from the gateway's secret
  (`private/gateway-secret`, which already exists) and a random value per person (`users.key_salt`):
  `key = HMAC-SHA256(gateway secret, "extension-key:" + user id + ":" + key_salt)`. The database keeps only the salt
  and the key's SHA-256 fingerprint (`users.key_hash`, as today), so a copy of the database alone gives no keys.
  Making a new key = a new salt.
- **Admins keep the server's own key** (`private/access-key`, in `key_hash`), which the VPS's own fillers and tools
  already use, so it is never replaced from the Admin page. An admin's Smart Filler key is a second one
  (`ext_key_hash`), made the same way, for their own Chrome.
- **Removing someone** ends their key and every Chrome they signed in on, as today.
- **Built (step 1)**: keys at approval and at gateway start (`ensure_keys`), Show key and New key on the Admin page,
  `POST /ext/sign-in` (the one-time sign-in; JSON `email`, `password`, `device`, `version`, key in
  `X-Job-Apply-Key`), and the Chromes list with Remove on the Account page. `--extension-id` limits `/ext/` to
  Smart Filler's fixed id once it exists.
- Keys made before this change stop working once a person's new key is made; at the switch every approved person gets
  one.

Plainly: the key is inside their downloaded extension's files. "Never see it" means it's never shown on a page or
asked for. Someone who digs through the folder could find it, so the one-time sign-in below is what makes a copied
zip useless to anyone else.

## 2. Getting the extension: "Download Smart Filler"

A page on the website, `/gateway/extension`, for signed-in, approved people, linked from the menu and from Getting
started:

- A **Download Smart Filler** button. The zip is made for that person when they press it: the extension from
  `filler/` (no test harness, no `node_modules`, no private file), with a small `connection.json` holding the
  website's address and their key. Made in memory, never saved on the server, sent with `Cache-Control: no-store`.
  Each download is recorded in `user_activity` (`extension.download`).
- **First run, one-time sign-in**: the extension opens a small sign-in page of its own (email and password, the same
  ones as the website). The gateway checks that the password and the key belong to the same person and marks this
  Chrome as allowed (`user_devices`). No session, no cookie: from then on the key alone is used. Until that sign-in,
  the key gets "Sign in once in Smart Filler". Wrong passwords count toward the usual lock (5 tries, 15 minutes).
- **Steps with screenshots**, one per step:
  1. Unzip into a folder you keep (Chrome loads it from there; deleting the folder removes the extension).
  2. Open `chrome://extensions`.
  3. Turn on **Developer mode** (top right).
  4. **Load unpacked**, pick the folder.
  5. Pin it (puzzle icon) and click it to open the side panel.
  6. Sign in once with your website email and password.
  7. Sign in to LinkedIn in Chrome as usual (only if you want LinkedIn searches).
  8. Run your first search from the website.
- **Questions people will ask**, answered on the page: the "Disable developer mode extensions" bubble Chrome shows
  at start (press the X; keep it on), why it asks for "all sites" (it fills forms on any company's site), what it sends
  to the server and what it never sends (passwords, cookies, other sites' pages), how to update, how to remove it, what
  to do when LinkedIn asks for a check, why it says "Sign in once" again (a new key was made, or a new Chrome).
- **Updates**: every call sends the extension's version. When the website has a newer one, the panel and the
  website show "A new version is ready" with the download button and 3 steps (replace the folder's files, Reload on
  `chrome://extensions`). The new download carries the same key, so no new sign-in on the same Chrome.
- **Screenshots** are taken by Claude in a test Chrome on the VPS with test data only, saved in
  `gateway/static/extension/`, and served by the gateway. No real person's data appears in them.
- **Fixed extension id**: `manifest.json` gets a public `key`, so every unpacked copy has the same id, and the gateway
  accepts extension calls only from `chrome-extension://<that id>`. The matching private key (needed later for the
  Chrome Web Store) is kept outside the repo, in `C:\ProgramData\JobApplyExtension\` (readable by Administrators only).
- **Name** in Chrome: **Smart Filler** (it was "Job Application Filler"). The VPS's Workday engine keeps its
  code name `smart-filler`; people never see it.
- **Later**: an unlisted Chrome Web Store listing, which installs in one click and updates itself. Same code.

## 3. The gateway carries the extension's calls

New path prefix **`/ext/`** on the gateway. For each call:

1. The key in `X-Job-Apply-Key` must be an approved person's current key, from a Chrome that did the one-time
   sign-in. Origin must be absent or `chrome-extension://<the fixed id>`. No cookie is used, so the page's form value
   isn't needed here.
2. Limits: per key and per address (like sign-in), and a body size cap. Wrong keys count as failed tries.
3. Only listed paths pass (below). Anything else is 404. The gateway forwards with the gateway secret and the person's
   id, like web pages today, so the app never takes the extension's word for who it is.
4. One log line per call, as today (no keys, no bodies).

| Goes to | Paths | Who |
|---|---|---|
| server (5070) | `/bank`, `/bank/upsert`, `/tailor`, `/generate`, `/cover-letter`, `/tech-stack`, `/ai/answer`, `/ai/choose`, `/ai/repair`, `/job-check`, `/job-location`, `/filler-for`, `/next-job`, `/mark-applied`, `/batch/start`, `/batch/next`, `/batch/stop` (they only hand out the queue; applying happens in the person's Chrome), `/applications/<id>/submitting`, `/applications/<id>/finish`, `/spend`, `/test` | everyone |
| server (5070) | `/smart-fill/start`, `/smart-fill/<run>`, `/smart-fill/<run>/stop` | admins only: they start the Workday filler on the VPS |

The extension's server address becomes `https://<site>/ext`, so its calls keep their paths (`/ext/tailor` reaches the
server's `/tailor`). The gateway sends the person's key on, plus its own secret and the person's id; the server
refuses a call where the two name different people, and records the caller's real address only when the gateway's
secret is right. Each person may make 240 calls a minute; people who aren't admins must have finished Getting started.

**Built (step 2)**: `/ext/<path>` in the gateway (`ext_route`, `extension_caller`), forwarding to the server with the
key, the gateway's secret and person, the caller's address and the Chrome id and version; the server's cross-check and
forwarded address (`from_gateway`, `caller_ip`). The dashboard's crawl paths come with step 4.
| dashboard (4173) | the crawl paths in section 4 | everyone |

The server and dashboard already accept the gateway's secret; they get no new way in.

## 4. Crawling in the extension

### Code shared, not copied by hand
The page-reading parts already run inside the page (`collectLinkedInJobs`, `scrollLinkedInJobs`, `readApplyLink`,
the MyGreenhouse ones), and the board adapters are plain `fetch`. The zip build copies them from `finder/src/` into
the extension, and a test fails if the extension's copy differs from the source. Normalizing and saving stay on the
server (`normalize`, `recordCrawled`), so the extension sends what it read and the server decides what it means.

### What runs
- **LinkedIn and MyGreenhouse searches**: the extension opens the search in a tab in a separate, minimized Chrome
  window, signed in as the person. It scrolls and pages like the crawler does today, then opens each new job to read
  its Apply link. Easy Apply jobs keep their LinkedIn link.
- **Greenhouse, Lever, Ashby boards**: the extension reads the board lists the person follows, with the public APIs,
  from their computer.
- **Postings**: for each new job, the extension reads the posting (same code as `fetchPosting`) and sends its text,
  so the server never fetches a job page for that person.

### Where (admins)
- Every run button on an admin's dashboard (Search now, Find jobs, Discover, a batch) has **Run on the server** and
  **Run in my Chrome**. The last choice is remembered.
- **On the server**: as today (the VPS's Chrome profile, the VPS's Workday filler).
- **In my Chrome**: the admin's own extension does it, with the same code as everyone's, and no limits.
- Applying works both ways too: the extension's filler in the admin's Chrome, or the VPS's filler and batches from the
  dashboard. The `/smart-fill/*` and `/batch/*` paths are open to an admin's extension.
- `search_runs.via` says where each run happened (`vps` | `extension`).

### When
- From the website: **Search now** on a saved search, or **Find jobs** for all.
- An optional schedule the person sets on the website, with `chrome.alarms`, only while Chrome is open, and only when
  the rules below allow a run. Missed runs aren't piled up.
- The website shows each run live (found, new, Apply links read), from `search_runs`, as today.

### Rules for everyone but admins (admins have no limits at all)
Checked by the extension and again by the server, which refuses a run or results that break them, with a plain
message saying why and when they can run again.

1. **50 jobs per search or board.** A search or board run stops at 50 new jobs.
2. **A crawl is at most 4 searches or boards back to back: 200 jobs.** Then it stops.
3. **Then apply.** After a crawl, the next crawl needs at least one application started since that crawl ended.
   Message: "Start applying to the jobs you found before searching again."
4. **6 hours between crawls**, counted from the end of the last one. Rule 3 still applies after the 6 hours.
5. **500 open jobs is the most.** With 500 or more open jobs in their list, crawling is off until they apply down.
   Message: "You have 500 jobs waiting. Apply to some before searching again."

A rejected run is recorded in `search_runs` as `refused`, with the rule that stopped it.

### Keeping their LinkedIn account safe
- Pace: 2 to 5 seconds between pages and between jobs, random. One crawl at a time per Chrome.
- **Stop at once** at a sign-in wall, a check (CAPTCHA, "verify you're human") or an error page: the run ends as
  "stopped", and the panel and website say what happened and that the person should sign in or wait. No workarounds,
  no retries in a loop.
- The person turns LinkedIn crawling on themselves, and the page says it runs on their LinkedIn account and that
  LinkedIn may limit accounts that browse a lot.

### What the VPS stops doing for others
- The dashboard's `POST /api/run` refuses `crawl`, `searches`, `findJobs` and `discover` for anyone but admins, with
  "This runs in your Smart Filler extension." Their website buttons send the work to their extension instead.
- The VPS schedule runs admins' searches only.

### New dashboard paths (through `/ext/`)
- `GET /ext/crawl/plan`: this person's saved searches, followed boards, schedule, and whether they may crawl now
  (and if not, which rule and until when).
- `POST /ext/crawl/run/start`, `POST /ext/crawl/run/finish`: open and close a `search_runs` row. Start is refused when
  a rule says no.
- `POST /ext/crawl/jobs`: jobs read from a search or a board, saved with `recordCrawled` for this person. Jobs over
  the 50 or 200 cap are refused.
- `POST /ext/crawl/apply-links`: Apply links read for jobs, with `setApplyUrl`.
- `POST /ext/crawl/postings`: posting text for jobs, with `saveDescription`.
- `GET /ext/crawl/work`: jobs still needing an Apply link or a posting, so a run closed midway is finished next time
  (this isn't a new crawl and needs no new run).
- `GET /ext/next-run`: what the website asked this Chrome to do (Search now, Find jobs), so the website's buttons
  reach the extension. The extension asks every few seconds while its panel is open, else every minute.

## 5. Database changes

Small, and only with the owner's go and a backup first:

- `users`: `key_salt` (the per-person value the key is worked out from).
- `user_devices`: `signed_in_at` (the one-time sign-in), `removed_at`.
- `user_boards`: `user_id`, `board_id`, `added_at`. Which boards each person's extension reads. A new person starts
  with the admin's list; anyone can add a board link of their own (it's added to the shared `boards` table).
- `search_runs`: `via` (`vps` | `extension`), `device`, and status `refused` with `error` saying which rule.
- `extension_requests`: `id`, `user_id`, `kind` (`searches` | `findJobs` | `search`), `detail` (JSON), `asked_at`,
  `taken_at`, `device`. What the website asked the extension to run.

"Open jobs" for rule 5 = jobs in the person's list with status `New`, `Tailoring` or `ReadyToApply`. "An application
started" for rule 3 = a row in `applications` for them, made after the last crawl ended.

## 6. Tests (plan, run only after the owner's OK)

All on test data and test databases, gateway and dashboard on free random ports (the way the current tests start
them). Never the live app on 5070/4173 or the real database. Port 5080 is the JobPipelineDashboard IIS site, so tests
don't use it.

1. **Keys**: approving makes a key; the person's pages never show it; Show key (admin only) shows the same key the
   zip has; Make a new key ends the old one; removing ends it; the database alone can't give it.
2. **One-time sign-in**: the key without it gets 401; wrong password counts toward the lock; after it, the key alone
   works, with no cookie.
3. **Gateway `/ext/`**: right key passes; wrong, old and removed keys 401; another origin 403; a path not in the list
   404; admin-only paths 403 for others and allowed for admins; rate limit; the log has no keys.
4. **Download**: zip has `connection.json` with that person's key, the manifest with the fixed id and the name Smart
   Filler, and no `test-harness`, `node_modules` or private file; it's not kept on disk; its crawler code equals
   `finder/src/`.
5. **Rules**: 50 per search and board; 4 back to back and 200; no new crawl until an application is started; 6 hours;
   500 open jobs; all refused with the right message; none of them for an admin.
6. **Two people**: one person's key never reads or writes the other's jobs, runs, boards or requests.
7. **VPS refusal and admin choice**: `POST /api/run` crawl tasks refused for a person; an admin's "on the server" runs
   on the VPS and "in my Chrome" reaches their extension.
8. **Extension crawler**: against mock LinkedIn and mock board pages on localhost (no real site): scrolls, pages,
   reads Apply links, stops at a mock sign-in wall and a mock check page, keeps the pace, stops at 50.
9. **The existing tests** for the parts changed (gateway, dashboard, finder crawl, filler) still pass.

## 7. Order of work (one commit or more each)

1. Keys made at approval, Show key for admins, one-time sign-in (needs the database change).
2. Gateway `/ext/` with key check, path list and limits.
3. Download page, per-person zip, fixed id, name; screenshots last, once the steps are final.
4. Dashboard crawl paths, the rules, the VPS refusal, and the admin's server / my Chrome choice.
5. Crawlers in the extension: boards and postings first, then LinkedIn, then MyGreenhouse.
6. Website takes over the panel's settings and lists.

## Built (steps 1 to 6, branch `phase-2`)

Everything above is built and tested on test data. Where the build differs from the plan:

- **Admins' keys**: an admin gets a Smart Filler key too (`users.ext_key_hash`); their `key_hash` stays the server's own
  key. The server, the dashboard and the gateway accept either.
- **A person's boards are their own** (`user_boards`): adding a board doesn't add it to the shared list the server
  polls for admins, so an admin's list never fills with other people's boards.
- **The server's own work on job sites is for admins only**: Discover adds new postings to admins' lists only (before,
  everyone's); Describe and a crawl's leftover Apply links cover admins' lists only. Everyone else's descriptions are
  read by their Smart Filler (`/ext/crawl/work`), at the job's Apply address (a LinkedIn job's company posting).
- **A refused search** isn't recorded as a run; the website and the panel say why and when it can run.
- **One list of added columns** (`db/added-columns.json`) that the server and the dashboard both apply, whichever opens
  the database first; `search_runs` has `via`, `device` and `crawl_id` (the first run of its crawl).
- **The extension id** is `lalebaegffocnnfhenikokealnkfflbi`, from the public key in `filler/manifest.json`. The gateway
  works it out from the manifest. The private key is in `C:\ProgramData\JobApplyExtension\smart-filler.pem`
  (Administrators and SYSTEM only), for the Chrome Web Store later.
- **Settings (step 6)**: Smart Filler's settings (resume source, match threshold, AI, auto fill, pauses) are on the
  dashboard's Smart Filler section (`settings` key `smart_filler`); a linked Smart Filler reads them and hides those
  fields. The fixed resume file stays in Chrome. The answer bank and the batch controls stay in the panel.
- **Pictures**: steps 2, 3, 4, 6 and 7 have one (`node filler/test-harness/screenshots.mjs`, test data only). Steps 1
  (unzip) and 5 (pin) are text only: headless Chrome can't show Windows or Chrome's toolbar. Chrome no longer loads an
  unpacked extension from the command line, so step 4's picture shows the button, not Smart Filler in the list.

**Not built yet**: a schedule (Smart Filler runs when the website asks; nothing runs by itself), a Stop button in the
panel for a running search (the website can't stop it either; it ends after its limits), and Workday in the extension
(phase 3).

### Tests

- `gateway/test_gateway.py`: keys, one-time sign-in, `/ext/` forwarding and refusals, the download and its zip.
- `server/test_server.py`, `test_scoped_sql.py`, `test_multi_user_migrate.py`: the cross-check, the new tables.
- `finder/test/extCrawl.test.js`: the rules, the crawl paths, boards, Apply links, postings, settings, and that the
  extension's copy of the finder code matches.
- `finder/test/extensionRunner.test.js`: Smart Filler's own crawler end to end in headless Chrome, against pretend
  LinkedIn pages and pretend Lever and Greenhouse APIs (no real site is reached): 50 per search and board, Apply links,
  descriptions, and the stop at a sign-in wall and at a security check.

### Going live (needs the owner's go)

1. Check nothing is running (applications in progress or submitting, smart-filler, crawl or accounts processes).
2. Back up `data\jobs.db`.
3. In the live folder: `git merge --ff-only phase-2` on `dev`.
3a. Let the gateway read the extension's files (for the download and Smart Filler's id): give `IIS APPPOOL\JobApply`
   read access to `filler\` (`icacls filler /grant "IIS APPPOOL\JobApply:(OI)(CI)RX"`), like `gateway\` has. Without
   it, the download page says it isn't available, and `/ext/` accepts any extension's origin.
4. Restart the app (scheduled task "Job Apply (start)") and the gateway (`Restart-WebAppPool JobApply`). On start the
   database gets the new columns and tables, and every approved person gets a Smart Filler key (any key pasted before
   stops working).
5. The VPS's own Chrome: the extension's id changes (it now has a fixed key), so reload `filler` on chrome://extensions
   and paste the Server URL and `private/access-key` into its Settings again.
6. People download Smart Filler from the website's Smart Filler page.
