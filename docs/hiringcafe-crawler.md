# HiringCafe searches

Status: built on branch `hiringcafe` (off local `dev`), nothing pushed. Asked for by the owner on 2026-11-16: add
HiringCafe to the dashboard's crawler, with the reading logic of the HiringCafe scraper (Desktop\hiringcafe-scraper)
and the same limits as the other searches.

## What it does

- A saved search can be a HiringCafe search address (`https://hiring.cafe/...` or `https://hiringcafe.com/...`, both
  the Talent Agent `/ai-search/...` page and the Classic `/classic?...` page), next to LinkedIn and the Greenhouse
  candidate portal. Search now, Find jobs and the schedule run it like the others.
- **Where it runs**: the same as every search (phase 2). For everyone, in their own Chrome through Smart Filler. For
  admins, on the server or in their Chrome, by the run button's choice.
- **Limits**: the same as every Smart Filler search: 50 new jobs per search, 4 searches or boards back to back (200),
  then an application before the next crawl, 6 hours between crawls, none at 500 open jobs. Admins: none, as before.

## How a job is read (the scraper's logic)

- **Cards**: every `[data-quick-job-card]` inside the results area (`[data-testid="jobs-content"]` on Talent Agent,
  `[data-testid="job-results"]` on Classic).
- **The job**: the job object React gives the card (`memoizedProps.job` on the card's fiber, at most 4 levels up).
  This only works in the page's own JavaScript, so Smart Filler runs these page functions in the page's world
  (`world: 'MAIN'`); the server's Chrome (Playwright) does that already.
  - The job's address is its **apply link** (`apply_url`): the company's own application (Greenhouse, Lever,
    Workday...), so the fillers can apply and a job found on a board too is never listed twice. A card without an
    https apply link is skipped.
  - Title `job_information.title`, company `v5_processed_job_data.company_name`, and the place and work mode when the
    job object has them.
- **Description**: for each job new to the person, the HiringCafe job page (the card's `/job/...` link) is read from
  inside the search page (same site, the person's own Chrome), and the description is taken from its `__NEXT_DATA__`
  and turned into text, as the scraper does. It is saved like any other posting text.
- **Pages**: Talent Agent's "Page [ ] of N" form, or Classic's "Next page" link. No scrolling.

## Being polite, and HiringCafe's check

- Smart Filler's usual pace: 2 to 5 seconds between pages and between job pages (the scraper used 1 second, so this
  is slower), one search at a time.
- HiringCafe uses a Cloudflare check. When the page shows it ("Verify you are human", "Just a moment", a challenge
  frame), the search stops at once and says so, like LinkedIn's checks. Nothing tries to get past it, and nothing runs
  headless for it.

## Code

- `finder/src/crawlers/hiringcafe.js`: the page functions (cards, next page, a job page's description, the check) and
  the crawler. Copied into Smart Filler by `node filler/crawl/sync-finder.mjs` like the other crawlers.
- `finder/src/crawl.js`: the server's crawl reads the description of each new job before it closes the search page.
- `finder/src/extCrawl.js`: `/ext/crawl/jobs` answers with the new jobs' HiringCafe pages (`needPosting`).
- `filler/crawl/runner.js`: page functions run in the page's world when the crawler asks; paging is the crawler's own
  when it has one; descriptions are read in the search tab and sent to `/ext/crawl/postings`. `pageCheck` knows
  Cloudflare's wording.

## Tests

On pretend HiringCafe pages only (every hiring.cafe request is answered by the test, never sent):

1. The server's crawl reads the cards' React jobs, pages with the form, saves each job under its apply link with its
   description, and stops at the job limit.
2. Smart Filler's crawl, end to end in headless Chrome with the stand-in extension API: 50 per search, descriptions
   saved, the 6-hour rule after, and it stops at the Cloudflare check.
3. The extension's copy of the crawler matches `finder/src`.
