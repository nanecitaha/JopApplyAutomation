# Phase 2: the extension from anywhere, and crawling on each person's computer

Status: design, concepts agreed in chat on 2026-11-15; this write-up waits for the owner's OK before any code.
Part of [multi-user.md](multi-user.md). Built on local `dev`, nothing pushed.

## What changes

- **Everything that visits a job site runs on the person's own computer**, in their Chrome, through the extension:
  LinkedIn, MyGreenhouse, and the Greenhouse, Lever and Ashby board lists, plus reading each new posting. Their own
  sign-ins and their own internet address. The VPS never visits a job site for anyone but the owner.
- **The VPS keeps the brain**: sign-in, each person's data, the AI (tailored resumes, answers), the record of
  everything, the wallet.
- **The website is the main screen.** Jobs, saved searches, crawl limits and schedule, resumes, answers to review,
  settings, history. What the extension's side panel shows today moves to the website, step by step.
- **The extension is the hands.** It crawls and fills, shows a small panel with what it's doing now, and links to the
  job on the website. The only thing set in the extension is the connection to the website.
- **Applying** stays as it is: the filler fills, the person checks and presses Submit. Workday in the extension is
  phase 3; until then the VPS's Workday filler runs for the owner only.

Why the extension has to stay: a web page can't read or fill another site, and most job sites refuse to be shown
inside another page. Only an extension (or an installed program) can work on LinkedIn and job sites in the person's
browser.

## 1. Getting the extension: "Download Smart Filler"

A page on the website, `/gateway/extension`, linked from the menu and from Getting started, for signed-in people only:

- A **Download Smart Filler** button. The zip is built from `filler/` when the gateway starts (or by
  `python gateway/gateway.py build-extension`), and served from memory: no test harness, no `node_modules`, no
  private file. Its default server address is the website's own (`--public-origin`), so nothing has to be typed.
- **Steps with screenshots**, one per step:
  1. Unzip into a folder you keep (Chrome loads it from there; deleting the folder removes the extension).
  2. Open `chrome://extensions`.
  3. Turn on **Developer mode** (top right).
  4. **Load unpacked**, pick the folder.
  5. Pin it (puzzle icon), click it to open the side panel.
  6. **Connect**: the panel opens the website's connect page; one click there links this Chrome to your account.
  7. Sign in to LinkedIn in Chrome as usual (only if you want LinkedIn searches).
  8. Run your first search from the website.
