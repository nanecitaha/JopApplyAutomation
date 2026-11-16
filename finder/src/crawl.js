import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadBigTech } from './config.js';
import { openChrome, signInChrome } from './crawlers/browser.js';
import { crawlerNames, findCrawler } from './crawlers/index.js';
import { LoginRequiredError, inspectSearch, runCrawl } from './crawlers/run.js';
import { describeReason } from './crawlers/scroll.js';
import { finishSearchRun, markApplyChecked, openDb, recordCrawled, saveDescribeError, saveDescription, setApplyUrl, startSearchRun, uncheckedApplyLinks } from './db.js';
import { isListing } from './crawlers/hiringcafe.js';
import { cliPerson } from './shared/scoped.js';
import { canonicalUrl } from './shared/capture.js';

const USAGE = `Usage:
  node src/cli.js crawl --login "<search URL>"     Sign in ahead of time (a crawl also opens the sign-in page itself when needed)
  node src/cli.js crawl "<search URL>" [--max-jobs N] [--max-scrolls N] [--json out.json] [--headless]
  node src/cli.js crawl --inspect "<search URL>"   Save a markup summary (data/inspect.json) for writing a site's selectors`;

// The dashboard watches for this line to tell the person to sign in, so keep the start of it unchanged.
export const SIGN_IN_LINE = 'Sign in needed:';

// Entry point for the "crawl" command: picks the site's crawler from the URL and runs it in the dedicated Chrome profile.
// If the site wants a sign-in, it opens the sign-in page in a normal Chrome window, waits for the person to sign in,
// then runs the search again. Nobody has to use a terminal for it.
export async function crawlCommand({ url, values, config, deps = { openChrome, signInChrome } }) {
  if (!url) return console.log(USAGE);
  const crawler = findCrawler(url);
  if (!crawler) throw new Error(`No crawler for ${new URL(url).hostname} yet. Supported: ${crawlerNames().join(', ')}.`);

  if (values.login) return signIn({ url, crawler, config, deps });

  const attempt = async () => {
    const session = await deps.openChrome({ profileDir: config.crawl.profileDir, headless: Boolean(values.headless) });
    try {
      if (values.inspect) return await inspect({ url, crawler, context: session.context, config });
      await crawl({ url, crawler, context: session.context, values, config });
    } finally {
      await session.close();
    }
  };

  try {
    return await attempt();
  } catch (e) {
    if (!(e instanceof LoginRequiredError) || !crawler.signedIn) throw e;
    const outcome = await signIn({ url: e.landedOn, crawler, config, deps });
    if (outcome === 'timeout') throw new Error(`Nobody signed in to ${crawler.name} within 15 minutes, so this search was skipped. Run it again when you're ready to sign in.`);
    console.log(outcome === 'signed-in' ? 'Signed in. Running the search again.' : 'The sign-in window was closed. Running the search again.');
  }
  try {
    return await attempt();
  } catch (e) {
    if (e instanceof LoginRequiredError) throw new Error(`Still not signed in to ${crawler.name}, so this search was skipped. Run it again and finish signing in, in the Chrome window that opens.`);
    throw e;
  }
}

async function signIn({ url, crawler, config, deps }) {
  console.log(`${SIGN_IN_LINE} ${crawler.name} wants you to sign in. Sign in in the Chrome window that just opened, with any method, including Google. This continues by itself once you're signed in.`);
  return deps.signInChrome({ profileDir: config.crawl.profileDir, url, isSignedIn: crawler.signedIn ?? (() => false), needsLogin: crawler.needsLogin ?? (() => false) });
}

async function inspect({ url, crawler, context, config }) {
  const report = await inspectSearch({ url, crawler, context });
  const path = join(dirname(config.dbPath), 'inspect.json');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Saved ${path}\n  ${report.before.anchorCount} links, ${report.before.jobLike.length} job-like links sampled; ${report.afterOneScroll.anchorCount} links after one scroll.`);
}

// For sites that only list jobs (LinkedIn): open each given job, read where its Apply button goes, and save that, so the
// fillers can apply. Each job is marked checked as soon as it's read. Paced like the crawl itself; at most maxJobs pages.
export async function resolveApplyLinks({ db, crawler, context, urls, options = {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const pending = urls.slice(0, options.maxJobs ?? 200);
  if (!pending.length) return;
  console.log(`Reading the Apply link of ${pending.length} job${pending.length === 1 ? '' : 's'}…`);
  const counts = { set: 0, duplicate: 0, easyApply: 0, failed: 0 };
  const page = await context.newPage();
  try {
    for (const jobUrl of pending) {
      try {
        const applyUrl = await crawler.applyLink(page, jobUrl);
        const landed = page.url?.() ?? '';
        if (crawler.needsLogin?.(landed)) throw new LoginRequiredError(crawler.name, landed);
        if (!applyUrl) counts.easyApply++;
        else { const r = setApplyUrl(db, jobUrl, applyUrl); if (r === 'set') counts.set++; else if (r === 'duplicate') counts.duplicate++; }
        markApplyChecked(db, jobUrl); // saved as it goes, so a crawl closed midway loses nothing it already read
      } catch (e) {
        if (e instanceof LoginRequiredError) throw e; // signed out: the crawl's sign-in step takes over
        counts.failed++; // left unchecked, so the next crawl tries it again
      }
      await sleep((options.minDelayMs ?? 1500) + Math.random() * ((options.maxDelayMs ?? 3000) - (options.minDelayMs ?? 1500)));
    }
  } finally {
    await page.close();
  }
  console.log(`Apply links: ${counts.set} saved, ${counts.duplicate} already listed from another site, ${counts.easyApply} Easy Apply or none (kept the LinkedIn link), ${counts.failed} couldn't be read.`);
}