- **Questions people will ask**, answered on the page: the "Disable developer mode extensions" bubble Chrome shows at
  start (press the X; keep it on), why it asks for "all sites" (it fills forms on any company's site), what it sends
  to the server and what it never sends (passwords, cookies, other sites' pages), how to update, how to remove it,
  what to do when LinkedIn asks for a check.
- **Updates**: every call sends the extension's version. When the website has a newer one, the panel and the
  website show "A new version is ready" with the download link and the 3 steps (replace the folder, Reload on
  `chrome://extensions`).
- **Screenshots** are taken by Claude in a test Chrome on the VPS with test data only, saved in
  `gateway/static/extension/`, and served by the gateway. No real person's data appears in them.
- **Fixed extension id**: `manifest.json` gets a public `key`, so every unpacked copy has the same id. The gateway
  then accepts extension calls only from `chrome-extension://<that id>`. The matching private key (needed later for
  the Chrome Web Store) is kept outside the repo; where is the owner's call.
- **Later**: an unlisted Chrome Web Store listing, which installs in one click and updates itself. Same code.

## 2. Connecting the extension to the website

Today the key is pasted by hand. Phase 2 makes it one click, and keeps paste as a fallback:

- The panel's **Connect** button opens `https://<site>/gateway/connect?device=<id>` in a tab.
- That page (signed-in, form value + Origin check as usual) shows "Connect this Chrome to <name>?" and a button. On
  yes, the gateway makes a **device key** for that one extension and hands it to the extension through Chrome's page
  to extension message (`externally_connectable`, limited to the website's own address). It's shown nowhere and never
  in a URL.
- Each device has its own key, listed on the Account page with its last use, and can be removed one by one.
  Removing a person, or "sign out everywhere", ends every device key.
- Stored as today: only the key's SHA-256 fingerprint, in `user_devices` (new column `key_hash`).

## 3. The gateway carries the extension's calls

New path prefix **`/ext/`** on the gateway. For each call:

1. The key in `X-Job-Apply-Key` must match an approved person's device key (or their Account key). Origin must be
   absent or `chrome-extension://<the fixed id>`. No cookie is used, so the page's CSRF form value isn't needed here.
2. Limits: per key and per address (like sign-in), and a body size cap. Wrong keys count as failed tries.
3. Only listed paths pass (below). Anything else is 404. The gateway forwards with the gateway secret and the person's
   id, like web pages today, so the app never trusts the extension's word for who it is.
4. One log line per call, as today (no keys, no bodies).

| Goes to | Paths | Who |
|---|---|---|
| server (5070) | `/bank`, `/bank/upsert`, `/tailor`, `/generate`, `/cover-letter`, `/tech-stack`, `/ai/answer`, `/ai/choose`, `/ai/repair`, `/job-check`, `/job-location`, `/filler-for`, `/next-job`, `/mark-applied`, `/applications/<id>/submitting`, `/applications/<id>/finish`, `/spend` | everyone |
| server (5070) | `/smart-fill/*`, `/batch/*` | owner only: they start a filler on the VPS |
| dashboard (4173) | the new crawl paths below | everyone |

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

### When
- From the website: **Search now** on a saved search, or **Find jobs** for all.
- On a schedule the person sets on the website (like today's daily discovery), with `chrome.alarms`, only while Chrome
  is open. Missed runs aren't piled up.
- The website shows each run live (found, new, Apply links read), from `search_runs`, as today.

### Limits, to keep their LinkedIn account safe
- Pace: 2 to 5 seconds between pages and between jobs, random. One crawl at a time per Chrome.
- Daily caps, set by the owner per person (defaults below), checked by the extension and again by the server, which
  refuses results over the cap.
- **Stop at once** at a sign-in wall, a check (CAPTCHA, "verify you're human") or an error page: the run ends as
  "stopped", the panel and website say what happened and that the person should sign in or wait. No workarounds, no
  retries in a loop.
- The person turns LinkedIn crawling on themselves, and the page says it runs on their LinkedIn account and that
  LinkedIn may limit accounts that browse a lot.

Proposed defaults (owner can change): LinkedIn 5 searches and 200 jobs a day, 5 result pages per search;
boards once a day; postings 300 a day.

### What the VPS stops doing for others
- The dashboard's `POST /api/run` refuses `crawl`, `searches`, `findJobs` and `discover` for anyone but the owner, with
  "This runs in your Smart Filler extension." The website's buttons for them send the work to the extension instead.
- The VPS schedule runs the owner's searches only.

### New dashboard paths (through `/ext/`)
- `GET /ext/crawl/plan`: this person's saved searches, followed boards, caps and what's left today, schedule.
- `POST /ext/crawl/run/start`, `POST /ext/crawl/run/finish`: open and close a `search_runs` row.
- `POST /ext/crawl/jobs`: jobs read from a search or a board (at most 500 per call), saved with `recordCrawled` for
  this person.
- `POST /ext/crawl/apply-links`: Apply links read for jobs, with `setApplyUrl`.
- `POST /ext/crawl/postings`: posting text for jobs, with `saveDescription`.
- `GET /ext/crawl/work`: jobs still needing an Apply link or a posting, so a run closed midway is finished next time.

## 5. Database changes

Small, and only with the owner's go and a backup first:

- `user_devices`: `key_hash`, `connected_at`, `removed_at`.
- `user_boards`: `user_id`, `board_id`, `added_at`. Which boards each person's extension reads. A new person starts
  with the owner's list; anyone can add a board link of their own (it's added to the shared `boards` table).
- `crawl_limits`: `user_id` (key), `linkedin_searches_day`, `linkedin_jobs_day`, `pages_per_search`,
  `postings_day`, `linkedin_on` (0/1, the person's own choice).
- `search_runs`: `via` (`vps` | `extension`), `device`.

## 6. Tests (plan, run only after the owner's OK)

All on test data and test databases, gateway and dashboard on free random ports (the way the current tests start
them). Never the live app on 5070/4173 or the real database. Note: port 5080 is the JobPipelineDashboard IIS site, so
tests don't use it.

1. **Gateway `/ext/`**: right key passes; wrong, old, removed-device and removed-person keys get 401; another
   origin 403; a path not in the list 404; owner-only paths 403 for others; rate limit; the log has no keys.
2. **Connect**: needs sign-in, form value and Origin; makes one device key; Account shows it; removing it ends it.
3. **Two people**: one person's extension key never reads or writes the other's jobs, runs or boards.
4. **Crawl paths**: jobs, Apply links and postings saved for that person; caps refused over the limit; a run closed
   midway is finished by `/ext/crawl/work`.
5. **VPS refusal**: `POST /api/run` crawl tasks refused for a person, allowed for the owner.
6. **Extension crawler**: against mock LinkedIn and mock board pages on localhost (no real site): scrolls, pages,
   reads Apply links, stops at a mock sign-in wall and a mock check page, keeps the pace.
7. **Zip**: has the manifest with the fixed key and the website as server, and no `test-harness`, `node_modules` or
   private file; its copy of the crawler code equals `finder/src/`.
8. **The existing tests** for the parts changed (gateway, dashboard, finder crawl, filler) still pass.

## 7. Order of work (one commit or more each)

1. Gateway `/ext/` with key check, path list and limits.
2. Download page, zip build, fixed id; screenshots last, once the steps are final.
3. Connect flow and device keys (needs the database change).
4. Dashboard crawl paths and the VPS refusal.
5. Crawlers in the extension: boards and postings first, then LinkedIn, then MyGreenhouse.
6. Website takes over the panel's settings and lists.

## Open questions for the owner

1. **Your own crawls**: stay on the VPS as now (the default here), or move to your extension like everyone else's?
2. **Caps**: are the defaults above right?
3. **The extension's private key** (for a fixed id and the Web Store later): where to keep it, since `private\` isn't
   changed without your OK.
4. **Name**: the extension shows as "Smart Filler" in Chrome? (The VPS's Workday engine is also called smart-filler in
   the code; people won't see that name.)