// HiringCafe: each new job's description, read from its HiringCafe page inside the open search page, at the crawl's
// pace. A page that can't be read is noted on the job, so the describe stage can try its apply link later.
export async function describeListings({ db, crawler, page, jobs, options = {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const todo = jobs.filter((j) => isListing(j.listing)).slice(0, options.maxJobs ?? 200);
  if (!todo.length) return { described: 0, failed: 0 };
  console.log(`Reading the description of ${todo.length} new job${todo.length === 1 ? '' : 's'} on ${crawler.name}…`);
  const counts = { described: 0, failed: 0 };
  for (const job of todo) {
    const r = await page.evaluate(crawler.describe, job.listing).catch((e) => ({ error: e.message }));
    const url = canonicalUrl(job.url);
    if (r?.text) { saveDescription(db, url, { text: r.text }); counts.described++; }
    else { saveDescribeError(db, url, String(r?.error ?? 'Could not read it.').slice(0, 300)); counts.failed++; }
    await sleep((options.minDelayMs ?? 1500) + Math.random() * ((options.maxDelayMs ?? 3000) - (options.minDelayMs ?? 1500)));
  }
  console.log(`Descriptions: ${counts.described} read, ${counts.failed} couldn't be read.`);
  return counts;
}

async function crawl({ url, crawler, context, values, config }) {
  const options = {
    ...config.crawl,
    ...(values['max-jobs'] && { maxJobs: Number(values['max-jobs']) }),
    ...(values['max-scrolls'] && { maxScrolls: Number(values['max-scrolls']) }),
  };
  console.log(`Crawl run at ${new Date().toLocaleString()}\n${crawler.name}: ${url}`);
  // The person whose search this is: their list gets what it finds, and search_runs records the run.
  const db = cliPerson(await openDb(config.dbPath), values.user ?? process.env.JOB_APPLY_USER);
  const runId = startSearchRun(db, { searchId: values['search-id'] ? Number(values['search-id']) : null, sites: crawler.name, query: url });
  try {
    const { found, result } = await crawlFor(db, { url, crawler, context, values, config, options });
    finishSearchRun(db, runId, { found, newJobs: result.added, newPostings: result.newPostings });
  } catch (e) {
    finishSearchRun(db, runId, { status: 'failed', error: String(e.message).slice(0, 500) });
    throw e;
  }
}

async function crawlFor(db, { url, crawler, context, values, config, options }) {
  // First, the Apply links an earlier crawl didn't get to (it was closed, or a page couldn't be read).
  const leftover = crawler.applyLink ? uncheckedApplyLinks(db, crawler.source, options.maxJobs ?? 200) : [];
  if (leftover.length) {
    console.log(`Finishing ${leftover.length} Apply link${leftover.length === 1 ? '' : 's'} left from an earlier crawl.`);
    await resolveApplyLinks({ db, crawler, context, urls: leftover, options });
  }
  const known = db.prepare('SELECT 1 FROM jobs WHERE url = ?');
  let fresh = null;
  let result = null;
  // Sites whose descriptions are read from the search page itself (HiringCafe's job pages): the jobs are saved first,
  // then the new ones are described while that page is still open.
  const beforeClose = crawler.describe ? async (page, found) => {
    fresh = found.map((j) => canonicalUrl(j.url)).filter((u) => !known.get(u));
    result = recordCrawled(db, found, { bigTech: loadBigTech(config) });
    await describeListings({ db, crawler, page, jobs: found.filter((j) => fresh.includes(canonicalUrl(j.url))), options });
  } : null;
  const { jobs, reason, scrolls } = await runCrawl({ url, crawler, context, options, beforeClose });
  console.log(`Found ${jobs.length} jobs in ${scrolls} scrolls (${describeReason(reason)}).`);
  for (const job of jobs.slice(0, 3)) console.log(`  e.g. ${job.title} | ${job.company ?? '?'} | ${job.location ?? '?'} | ${job.workMode ?? '?'} | ${job.postedAt?.slice(0, 10) ?? '?'}\n       from: ${job.raw ?? job.url}`);

  if (!result) {
    fresh = jobs.map((j) => canonicalUrl(j.url)).filter((u) => !known.get(u));
    result = recordCrawled(db, jobs, { bigTech: loadBigTech(config) });
  }
  console.log(`${result.added} new, ${result.existing} already known.`);
  if (crawler.applyLink) await resolveApplyLinks({ db, crawler, context, urls: fresh, options });
  if (!jobs.length) console.log('No jobs matched. If the page loaded, its markup may differ from what this crawler expects: run with --inspect.');

  if (values.json) {
    writeFileSync(resolve(values.json), `${JSON.stringify(jobs, null, 2)}\n`);
    console.log(`Wrote ${values.json}`);
  }
  return { found: jobs.length, result };
}
